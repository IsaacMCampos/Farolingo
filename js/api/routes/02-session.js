/**
 * ============================================================================
 * FAROLINGO — Montagem Inteligente da Sessão de Estudo
 * Arquivo: js/api/routes/02-session.js
 * ============================================================================
 *
 * Suporta:
 *   - Sessão normal por baralho, pasta, tags ou filtro
 *   - Sessão Rápida por Tempo Disponível (`?quickMinutes=5|10|20`)
 *   - Caderno Automático de Erros (`?weakOnly=1`) cruzando pastas
 *   - Simulado Misturado (`?blindExam=1`)
 *   - Ritmo diário confortável ou estudo completo (`?fullDeck=1`)
 */

import { addRoute } from '../router.js';
import { generateStableId } from '../../core/identity.js';
import { hydrateLocalCard, jsonResponse, shuffleList } from '../storage.js';
import { filterCardsByAnkiQuery, isCardBuriedToday } from '../../core/anki-power-features.js';
import {
  buildCompleteWordBankBlocks,
  extractQuizThesisLine,
  isCalculationExerciseCard,
  isMentalSpeedCandidate,
  isTheoreticalWordBankCard,
  resolvePairLabels,
} from '../../core/card-fields.js';
import { stripHtmlKeepMath, unwrapAllClozeText } from '../../core/math-text.js';
import { buildSmartClozeFallback } from '../../core/smart-hints.js';
import { buildWeakNotebookSummary } from '../../core/study-analytics.js';
import {
  buildRecentWeakCardSet,
  getDailyCardBudget,
  isCardAvailableToday,
  isCardDeferredNew,
  sortCardsForOptimalConsolidation,
} from '../../core/workload-balancer.js';

const STEP_INSTRUCTIONS = {
  teach: 'Leia a ideia principal com atenção antes de responder',
  teachRescue: 'Revise a explicação abaixo antes de tentar novamente',
  flashcard: 'Pense na resposta completa antes de virar o cartão',
  flashcardPractice: 'Resolva a questão antes de virar para conferir o passo a passo',
  quiz: 'Escolha a alternativa correta',
  word_bank: 'Toque nos blocos na ordem certa para montar a resposta',
  cloze: 'Complete a lacuna da frase',
  mindmap_cloze: 'Complete os itens ocultos do esquema',
  typing: 'Digite a resposta abaixo',
  html_interactive: 'Complete a atividade interativa abaixo',
  match_pairs: 'Conecte cada pergunta ou conceito à sua resposta',
};

function pickFollowUpExercise(card, idx, { blindExam, useProgression, deck = null }) {
  const tags = Array.isArray(card.tags) ? card.tags : [];
  const targetHasFormula = /[$\\^_=<>]/.test(card.cloze_target || '');
  const backIsFormulaOrMultiLine =
    /<br\b|<li\b|\n|•/.test(card.back || '') || /[$\\^_]/.test(card.back || '');

  if (blindExam) return null;
  if (
    tags.includes('modo-mapa-lacuna') ||
    (Array.isArray(card.mindmap?.branches) && card.mindmap.branches.length > 0)
  ) {
    return 'mindmap_cloze';
  }
  if (tags.includes('modo-flashcard')) return null;
  if ((tags.includes('modo-cloze') || card.note_type === 'cloze') && card.cloze_sentence) {
    return 'cloze';
  }
  if (tags.includes('modo-quiz')) return 'quiz';
  const allowWordBank = isTheoreticalWordBankCard(card, deck);
  if (
    allowWordBank &&
    tags.includes('modo-blocos') &&
    Array.isArray(card.word_bank?.correctBlocks) &&
    card.word_bank.correctBlocks.length >= 2 &&
    !backIsFormulaOrMultiLine
  ) {
    return 'word_bank';
  }

  const otherModesYoung = allowWordBank ? ['quiz', 'word_bank', 'cloze'] : ['quiz', 'cloze'];
  const otherModesMature = allowWordBank
    ? ['typing', 'cloze', 'word_bank', 'quiz']
    : ['typing', 'cloze', 'quiz'];
  const stability = Number(card.stability || 0);
  const modePool = useProgression && stability >= 5 ? otherModesMature : otherModesYoung;

  let chosen = modePool[idx % modePool.length];
  if (chosen === 'cloze' && (!card.cloze_sentence || targetHasFormula)) {
    chosen = 'quiz';
  }
  if (chosen === 'word_bank') {
    const fallbackThesis = extractQuizThesisLine(card.back || '', card.quiz_answer || '');
    const blocks = buildCompleteWordBankBlocks(fallbackThesis, 8);
    if (blocks.length < 2) {
      chosen = 'quiz';
    }
  }
  if (chosen === 'typing' && ((card.back || '').length > 48 || backIsFormulaOrMultiLine)) {
    chosen = !targetHasFormula && card.cloze_sentence ? 'cloze' : 'quiz';
  }
  return chosen;
}

addRoute(
  ({ pathname, method }) => pathname === '/api/session' && method === 'GET',
  async ({ url, nowMs, state }) => {
    const deckId = url.searchParams.get('deckId') ? Number(url.searchParams.get('deckId')) : null;
    const deckIdsParam = url.searchParams.get('deckIds')
      ? url.searchParams
          .get('deckIds')
          .split(',')
          .map((x) => Number(x.trim()))
          .filter(Boolean)
      : [];
    const folderPrefix = (url.searchParams.get('folderPrefix') || '')
      .split('::')
      .map((s) => s.trim())
      .filter(Boolean)
      .join('::');

    const blindExam = url.searchParams.get('blindExam') === '1';
    const weakOnly = url.searchParams.get('weakOnly') === '1';
    const fullDeck = url.searchParams.get('fullDeck') === '1';
    const freeReview = url.searchParams.get('freeReview') === '1';
    const ankiQuery = (url.searchParams.get('ankiQuery') || '').trim();
    const explicitCardIds = url.searchParams.get('cardIds')
      ? url.searchParams
          .get('cardIds')
          .split(',')
          .map((x) => Number(x.trim()))
          .filter(Boolean)
      : [];
    const freeScope = url.searchParams.get('scope') || 'outside_due'; // 'outside_due' | 'all'
    const stateFilter = url.searchParams.get('stateFilter') || ''; // 'due_today' | 'fresh' | 'learning' | 'review'
    const quickMinutes = url.searchParams.get('quickMinutes')
      ? Math.min(60, Math.max(1, Number(url.searchParams.get('quickMinutes'))))
      : null;

    const categoryFilter = url.searchParams.get('category') || '';
    const tagsFilter = url.searchParams.get('tags')
      ? url.searchParams
          .get('tags')
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean)
      : [];

    const orderMode = url.searchParams.get('order') || (blindExam ? 'random' : 'fsrs');
    // Sessão rápida e revisão livre usam cartões diretos quando não especificado
    const mode = url.searchParams.get('mode') || (quickMinutes || freeReview ? 'flashcard' : 'guided');
    const isInfinite = url.searchParams.get('infinite') === '1';
    const rawLimit = url.searchParams.get('limit');
    const parsedLimit = rawLimit === null ? null : Number(rawLimit);
    const normalizedLimit =
      parsedLimit !== null && Number.isFinite(parsedLimit)
        ? Math.max(1, Math.floor(parsedLimit))
        : null;
    // Speed Mental gera sob demanda: não precisa materializar nem limitar a
    // meta ao tamanho do baralho. Outros modos mantêm o teto de segurança.
    const explicitLimit =
      normalizedLimit !== null
        ? mode === 'mental_speed' && Number.isSafeInteger(normalizedLimit)
          ? normalizedLimit
          : Math.min(5000, normalizedLimit)
        : quickMinutes
          ? Math.max(5, Math.round(quickMinutes * 2.4))
          : null;

    const isDeckScoped = Boolean(deckId || deckIdsParam.length > 0 || folderPrefix);
    const autoPaceEnabled =
      state.profile?.auto_pace_workload === undefined
        ? true
        : Boolean(state.profile.auto_pace_workload);
    const dailyBudget = getDailyCardBudget(state.profile);
    const sessionCardCap = fullDeck || freeReview ? 200 : autoPaceEnabled ? dailyBudget : 200;

    const deckObjMap = Object.fromEntries(state.decks.map((d) => [d.id, d]));
    const deckCatMap = Object.fromEntries(
      state.decks.map((d) => [d.id, d.category || 'Geral']),
    );
    const deckTitleMap = Object.fromEntries(
      state.decks.map((d) => [d.id, d.title || 'Baralho']),
    );
    const deckExamMap = Object.fromEntries(
      state.decks.map((d) => [d.id, Boolean(d.exam_mode)]),
    );

    const allowBuriedInQuery = /\bis:buried\b/i.test(ankiQuery);
    let pool = (deckId ? state.cards.filter((c) => c.deck_id === deckId) : [...state.cards])
      .filter((c) => !c.suspended && (allowBuriedInQuery || !isCardBuriedToday(c, nowMs)));

    if (explicitCardIds.length > 0) {
      const idSet = new Set(explicitCardIds);
      pool = state.cards.filter((c) => idSet.has(c.id));
    }

    if (folderPrefix) {
      const folderIds = new Set(
        state.decks
          .filter((d) => {
            const norm = String(d.title || '')
              .split('::')
              .map((s) => s.trim())
              .filter(Boolean)
              .join('::');
            return norm === folderPrefix || norm.startsWith(`${folderPrefix}::`);
          })
          .map((d) => d.id),
      );
      pool = pool.filter((c) => folderIds.has(c.deck_id));
    }

    if (deckIdsParam.length > 0) {
      const allowed = new Set(deckIdsParam);
      pool = pool.filter((c) => allowed.has(c.deck_id));
    }

    if (categoryFilter) {
      pool = pool.filter(
        (c) => (deckCatMap[c.deck_id] || '').toLowerCase() === categoryFilter.toLowerCase(),
      );
    }

    if (mode === 'html_only') {
      pool = pool.filter(
        (c) =>
          c.card_type === 'html_interactive' ||
          Boolean(c.image_url) ||
          Boolean(c.image_svg) ||
          Boolean(c.molecule_3d) ||
          Boolean(Array.isArray(c.mindmap?.branches) && c.mindmap.branches.length > 0) ||
          (typeof c.mindmap === 'string' && c.mindmap.includes('"branches"')),
      );
    }

    if (tagsFilter.length > 0) {
      pool = pool.filter((c) => {
        const rawTags = Array.isArray(c.tags)
          ? c.tags
          : typeof c.tags === 'string'
            ? c.tags.split(/[,;\n]+/)
            : [];
        return rawTags.some((t) => tagsFilter.includes(String(t || '').trim().toLowerCase()));
      });
    }

    let hydrated = pool.map((c) => ({
      ...hydrateLocalCard(c, nowMs, deckExamMap[c.deck_id] ? 0.95 : 0.9),
      flag: Number(c.flag || 0),
      note_id: c.note_id || '',
      is_reversed_sibling: Boolean(c.is_reversed_sibling),
      deck_title: deckTitleMap[c.deck_id] || 'Baralho',
      category: deckCatMap[c.deck_id] || 'Geral',
    }));

    if (ankiQuery) {
      hydrated = filterCardsByAnkiQuery(hydrated, ankiQuery, {
        revlog: state.revlog,
        nowMs,
      });
    }

    if (mode === 'word_bank') {
      hydrated = hydrated.filter((c) =>
        isTheoreticalWordBankCard(c, deckObjMap[c.deck_id] || null),
      );
      if (hydrated.length === 0) {
        return jsonResponse({
          deckTitle: 'Montar resposta',
          steps: [],
          emptyReason: 'no_theoretical_cards',
          message:
            'Os cartões da seleção atual são exercícios de cálculo ou fórmulas. O modo Montar resposta funciona com conteúdos especificamente teóricos e conceituais — selecione um baralho com cartões teóricos para praticar.',
        });
      }
    }

    if (stateFilter === 'due_today') {
      hydrated = hydrated.filter((c) => isCardAvailableToday(c, nowMs));
    } else if (stateFilter === 'fresh') {
      hydrated = hydrated.filter((c) => c.state === 'new');
    } else if (stateFilter === 'learning') {
      hydrated = hydrated.filter((c) => c.state === 'learning' || c.state === 'relearning');
    } else if (stateFilter === 'review') {
      hydrated = hydrated.filter((c) => c.state === 'review');
    }

    if (weakOnly) {
      const weakNotebook = buildWeakNotebookSummary(state.cards, state.decks, state.revlog, nowMs);
      const priorityRank = new Map(weakNotebook.cardIds.map((id, idx) => [id, idx]));
      const weakSet = buildRecentWeakCardSet(state.revlog);
      const strictWeak = hydrated
        .filter(
          (c) =>
            priorityRank.has(c.id) ||
            c.lapses >= 1 ||
            c.leeched ||
            c.difficulty >= 7.0 ||
            weakSet.has(c.id),
        )
        .sort((a, b) => {
          const ra = priorityRank.has(a.id) ? priorityRank.get(a.id) : 9999;
          const rb = priorityRank.has(b.id) ? priorityRank.get(b.id) : 9999;
          if (ra !== rb) return ra - rb;
          return (b.lapses || 0) * 3 + Number(b.difficulty || 5) - ((a.lapses || 0) * 3 + Number(a.difficulty || 5));
        });

      // Na aba Praticar (com escopo ou limite explícito), se ainda não houver erros registrados,
      // seleciona os cartões mais exigentes / menor retenção em vez de retornar sessão vazia!
      if (strictWeak.length === 0 && (isDeckScoped || Boolean(categoryFilter) || tagsFilter.length > 0 || explicitLimit)) {
        hydrated = [...hydrated].sort(
          (a, b) =>
            Number(b.difficulty || 5) - Number(a.difficulty || 5) ||
            Number(a.retrievability ?? 1) - Number(b.retrievability ?? 1),
        );
      } else {
        hydrated = strictWeak;
      }
    }

    let selected = [];
    if (freeReview) {
      // Revisão Livre: prioriza cartões fora da data de revisão de hoje (ou revisa todos do baralho)
      const outsideDue = hydrated
        .filter((c) => !isCardAvailableToday(c, nowMs))
        .sort((a, b) => Number(a.retrievability ?? 1) - Number(b.retrievability ?? 1));
      const candidatePool =
        freeScope === 'outside_due' && outsideDue.length > 0 ? outsideDue : hydrated;
      const orderedPool = orderMode === 'random' ? shuffleList(candidatePool) : candidatePool;
      selected = orderedPool.slice(0, explicitLimit || sessionCardCap);
    } else if (weakOnly) {
      selected = hydrated.slice(0, explicitLimit || 18);
    } else if (orderMode === 'random') {
      if (isDeckScoped && !explicitLimit) {
        const actionable = hydrated.filter((c) => isCardAvailableToday(c, nowMs));
        selected = shuffleList(actionable.length > 0 ? actionable : hydrated).slice(
          0,
          sessionCardCap,
        );
      } else {
        selected = shuffleList(hydrated).slice(0, explicitLimit || 15);
      }
    } else if (orderMode === 'new_only') {
      const newsToday = hydrated.filter(
        (c) => c.state === 'new' && !isCardDeferredNew(c, nowMs),
      );
      const newsDeferred = hydrated.filter((c) => isCardDeferredNew(c, nowMs));
      const newsAll = [...newsToday, ...newsDeferred];
      const others = hydrated.filter((c) => c.state !== 'new').sort((a, b) => a.reps - b.reps);
      if (isDeckScoped && !explicitLimit && newsAll.length > 0) {
        selected = newsAll.slice(0, sessionCardCap);
      } else {
        selected = [...newsAll, ...others].slice(
          0,
          explicitLimit || Math.min(sessionCardCap, Math.max(12, newsAll.length)),
        );
      }
    } else {
      const actionableToday = sortCardsForOptimalConsolidation(
        hydrated.filter((c) => isCardAvailableToday(c, nowMs)),
        state.decks,
        state.revlog,
      );
      const deferredNew = hydrated
        .filter((c) => isCardDeferredNew(c, nowMs))
        .sort((a, b) => Number(a.scheduled_new_ms || 0) - Number(b.scheduled_new_ms || 0));
      const futureReviews = hydrated
        .filter((c) => c.state !== 'new' && Number(c.due_ms || 0) > nowMs)
        .sort((a, b) => a.retrievability - b.retrievability);

      const fallbackPractice = [...deferredNew, ...futureReviews];

      if (explicitLimit) {
        selected = [...actionableToday, ...fallbackPractice].slice(0, explicitLimit);
      } else if (isDeckScoped || ankiQuery || explicitCardIds.length > 0) {
        const baseList =
          ankiQuery || explicitCardIds.length > 0
            ? hydrated
            : actionableToday.length > 0
              ? actionableToday
              : fallbackPractice;
        selected = baseList.slice(0, sessionCardCap);
      } else {
        const baseList = actionableToday.length > 0 ? actionableToday : fallbackPractice;
        selected = baseList.slice(0, Math.min(30, sessionCardCap));
      }
    }

    // Proteção Anti-Spoiler de Irmãos (Anki Sibling Burying na sessão):
    // Não exibe dois cartões irmãos da mesma Nota (`note_id`) na mesma sessão (exceto se pedido por `cardIds` explícitos)
    if (explicitCardIds.length === 0 && state.profile?.bury_siblings !== false) {
      const seenNotes = new Set();
      selected = selected.filter((c) => {
        if (!c.note_id) return true;
        const k = String(c.note_id);
        if (seenNotes.has(k)) return false;
        seenNotes.add(k);
        return true;
      });
    }

    // Monta pool de respostas-irmãs ESTRITAMENTE do mesmo sub-baralho (nunca mistura subpastas distintas como Radiciação em Dízimas!)
    const activeNonSuspended = (state.cards || []).filter(
      (c) => !c.suspended && c.card_type !== 'html_interactive' && c.back,
    );
    const thesesByDeckId = new Map();
    for (const sc of activeNonSuspended) {
      const th = extractQuizThesisLine(sc.back, sc.quiz_answer || '');
      if (!th || th.length < 4) continue;
      const dList = thesesByDeckId.get(sc.deck_id) || [];
      dList.push({ id: sc.id, noteId: sc.note_id || '', text: th });
      thesesByDeckId.set(sc.deck_id, dList);
    }

    selected = selected.map((c) => {
      const sameDeck = (thesesByDeckId.get(c.deck_id) || [])
        .filter((item) => item.id !== c.id && (!c.note_id || item.noteId !== c.note_id))
        .map((item) => item.text);
      const siblingPool = Array.from(new Set(sameDeck)).slice(0, 12);
      return {
        ...c,
        _siblingQuizPool: siblingPool,
      };
    });

    if (mode === 'mental_speed') {
      const allMentalCandidates = hydrated.filter(isMentalSpeedCandidate).map((c) => {
        const sameDeck = (thesesByDeckId.get(c.deck_id) || [])
          .filter((item) => item.id !== c.id && (!c.note_id || item.noteId !== c.note_id))
          .map((item) => item.text);
        return {
          ...c,
          _siblingQuizPool: Array.from(new Set(sameDeck)).slice(0, 12),
        };
      });

      const singleTitle =
        deckId && deckTitleMap[deckId]
          ? String(deckTitleMap[deckId]).split('::').pop().trim()
          : folderPrefix
            ? folderPrefix.split('::').join(' › ')
            : categoryFilter || 'Conteúdos selecionados';

      return jsonResponse({
        sessionType: 'mental_speed',
        deckTitle: singleTitle,
        freeReview,
        infinite: isInfinite,
        targetCount: isInfinite ? null : explicitLimit || 25,
        order: orderMode,
        conceptCount: allMentalCandidates.length,
        mentalCards: allMentalCandidates,
        steps:
          allMentalCandidates.length > 0
            ? [{ stepId: `mental-speed-${nowMs}`, stepType: 'mental_speed' }]
            : [],
      });
    }

    const allPairable = selected.filter(
      (c) => (c.back || c.match_right) && c.card_type !== 'html_interactive',
    );
    const conceptualPairs = allPairable.filter((c) => !isCalculationExerciseCard(c));

    if (mode === 'match_pairs') {
      const pairCap = explicitLimit || 15;
      const standaloneList = (
        conceptualPairs.length >= 3
          ? conceptualPairs
          : [...conceptualPairs, ...allPairable.filter((c) => isCalculationExerciseCard(c))]
      ).slice(0, pairCap);

      // Divide em rodadas equilibradas de até 5 pares evitando colisão de respostas idênticas na mesma rodada!
      const normRightKey = (txt = '') =>
        String(txt || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/\s+/g, ' ')
          .trim();
      const remainingPairs = [...standaloneList];
      const chunks = [];
      while (remainingPairs.length > 0) {
        const chunk = [];
        const seenRight = new Set();
        for (let i = 0; i < remainingPairs.length && chunk.length < 5; ) {
          const rKey = normRightKey(resolvePairLabels(remainingPairs[i]).right);
          if (!seenRight.has(rKey)) {
            seenRight.add(rKey);
            chunk.push(remainingPairs.splice(i, 1)[0]);
          } else {
            i += 1;
          }
        }
        while (chunk.length < 5 && remainingPairs.length > 0) {
          chunk.push(remainingPairs.shift());
        }
        chunks.push(chunk);
      }
      if (chunks.length >= 2 && chunks[chunks.length - 1].length === 1) {
        const lone = chunks.pop()[0];
        chunks[chunks.length - 1].push(lone);
      }

      return jsonResponse({
        deckTitle: 'Combinar pares',
        steps: chunks.map((chunk, roundIdx) => ({
          stepId: `pairs-${nowMs}-${roundIdx}`,
          stepType: 'match_pairs',
          instructionBanner:
            chunks.length > 1
              ? `${STEP_INSTRUCTIONS.match_pairs} · Rodada ${roundIdx + 1}/${chunks.length}`
              : STEP_INSTRUCTIONS.match_pairs,
          pairs: chunk.map((c) => {
            const { left, right } = resolvePairLabels(c);
            return {
              cardId: c.id,
              left,
              right,
              back: c.back || '',
              explanation: c.explanation || '',
              mnemonic: c.mnemonic || '',
              hint: c.hint || '',
              title: c.title || '',
            };
          }),
        })),
      });
    }

    const steps = [];
    const useProgression =
      state.profile.cognitive_progression === undefined
        ? true
        : Boolean(state.profile.cognitive_progression);

    function countRecentErrors(cardId) {
      const last3 = (state.revlog || []).filter((r) => r.card_id === cardId).slice(-3);
      return last3.filter((r) => r.correct === false || Number(r.rating) === 1).length;
    }

    selected.forEach((card, idx) => {
      const hasManyErrors = countRecentErrors(card.id) >= 2;

      if (card.card_type === 'html_interactive') {
        if (mode === 'guided' && hasManyErrors && card.explanation) {
          steps.push({
            stepId: `teach-html-rescue-${card.id}-${idx}`,
            stepType: 'teach',
            instructionBanner: STEP_INSTRUCTIONS.teachRescue,
            card,
          });
        }
        steps.push({
          stepId: `html-${card.id}-${idx}`,
          stepType: 'html_interactive',
          instructionBanner: STEP_INSTRUCTIONS.html_interactive,
          card,
        });
        return;
      }

      if (mode === 'guided') {
        const isNewOrUntaught = !card.taught || card.state === 'new';
        const isPracticeQuestion = isCalculationExerciseCard(card);
        const cardTags = Array.isArray(card.tags) ? card.tags : [];
        const isDedicatedClozeCard = Boolean(
          !blindExam &&
            !isPracticeQuestion &&
            card.cloze_sentence &&
            (card.note_type === 'cloze' || cardTags.includes('modo-cloze')),
        );

        if (
          (!blindExam &&
            !isPracticeQuestion &&
            !isDedicatedClozeCard &&
            isNewOrUntaught &&
            state.profile.teach_before_test) ||
          (!blindExam && hasManyErrors)
        ) {
          steps.push({
            stepId: `teach-${card.id}-${idx}`,
            stepType: 'teach',
            instructionBanner: hasManyErrors
              ? STEP_INSTRUCTIONS.teachRescue
              : STEP_INSTRUCTIONS.teach,
            card,
          });
        }

        if (isDedicatedClozeCard) {
          steps.push({
            stepId: `cloze-main-${card.id}-${idx}`,
            stepType: 'cloze',
            instructionBanner: STEP_INSTRUCTIONS.cloze,
            card,
          });
          return;
        }

        const followUp = pickFollowUpExercise(card, idx, {
          blindExam,
          useProgression,
          deck: deckObjMap[card.deck_id] || null,
        });
        steps.push({
          stepId: `flash-${card.id}-${idx}`,
          stepType: 'flashcard',
          instructionBanner: isPracticeQuestion
            ? STEP_INSTRUCTIONS.flashcardPractice
            : STEP_INSTRUCTIONS.flashcard,
          card,
        });

        if (followUp) {
          steps.push({
            stepId: `followup-${card.id}-${followUp}-${idx}`,
            stepType: followUp,
            consolidationOnly: true,
            instructionBanner: STEP_INSTRUCTIONS[followUp] || STEP_INSTRUCTIONS.quiz,
            card,
          });
        }
        return;
      }

      let ex = mode;
      let preparedCard = card;

      if (ex === 'html_only') {
        if (Array.isArray(card.mindmap?.branches) && card.mindmap.branches.length > 0) {
          ex = 'mindmap_cloze';
        } else {
          ex = 'quiz';
        }
      }

      if (
        ex === 'mindmap_cloze' &&
        !(Array.isArray(card.mindmap?.branches) && card.mindmap.branches.length > 0)
      ) {
        const hasMultiLines =
          String(card.back || '')
            .split(/<br\s*\/?>|\n/gi)
            .filter(Boolean).length >= 2;
        const canSynthesizeFromExplanation = Boolean(
          extractQuizThesisLine(card.back, card.quiz_answer || '') &&
            (card.explanation || card.mnemonic),
        );
        if (!hasMultiLines && !canSynthesizeFromExplanation) ex = 'quiz';
      }

      if (
        ex === 'word_bank' &&
        !isTheoreticalWordBankCard(card, deckObjMap[card.deck_id] || null)
      ) {
        if (mode === 'word_bank') return;
        ex = 'quiz';
      }

      if (ex === 'word_bank') {
        const fallbackThesis = unwrapAllClozeText(
          stripHtmlKeepMath(extractQuizThesisLine(card.back || '', card.quiz_answer || '')),
        ).trim();
        const existingCorrect = (Array.isArray(card.word_bank?.correctBlocks)
          ? card.word_bank.correctBlocks
          : []
        )
          .map((b) => unwrapAllClozeText(String(b || '')).trim())
          .filter(Boolean);
        const existingIsCleanAndComplete =
          existingCorrect.length >= 1 &&
          existingCorrect.every((b) => !/(?<!\\)\$|\\frac/.test(b)) &&
          (!fallbackThesis || existingCorrect.join(' ').length >= fallbackThesis.length * 0.72);
        const synthCorrect = existingIsCleanAndComplete
          ? existingCorrect
          : buildCompleteWordBankBlocks(fallbackThesis, 8);
        if (synthCorrect.length < 1) {
          if (mode === 'word_bank') return;
          ex = 'quiz';
        } else {
          const cleanChipToken = (tok) =>
            String(tok || '')
              .replace(/^[•▪▸‣·\-*]+\s*/, '')
              .trim();
          const isValidWordChip = (tok) =>
            Boolean(tok) &&
            !/^[•▪▸‣·\-*]+$/.test(tok) &&
            !/(?<!\\)\$|\\frac/.test(tok) &&
            !['outro', 'outra', 'porém', 'nunca', 'oposto', 'inverso', 'nenhum'].includes(
              tok.toLowerCase(),
            );
          const rawDistBlocks = Array.isArray(card.word_bank?.distractorBlocks)
            ? card.word_bank.distractorBlocks.map(cleanChipToken).filter(isValidWordChip)
            : [];
          const cardDistBlocks = (Array.isArray(card.distractors) ? card.distractors : [])
            .flatMap((d) => buildCompleteWordBankBlocks(d, 4).slice(0, 2))
            .map(cleanChipToken)
            .filter((b) => isValidWordChip(b) && !synthCorrect.includes(b));
          const siblingDistBlocks = (card._siblingQuizPool || [])
            .flatMap((s) => buildCompleteWordBankBlocks(s, 5).slice(0, 2))
            .map(cleanChipToken)
            .filter((b) => isValidWordChip(b) && !synthCorrect.includes(b))
            .slice(0, 4);
          const mergedDistractors = Array.from(
            new Set([...rawDistBlocks, ...cardDistBlocks, ...siblingDistBlocks]),
          ).slice(0, 4);
          preparedCard = {
            ...card,
            word_bank: {
              correctBlocks: synthCorrect,
              distractorBlocks: mergedDistractors,
            },
          };
        }
      }

      if (ex === 'cloze') {
        const hasValidCloze = Boolean(
          card.cloze_sentence && /\{\{c\d+::/i.test(card.cloze_sentence),
        );
        if (!hasValidCloze) {
          const smartCloze = buildSmartClozeFallback(card);
          const cleanTarget = stripHtmlKeepMath(
            unwrapAllClozeText(smartCloze.target || ''),
          ).trim();
          if (cleanTarget) {
            preparedCard = {
              ...card,
              cloze_sentence: smartCloze.sentence,
              cloze_target: cleanTarget,
            };
          } else {
            ex = 'quiz';
          }
        }
      }

      steps.push({
        stepId: `ex-${card.id}-${idx}`,
        stepType: ex,
        instructionBanner: STEP_INSTRUCTIONS[ex] || STEP_INSTRUCTIONS.quiz,
        card: preparedCard,
      });
    });

    if (!blindExam && !quickMinutes && mode === 'guided' && conceptualPairs.length >= 3) {
      const seenBonusRights = new Set();
      const seenBonusLefts = new Set();
      const uniqueBonusPairs = [];
      for (const c of conceptualPairs) {
        const { left, right } = resolvePairLabels(c);
        const normL = String(left || '').trim().toLowerCase();
        const normR = String(right || '').trim().toLowerCase();
        if (!normL || !normR || seenBonusLefts.has(normL) || seenBonusRights.has(normR)) {
          continue;
        }
        seenBonusLefts.add(normL);
        seenBonusRights.add(normR);
        uniqueBonusPairs.push({
          cardId: c.id,
          left,
          right,
          hint: c.hint || '',
          title: c.title || '',
        });
        if (uniqueBonusPairs.length >= 4) break;
      }
      if (uniqueBonusPairs.length >= 3) {
        steps.push({
          stepId: `bonus-${nowMs}`,
          stepType: 'match_pairs',
          instructionBanner: STEP_INSTRUCTIONS.match_pairs,
          pairs: uniqueBonusPairs,
        });
      }
    }

    const singleDeckTitle =
      deckId && deckTitleMap[deckId]
        ? String(deckTitleMap[deckId]).split('::').pop().trim()
        : '';

    const sessionTitle = freeReview
      ? `Revisão livre${singleDeckTitle ? ` · ${singleDeckTitle}` : folderPrefix ? ` · ${folderPrefix.split('::').join(' › ')}` : ''}`
      : quickMinutes
        ? `Sessão rápida (${quickMinutes} min)`
        : weakOnly
          ? 'Caderno de pontos fracos'
          : blindExam && folderPrefix
            ? `Simulado misturado · ${folderPrefix.split('::').join(' › ')}`
            : folderPrefix
              ? folderPrefix.split('::').join(' › ')
              : singleDeckTitle || 'Sessão de estudo';

    return jsonResponse({
      sessionId: generateStableId('session'),
      deckTitle: sessionTitle,
      blindExam,
      weakOnly,
      freeReview,
      quickSessionMinutes: quickMinutes || null,
      steps: freeReview ? steps.map((s) => ({ ...s, freeReview: true })) : steps,
    });
  },
);
