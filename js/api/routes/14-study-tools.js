/**
 * ============================================================================
 * FAROLINGO — Rotas de Ferramentas Avançadas de Estudo
 * Arquivo: js/api/routes/14-study-tools.js
 * ============================================================================
 *
 * Agrupa as rotas das novas ferramentas inteligentes:
 *   1) Modo "Data de Prova" (`/api/exam-plan/set`, `/api/exam-plan/apply`)
 *   2) Pausa / Modo Férias (`/api/vacation/pause`, `/api/vacation/resume`)
 *   3) Assistente de Cartões Difíceis (`/api/cards/:id/split`, `/api/cards/:id/quick-hint`)
 *   4) Ações em Lote na Busca Global (`/api/cards/batch`)
 */

import { addRoute } from '../router.js';
import { generateUniqueStableId } from '../../core/identity.js';
import { hydrateLocalCard, jsonResponse, saveStateAsync } from '../storage.js';
import { buildReverseSiblingCard, buryCardToday } from '../../core/anki-power-features.js';
import { buildCompleteWordBankBlocks, extractCoreAnswerOnly } from '../../core/card-fields.js';
import {
  applyExamCountdownSchedule,
  buildExamPlanKey,
  evaluateAllExamPlans,
  parseLocalIsoDateMs,
} from '../../core/exam-planner.js';
import { proposeCardSplit } from '../../core/study-analytics.js';
import { moveCardsToTrash } from '../../core/trash-bin.js';
import { pauseStudyQueue, resumeStudyQueue } from '../../core/vacation-mode.js';

// 1) Definir ou remover uma Data de Prova em baralho ou pasta
addRoute(
  ({ pathname, method }) => pathname === '/api/exam-plan/set' && method === 'POST',
  async ({ body, nowMs, state }) => {
    if (!state.examPlans || typeof state.examPlans !== 'object') {
      state.examPlans = {};
    }
    if (!state.deletedExamPlans || typeof state.deletedExamPlans !== 'object') {
      state.deletedExamPlans = {};
    }

    const scopeType = body.scopeType === 'folder' ? 'folder' : 'deck';
    const targetRef = scopeType === 'folder' ? body.folderPath : Number(body.deckId);
    const key = body.key || buildExamPlanKey(scopeType, targetRef);

    if (!body.examDateIso) {
      delete state.examPlans[key];
      state.deletedExamPlans[key] = nowMs;
      await saveStateAsync(state);
      return jsonResponse({ ok: true, removed: true, examPlans: evaluateAllExamPlans(state, nowMs) });
    }

    if (parseLocalIsoDateMs(body.examDateIso) === null) {
      return jsonResponse({ error: 'Data de prova inválida; use YYYY-MM-DD com uma data civil real.' }, 400);
    }
    if (scopeType === 'deck' && !state.decks.some((d) => d.id === targetRef)) {
      return jsonResponse({ error: 'Baralho do plano não encontrado.' }, 404);
    }

    delete state.deletedExamPlans[key];
    state.examPlans[key] = {
      key,
      scopeType,
      deckId: scopeType === 'deck' ? Number(body.deckId) : null,
      folderPath: scopeType === 'folder' ? String(body.folderPath || '').trim() : '',
      label: String(body.label || 'Prova').trim(),
      examDateIso: String(body.examDateIso).trim(),
      createdAtMs: state.examPlans[key]?.createdAtMs || nowMs,
      updatedAtMs: nowMs,
    };

    let applied = null;
    if (body.applySchedule !== false) {
      applied = applyExamCountdownSchedule(state, key, nowMs);
    }

    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      applied,
      examPlans: evaluateAllExamPlans(state, nowMs),
    });
  },
);

// Aplicar/recalcular o cronograma regressivo de uma prova existente
addRoute(
  ({ pathname, method }) => pathname === '/api/exam-plan/apply' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const key = String(body.key || '');
    const applied = applyExamCountdownSchedule(state, key, nowMs);
    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      applied,
      examPlans: evaluateAllExamPlans(state, nowMs),
    });
  },
);

// 2) Modo Férias / Pausar Fila
addRoute(
  ({ pathname, method }) => pathname === '/api/vacation/pause' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const days = body.days === undefined || body.days === null || body.days === '' ? 3 : Number(body.days);
    const vacation = pauseStudyQueue(state, days, nowMs);
    await saveStateAsync(state);
    return jsonResponse({ ok: true, vacation });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/vacation/resume' && method === 'POST',
  async ({ nowMs, state }) => {
    const result = resumeStudyQueue(state, nowMs);
    await saveStateAsync(state);
    return jsonResponse({ ok: true, ...result });
  },
);

// 3) Dividir um cartão difícil em 2 cartões menores em 1 clique!
addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') && pathname.endsWith('/split') && method === 'POST',
  async ({ pathname, body, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const original = state.cards.find((c) => c.id === cardId);
    if (!original) return jsonResponse({ error: 'Cartão não encontrado.' }, 404);

    const parts =
      Array.isArray(body.parts) && body.parts.length >= 2
        ? body.parts.slice(0, 2)
        : proposeCardSplit(original);

    if (!parts || parts.length < 2) {
      return jsonResponse({ error: 'Não foi possível dividir este cartão.' }, 400);
    }

    const [first, second] = parts;

    // Atualiza o cartão original como Parte 1 (resetando lapsos para recomeçar limpo)
    original.title = String(first.title || original.title).trim();
    original.front = String(first.front || original.front).trim();
    original.back = String(first.back || original.back).trim();
    original.hint = String(first.hint ?? original.hint ?? '').trim();
    original.match_left = original.title || original.front;
    original.match_right = extractCoreAnswerOnly(original.back);
    original.cloze_sentence = `${original.front}: {{c1::${original.match_right}}}`;
    original.cloze_target = original.match_right;
    original.word_bank = {
      correctBlocks: buildCompleteWordBankBlocks(original.back, 10),
      distractorBlocks: buildCompleteWordBankBlocks(String(second.back || ''), 4).slice(0, 3),
    };
    original.lapses = 0;
    original.leeched = false;
    original.updated_at_ms = nowMs;

    // Cria a Parte 2 no mesmo baralho com UID e note_id próprios (nunca colide na sincronização!)
    const secondBack = String(second.back || '').trim();
    const secondCore = extractCoreAnswerOnly(secondBack);
    const secondId = state.nextCardId++;
    const newCard = {
      ...original,
      id: secondId,
      uid: generateUniqueStableId('card', state.cards, 'uid'),
      note_id: generateUniqueStableId('note', state.cards, 'note_id'),
      card_ord: 0,
      is_reversed_sibling: false,
      title: String(second.title || original.title).trim(),
      front: String(second.front || '').trim(),
      back: secondBack,
      hint: String(second.hint || '').trim(),
      match_left: String(second.title || second.front || '').trim(),
      match_right: secondCore,
      cloze_sentence: `${String(second.front || '').trim()}: {{c1::${secondCore}}}`,
      cloze_target: secondCore,
      word_bank: {
        correctBlocks: buildCompleteWordBankBlocks(secondBack, 10),
        distractorBlocks: buildCompleteWordBankBlocks(original.back, 4).slice(0, 3),
      },
      state: 'new',
      taught: false,
      stability: 0,
      difficulty: 5,
      interval_days: 0,
      due_ms: nowMs,
      scheduled_new_ms: 0,
      last_review_ms: 0,
      reps: 0,
      lapses: 0,
      leeched: false,
      buried_until_day: '',
      created_at_ms: nowMs,
      updated_at_ms: nowMs,
      fsrs_updated_at_ms: nowMs,
    };
    original.fsrs_updated_at_ms = nowMs;
    state.cards.push(newCard);

    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      firstCard: hydrateLocalCard(original, nowMs),
      secondCard: hydrateLocalCard(newCard, nowMs),
    });
  },
);

// Salvar dica mnemônica rápida em 1 clique durante a sessão
addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') && pathname.endsWith('/quick-hint') && method === 'POST',
  async ({ pathname, body, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const target = state.cards.find((c) => c.id === cardId);
    if (!target) return jsonResponse({ error: 'Cartão não encontrado.' }, 404);

    const text = String(body.hint || '').trim();
    target.hint = text;
    target.mnemonic = text;
    target.updated_at_ms = nowMs;

    await saveStateAsync(state);
    return jsonResponse({ ok: true, card: hydrateLocalCard(target, nowMs) });
  },
);

// 4) Operações em lote na Busca Global (mover, liberar p/ hoje, pausar, tag, excluir)
addRoute(
  ({ pathname, method }) => pathname === '/api/cards/batch' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const ids = new Set((Array.isArray(body.cardIds) ? body.cardIds : []).map((n) => Number(n)));
    if (ids.size === 0) return jsonResponse({ ok: true, affected: 0 });

    const action = String(body.action || '');
    let affected = 0;

    if (action === 'move') {
      const targetDeckId = Number(body.targetDeckId);
      if (!Number.isSafeInteger(targetDeckId) || !state.decks.some((d) => d.id === targetDeckId)) {
        return jsonResponse({ error: 'Baralho de destino não encontrado.' }, 404);
      }
    }

    if (action === 'delete') {
      affected = moveCardsToTrash(state, ids, nowMs);
      await saveStateAsync(state);
      return jsonResponse({ ok: true, affected, movedToTrash: true });
    }

    for (const card of state.cards) {
      if (!ids.has(card.id)) continue;
      if (action === 'move' && body.targetDeckId) {
        card.deck_id = Number(body.targetDeckId);
        card.updated_at_ms = nowMs;
        affected += 1;
      } else if (action === 'release_today') {
        card.scheduled_new_ms = 0;
        if (card.state !== 'new' && Number(card.due_ms || 0) > nowMs) {
          card.due_ms = nowMs;
        }
        card.suspended = false;
        card.buried_until_day = '';
        card.updated_at_ms = nowMs;
        card.fsrs_updated_at_ms = nowMs;
        affected += 1;
      } else if (action === 'suspend') {
        card.suspended = true;
        card.updated_at_ms = nowMs;
        affected += 1;
      } else if (action === 'unsuspend') {
        card.suspended = false;
        card.updated_at_ms = nowMs;
        affected += 1;
      } else if (action === 'add_tag' && body.tag) {
        const cleanTag = String(body.tag)
          .toLowerCase()
          .trim()
          .replace(/^#+/, '')
          .replace(/\s+/g, '-');
        if (cleanTag) {
          card.tags = Array.from(new Set([...(card.tags || []), cleanTag]));
          card.updated_at_ms = nowMs;
          affected += 1;
        }
      } else if (action === 'set_flag') {
        card.flag = Math.max(0, Math.min(7, Number(body.flag || 0)));
        card.updated_at_ms = nowMs;
        affected += 1;
      } else if (action === 'bury') {
        buryCardToday(card, nowMs);
        affected += 1;
      } else if (action === 'unbury') {
        card.buried_until_day = '';
        card.updated_at_ms = nowMs;
        affected += 1;
      } else if (action === 'create_reverse') {
        const deckCards = state.cards.filter((x) => x.deck_id === card.deck_id);
        const rev = buildReverseSiblingCard(card, deckCards, nowMs);
        if (rev) {
          const revId = state.nextCardId++;
          state.cards.push({ ...rev, id: revId, uid: generateUniqueStableId('card', state.cards, 'uid') });
          affected += 1;
        }
      }
    }

    await saveStateAsync(state);
    return jsonResponse({ ok: true, affected });
  },
);
