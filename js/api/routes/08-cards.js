/**
 * ============================================================================
 * FAROLINGO — Busca Global com Filtros Inteligentes e Edição de Cartões
 * Arquivo: js/api/routes/08-cards.js
 * ============================================================================
 */

import { findDecksByExactPath, normDeckPath } from '../helpers.js';
import { generateUniqueStableId } from '../../core/identity.js';
import { addRoute } from '../router.js';
import { hydrateLocalCard, jsonResponse, saveStateAsync } from '../storage.js';
import {
  buildReverseSiblingCard,
  expandMultiClozeSiblings,
  filterCardsByAnkiQuery,
  isCardBuriedToday,
} from '../../core/anki-power-features.js';
import { buildCompleteWordBankBlocks, extractCoreAnswerOnly } from '../../core/card-fields.js';
import { maskClozeAsBlank, parseClozeSegments, stripHtmlKeepMath, truncatePreservingMath, unwrapAllClozeText } from '../../core/math-text.js';
import { buildRecentWeakCardSet, isCardDeferredNew } from '../../core/workload-balancer.js';

function extractDomainDistractorBlocks(allCards, deckId, correctBlocks = []) {
  const lowerCorrect = new Set(correctBlocks.map((b) => String(b || '').toLowerCase().trim()));
  const out = [];
  for (let i = allCards.length - 1; i >= 0 && out.length < 4; i--) {
    const c = allCards[i];
    if (!c || c.deck_id !== deckId || c.suspended || !c.back) continue;
    const candidateBlocks = buildCompleteWordBankBlocks(c.back, 4);
    for (const tok of candidateBlocks) {
      const clean = String(tok || '').trim();
      if (clean.length < 3 || lowerCorrect.has(clean.toLowerCase())) continue;
      if (!out.includes(clean)) {
        out.push(clean);
        if (out.length >= 4) break;
      }
    }
  }
  return out;
}

// Criação Direta e Rápida de Cartão Manual (Básico Frente/Verso, Cloze Múltiplo, Reverso, LaTeX e Imagem)
addRoute(
  ({ pathname, method }) => pathname === '/api/cards' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const incomingDeckRef = body.deck_id ?? body.deckId;
    const hasDeckRef = incomingDeckRef !== undefined && incomingDeckRef !== null && incomingDeckRef !== '' && incomingDeckRef !== '__new__';
    const rawDeckId = hasDeckRef ? Number(incomingDeckRef) : null;
    let deckId = Number.isSafeInteger(rawDeckId) && rawDeckId > 0 ? rawDeckId : null;
    if (hasDeckRef && !deckId) {
      return jsonResponse({ error: 'Baralho de destino inválido.' }, 400);
    }
    const requestedNewDeckTitle = normDeckPath(body.new_deck_title || body.newDeckTitle || '');
    const rawFront = String(body.front || '').trim();
    const rawBack = String(body.back || '').trim();
    const wantReverse = Boolean(body.createReverse || body.mode === 'reverse');
    const isCloze =
      body.mode === 'cloze' ||
      body.note_type === 'cloze' ||
      body.card_type === 'cloze' ||
      /\{\{c\d+::/i.test(rawFront) ||
      /\{\{c\d+::/i.test(String(body.cloze_sentence || ''));
    if (!rawFront) {
      return jsonResponse({ error: 'Preencha a frente (ou frase Cloze) do cartão.' }, 400);
    }
    if (!isCloze && !rawBack) {
      return jsonResponse({ error: 'Preencha o verso (resposta) do cartão.' }, 400);
    }

    if (!deckId && requestedNewDeckTitle) {
      const exactMatches = findDecksByExactPath(state.decks, requestedNewDeckTitle);
      if (exactMatches.length > 1) {
        return jsonResponse({ error: 'Caminho de baralho ambíguo; informe deckId.' }, 409);
      }
      const existingDeck = exactMatches[0] || null;
      if (existingDeck) {
        deckId = existingDeck.id;
        existingDeck.updated_at_ms = nowMs;
      } else {
        deckId = state.nextDeckId++;
        state.decks.push({
          id: deckId,
          uid: generateUniqueStableId('deck', state.decks, 'uid'),
          slug: generateUniqueStableId('deck', state.decks, 'slug'),
          title: requestedNewDeckTitle,
          description: 'Baralho personalizado criado manualmente.',
          category: requestedNewDeckTitle.includes('::')
            ? requestedNewDeckTitle.split('::')[0]
            : 'Personalizado',
          icon: body.new_deck_icon || '📚',
          color: body.new_deck_color || '#6366f1',
          unit_order: (state.decks || []).length + 1,
          crowns: 0,
          created_at: nowMs,
          updated_at_ms: nowMs,
        });
      }
    }

    if (!deckId) {
      return jsonResponse({ error: 'Selecione um baralho ou informe o nome do novo baralho.' }, 400);
    }
    const targetDeck = (state.decks || []).find((d) => d.id === deckId);
    if (!targetDeck) {
      return jsonResponse({ error: 'Baralho de destino não encontrado.' }, 404);
    }

    const cleanTags = (Array.isArray(body.tags) ? body.tags : [])
      .map((t) => String(t).toLowerCase().trim().replace(/^#+/, '').replace(/\s+/g, '-'))
      .filter(Boolean);

    let baseTemplate;
    if (isCloze) {
      const clozeSource = /\{\{c\d+::/i.test(rawFront)
        ? rawFront
        : /\{\{c\d+::/i.test(String(body.cloze_sentence || ''))
          ? String(body.cloze_sentence).trim()
          : `${rawFront}: {{c1::${rawBack || '...'}}}`;
      const segs = parseClozeSegments(clozeSource).filter((s) => s.type === 'cloze');
      const firstTarget = segs.map((s) => s.answer).filter(Boolean).join(' · ') || rawBack || '...';
      const maskedFront = maskClozeAsBlank(clozeSource, 1);
      const cleanTitle =
        String(body.title || '').trim() ||
        truncatePreservingMath(unwrapAllClozeText(clozeSource), 54) ||
        'Omissão Cloze';
      baseTemplate = {
        card_type: 'basic',
        note_type: 'cloze',
        note_raw_cloze: clozeSource,
        title: cleanTitle,
        front: maskedFront,
        back: firstTarget,
        cloze_sentence: clozeSource,
        cloze_target: stripHtmlKeepMath(firstTarget) || firstTarget,
        match_left: cleanTitle,
        match_right: extractCoreAnswerOnly(firstTarget),
        explanation: String(body.explanation || '').trim(),
        mnemonic: String(body.mnemonic || '').trim(),
        hint: String(body.hint || '').trim(),
        image_url: String(body.image_url || ''),
        image_caption: String(body.image_caption || ''),
        audio_text: String(body.audio_text || ''),
        audio_lang: String(body.audio_lang || ''),
        audio_data_uri: String(body.audio_data_uri || ''),
        tags: Array.from(new Set([...cleanTags, 'modo-cloze'])),
      };
    } else {
      const cleanTitle =
        String(body.title || '').trim() ||
        truncatePreservingMath(stripHtmlKeepMath(rawFront) || rawFront, 54) ||
        'Cartão';
      const coreRight = extractCoreAnswerOnly(rawBack);
      baseTemplate = {
        card_type: 'basic',
        note_type: wantReverse ? 'basic_reversed' : 'basic',
        title: cleanTitle,
        front: rawFront,
        back: rawBack,
        cloze_sentence: String(body.cloze_sentence || '').trim() || `${rawFront}: {{c1::${coreRight}}}`,
        cloze_target: coreRight,
        match_left: cleanTitle,
        match_right: coreRight,
        explanation: String(body.explanation || '').trim(),
        mnemonic: String(body.mnemonic || '').trim(),
        hint: String(body.hint || '').trim(),
        image_url: String(body.image_url || ''),
        image_caption: String(body.image_caption || ''),
        audio_text: String(body.audio_text || ''),
        audio_lang: String(body.audio_lang || ''),
        audio_data_uri: String(body.audio_data_uri || ''),
        tags: cleanTags,
      };
    }

    const expanded = isCloze
      ? expandMultiClozeSiblings(baseTemplate, nowMs, state.cards)
      : [baseTemplate];
    const desiredRetention = targetDeck.exam_mode ? 0.95 : 0.9;
    const createdHydrated = [];

    for (const item of expanded) {
      const cardId = state.nextCardId++;
      const coreAns = extractCoreAnswerOnly(item.back || '');
      const correctWbBlocks = buildCompleteWordBankBlocks(item.back || '', 10);
      const inserted = {
        ...item,
        id: cardId,
        uid: generateUniqueStableId('card', state.cards, 'uid'),
        deck_id: deckId,
        word_bank: {
          correctBlocks: correctWbBlocks,
          distractorBlocks: extractDomainDistractorBlocks(state.cards, deckId, correctWbBlocks),
        },
        distractors: Array.isArray(body.distractors) ? body.distractors : [],
        match_left: item.match_left || item.title || item.front,
        match_right: item.match_right || coreAns,
        suspended: false,
        taught: false,
        state: 'new',
        stability: 0,
        difficulty: 5,
        ease_factor: 2.5,
        interval_days: 0,
        due_ms: nowMs,
        scheduled_new_ms: 0,
        last_review_ms: 0,
        reps: 0,
        lapses: 0,
        leeched: false,
        flag: Math.max(0, Math.min(7, Number(body.flag || 0))),
        created_at_ms: nowMs,
        updated_at_ms: nowMs,
        fsrs_updated_at_ms: nowMs,
      };
      state.cards.push(inserted);

      let revInserted = null;
      if (!isCloze && wantReverse) {
        const rev = buildReverseSiblingCard(
          inserted,
          state.cards.filter((x) => x.deck_id === deckId),
          nowMs,
        );
        if (rev) {
          const revId = state.nextCardId++;
          revInserted = {
            ...rev,
            id: revId,
            uid: generateUniqueStableId('card', state.cards, 'uid'),
            created_at_ms: nowMs,
            updated_at_ms: nowMs,
            fsrs_updated_at_ms: nowMs,
          };
          state.cards.push(revInserted);
        }
      }

      createdHydrated.push(hydrateLocalCard(inserted, nowMs, desiredRetention));
      if (revInserted) {
        createdHydrated.push(hydrateLocalCard(revInserted, nowMs, desiredRetention));
      }
    }

    targetDeck.updated_at_ms = nowMs;
    await saveStateAsync(state);

    return jsonResponse({
      ok: true,
      deckId,
      deck: targetDeck,
      createdCount: createdHydrated.length,
      cards: createdHydrated,
    });
  },
);

// Busca Global de Cartões com sintaxe estilo Anki Browser + pré-filtragem antes de hidratar FSRS!
addRoute(
  ({ pathname, method }) => pathname === '/api/cards/search' && method === 'GET',
  async ({ url, nowMs, state }) => {
    const rawQ = (url.searchParams.get('q') || '').trim();
    const deckId = url.searchParams.get('deckId') ? Number(url.searchParams.get('deckId')) : null;
    const statusFilter = url.searchParams.get('filter') || 'all';
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    const requestedLimit = Number(url.searchParams.get('limit') || 0);
    const maxLimit = requestedLimit > 0 ? Math.min(5000, requestedLimit) : deckId ? 2000 : 300;

    const deckMap = Object.fromEntries(state.decks.map((d) => [d.id, d]));
    const weakSet = statusFilter === 'weak' ? buildRecentWeakCardSet(state.revlog) : null;

    // 1) Filtra de forma leve sobre os cartões crus ANTES de calcular intervalos FSRS
    let candidates = [];
    for (let i = state.cards.length - 1; i >= 0; i--) {
      const c = state.cards[i];
      if (deckId && c.deck_id !== deckId) continue;
      const suspended = Boolean(c.suspended);
      if (statusFilter === 'active' && suspended) continue;
      if (statusFilter === 'suspended' && !suspended) continue;
      const buriedToday = isCardBuriedToday(c, nowMs);
      if (statusFilter === 'buried' && !buriedToday) continue;
      if (statusFilter === 'flagged' && Number(c.flag || 0) <= 0) continue;
      if (statusFilter === 'html' && c.card_type !== 'html_interactive') continue;
      if (statusFilter === 'images' && !c.image_url) continue;
      if (
        statusFilter === 'weak' &&
        (suspended || !(c.lapses >= 1 || c.leeched || c.difficulty >= 7.0 || weakSet.has(c.id)))
      ) {
        continue;
      }
      if (statusFilter === 'deferred' && (suspended || !isCardDeferredNew(c, nowMs))) continue;
      if (
        statusFilter === 'no_hints' &&
        (String(c.hint || '').trim() || String(c.mnemonic || '').trim())
      ) {
        continue;
      }
      candidates.push({
        ...hydrateLocalCard(c, nowMs, deckMap[c.deck_id]?.exam_mode ? 0.95 : 0.9, {
          skipIntervalPreview: true,
        }),
        _rawRef: c,
        flag: Number(c.flag || 0),
        note_id: c.note_id || '',
        is_reversed_sibling: Boolean(c.is_reversed_sibling),
        buried_today: buriedToday,
        deck_title: deckMap[c.deck_id]?.title || 'Baralho',
        deck_icon: deckMap[c.deck_id]?.icon || '📚',
      });
    }

    if (statusFilter === 'recent') {
      candidates.sort(
        (a, b) =>
          Math.max(Number(b.updated_at_ms || 0), Number(b.id || 0)) -
          Math.max(Number(a.updated_at_ms || 0), Number(a.id || 0)),
      );
    }

    if (rawQ) {
      candidates = filterCardsByAnkiQuery(candidates, rawQ, { revlog: state.revlog, nowMs });
    }

    const totalFound = candidates.length;
    // 2) Calcula os 4 previews FSRS completos SOMENTE na fatia paginada que vai para a tela!
    const pageSlice = candidates.slice(offset, offset + maxLimit).map((item) => {
      const rawCard = item._rawRef;
      const desiredRetention = deckMap[rawCard.deck_id]?.exam_mode ? 0.95 : 0.9;
      const fullHydrated = hydrateLocalCard(rawCard, nowMs, desiredRetention);
      return {
        ...fullHydrated,
        flag: item.flag,
        note_id: item.note_id,
        is_reversed_sibling: item.is_reversed_sibling,
        buried_today: item.buried_today,
        deck_title: item.deck_title,
        deck_icon: item.deck_icon,
      };
    });

    return jsonResponse({ cards: pageSlice, totalFound, offset, limit: maxLimit });
  },
);

// Suspender / Reativar Cartão
addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') && pathname.endsWith('/suspend') && method === 'POST',
  async ({ pathname, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const target = state.cards.find((c) => c.id === cardId);
    if (!target) return jsonResponse({ error: 'Não encontrado' }, 404);
    target.suspended = !target.suspended;
    target.updated_at_ms = nowMs;
    await saveStateAsync(state);
    return jsonResponse({ ok: true, suspended: Boolean(target.suspended) });
  },
);

addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') && pathname.endsWith('/image') && method === 'PUT',
  async ({ pathname, body, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const target = state.cards.find((c) => c.id === cardId);
    if (target) {
      target.image_url = String(body.image_url || '');
      target.image_caption = String(body.image_caption || '');
      target.updated_at_ms = nowMs;
      await saveStateAsync(state);
    }
    return jsonResponse({ ok: true });
  },
);

// Edição Completa de Cartão
addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') &&
    method === 'PUT' &&
    !pathname.endsWith('/image'),
  async ({ pathname, body, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const target = state.cards.find((c) => c.id === cardId);
    if (!target) return jsonResponse({ error: 'Não encontrado' }, 404);

    const requestedDeckId = body.deck_id ?? body.deckId;
    if (requestedDeckId !== undefined) {
      const nextDeckId = Number(requestedDeckId);
      if (!Number.isSafeInteger(nextDeckId) || !state.decks.some((d) => d.id === nextDeckId)) {
        return jsonResponse({ error: 'Baralho de destino não encontrado.' }, 404);
      }
      target.deck_id = nextDeckId;
    }
    if (body.card_type !== undefined) target.card_type = String(body.card_type);
    if (body.note_type !== undefined) target.note_type = String(body.note_type);
    if (body.title !== undefined) target.title = String(body.title).trim();
    if (body.front !== undefined) target.front = String(body.front).trim();
    if (body.quiz_answer !== undefined) target.quiz_answer = String(body.quiz_answer).trim();
    if (body.back !== undefined) {
      target.back = String(body.back).trim();
      const words = buildCompleteWordBankBlocks(target.quiz_answer || target.back, 10);
      const prevDistractorBlocks = Array.isArray(target.word_bank?.distractorBlocks)
        ? target.word_bank.distractorBlocks
        : [];
      target.word_bank = body.word_bank || {
        correctBlocks: words,
        distractorBlocks: prevDistractorBlocks,
      };
    } else if (body.word_bank && typeof body.word_bank === 'object') {
      target.word_bank = body.word_bank;
    }
    if (body.explanation !== undefined) target.explanation = String(body.explanation);
    if (body.mnemonic !== undefined) target.mnemonic = String(body.mnemonic);
    if (body.hint !== undefined) target.hint = String(body.hint);
    if (body.cloze_sentence !== undefined) target.cloze_sentence = String(body.cloze_sentence);
    if (body.cloze_target !== undefined) target.cloze_target = String(body.cloze_target);
    if (body.image_url !== undefined) target.image_url = String(body.image_url);
    if (body.image_caption !== undefined) target.image_caption = String(body.image_caption);
    if (body.image_svg !== undefined) target.image_svg = String(body.image_svg);
    if (body.html_content !== undefined) target.html_content = String(body.html_content);
    if (body.css_content !== undefined) target.css_content = String(body.css_content);
    if (body.js_content !== undefined) target.js_content = String(body.js_content);
    if (body.audio_text !== undefined) target.audio_text = String(body.audio_text);
    if (body.audio_lang !== undefined) target.audio_lang = String(body.audio_lang);
    if (body.audio_data_uri !== undefined) target.audio_data_uri = String(body.audio_data_uri);
    if (body.occlusion_data !== undefined) target.occlusion_data = body.occlusion_data;
    if (Array.isArray(body.distractors)) target.distractors = body.distractors;
    if (Array.isArray(body.tags)) {
      target.tags = body.tags
        .map((t) => String(t).toLowerCase().trim().replace(/^#+/, '').replace(/\s+/g, '-'))
        .filter(Boolean);
    }
    if (body.suspended !== undefined) target.suspended = Boolean(body.suspended);
    if (body.flag !== undefined) target.flag = Math.max(0, Math.min(7, Number(body.flag || 0)));
    if (body.variants !== undefined) target.variants = body.variants;
    if (body.mindmap !== undefined) target.mindmap = body.mindmap;
    if (body.molecule_3d !== undefined) target.molecule_3d = body.molecule_3d;

    if (body.match_left !== undefined) {
      target.match_left = String(body.match_left).trim();
    } else if (body.title !== undefined || body.front !== undefined || !target.match_left) {
      target.match_left = target.title || target.front;
    }
    if (body.match_right !== undefined) {
      target.match_right = String(body.match_right).trim();
    } else if (body.back !== undefined || !target.match_right) {
      target.match_right = extractCoreAnswerOnly(target.back);
    }
    target.updated_at_ms = nowMs;

    let createdReverse = null;
    if (body.createReverse === true) {
      const deckCards = state.cards.filter((c) => c.deck_id === target.deck_id);
      const revTemplate = buildReverseSiblingCard(target, deckCards, nowMs);
      if (revTemplate) {
        const revId = state.nextCardId++;
        createdReverse = { ...revTemplate, id: revId, uid: generateUniqueStableId('card', state.cards, 'uid') };
        state.cards.push(createdReverse);
      }
    }

    await saveStateAsync(state);
    const deckObj = state.decks.find((d) => d.id === target.deck_id);
    const desiredRetention = deckObj?.exam_mode ? 0.95 : 0.9;
    return jsonResponse({
      ok: true,
      card: hydrateLocalCard(target, nowMs, desiredRetention),
      createdReverse: createdReverse ? hydrateLocalCard(createdReverse, nowMs, desiredRetention) : null,
    });
  },
);
