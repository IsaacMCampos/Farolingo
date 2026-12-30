import { tryParseAiGeneratedPack } from '../../core/ai-pack-parser.js';
import {
  buildReverseSiblingCard,
  expandMultiClozeSiblings,
} from '../../core/anki-power-features.js';
import { generateStructuredCardsFromInput } from '../../core/autogenerator.js';
import { generateUniqueStableId } from '../../core/identity.js';
import { parseHierarchicalDecksJson } from '../../core/json-deck-importer.js';
import { cleanNotionMarkdown, truncatePreservingMath } from '../../core/math-text.js';
import { findDecksByExactPath, normDeckPath } from '../helpers.js';
import { addRoute } from '../router.js';
import { jsonResponse, saveStateAsync } from '../storage.js';
import {
  assertUniqueImportedCardUids,
  cardDataWithoutImportReferences,
  commitParsedHierarchicalDecks,
} from './17-json-decks.js';

addRoute(
  ({ pathname, method }) => pathname === '/api/autogenerate' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const rawTrimmed = String(body.rawText || '').trim();
    const requestedDeckRef = body.deckId;
    const hasRequestedDeckRef =
      requestedDeckRef !== undefined && requestedDeckRef !== null && requestedDeckRef !== '' && requestedDeckRef !== '__new__';
    if (
      hasRequestedDeckRef &&
      (!Number.isSafeInteger(Number(requestedDeckRef)) || Number(requestedDeckRef) <= 0)
    ) {
      return jsonResponse({ error: 'Baralho de destino inválido.' }, 400);
    }
    const looksLikeJsonInput =
      rawTrimmed.startsWith('{') || rawTrimmed.startsWith('[') || /```(?:json)?/i.test(rawTrimmed);
    const hierarchyPack = looksLikeJsonInput
      ? parseHierarchicalDecksJson(rawTrimmed, {
          rootPrefix: body.rootPrefix || '',
          fallbackDeckTitle: (body.title || '').trim() || 'Novo Estudo Automático',
          validateReferences: true,
        })
      : { ok: false };

    const aiPack = tryParseAiGeneratedPack(body.rawText);
    if (looksLikeJsonInput && !hierarchyPack.ok) {
      return jsonResponse({ error: hierarchyPack.error || 'JSON de baralhos inválido.' }, 400);
    }

    // Se o JSON contém múltiplos baralhos/subpastas (ou árvore de pastas que o parser simples não lê),
    // preserva 100% da hierarquia de pastas e subpastas!
    if (
      hierarchyPack.ok &&
      (hierarchyPack.totalDecks > 1 ||
        (!aiPack && hierarchyPack.totalDecks >= 1) ||
        (hierarchyPack.decks[0]?.path?.includes('::') && !(body.title || '').trim()))
    ) {
      const allHierarchyCards = hierarchyPack.decks.flatMap((d) =>
        d.cards.map((c) => ({ ...c, _targetDeckPath: d.path })),
      );
      if (body.previewOnly) {
        return jsonResponse({
          ok: true,
          isAiPack: true,
          isHierarchyPack: true,
          hierarchyDecks: hierarchyPack.decks.map((d) => ({
            path: d.path,
            cardCount: d.cards.length,
          })),
          deckMeta: {
            title:
              hierarchyPack.totalDecks === 1
                ? hierarchyPack.decks[0].path
                : `${hierarchyPack.topFolders.join(', ')} (${hierarchyPack.totalDecks} baralhos)`,
            description: `Árvore JSON com ${hierarchyPack.totalDecks} baralho(s) e ${hierarchyPack.totalCards} cartões.`,
            icon: '📁',
            color: '#6366f1',
          },
          coverageSummary: hierarchyPack.decks.map(
            (d) => `${d.path.replace(/::/g, ' › ')} (${d.cards.length} cartões)`,
          ),
          cards: allHierarchyCards,
        });
      }

      if (!body.deckId) {
        const committed = commitParsedHierarchicalDecks(state, hierarchyPack, {
          nowMs,
          mergeExisting: true,
        });
        await saveStateAsync(state);
        return jsonResponse({
          ok: true,
          isAiPack: true,
          isHierarchyPack: true,
          deckId: committed.firstDeckId,
          createdDecksCount: committed.createdDecksCount,
          createdCount: committed.importedCardsCount + (committed.updatedCardsCount || 0),
          updatedCardsCount: committed.updatedCardsCount || 0,
          coverageSummary: hierarchyPack.decks.map(
            (d) => `${d.path.replace(/::/g, ' › ')} (${d.cards.length} cartões)`,
          ),
          cards: allHierarchyCards,
        });
      }
    }

    const cleaned = aiPack ? body.rawText : cleanNotionMarkdown(body.rawText);
    const finalTitle =
      (body.title || '').trim() || aiPack?.deckMeta?.title || 'Novo Estudo Automático';
    const generated = aiPack
      ? aiPack.cards
      : generateStructuredCardsFromInput(cleaned, finalTitle);

    if (generated.length === 0) {
      return jsonResponse({ error: 'Cole o JSON da IA ou pelo menos 2 frases/definições.' }, 400);
    }
    assertUniqueImportedCardUids({ decks: [{ cards: generated }] }, nowMs);
    if (body.previewOnly) {
      return jsonResponse({
        ok: true,
        isAiPack: Boolean(aiPack),
        deckMeta: aiPack?.deckMeta || null,
        coverageSummary: aiPack?.coverageSummary || [],
        cards: generated,
      });
    }

    const expandedGenerated = generated.flatMap((c) =>
      expandMultiClozeSiblings(c, nowMs, state.cards),
    );
    const existingCardByUid = new Map();
    for (const card of state.cards || []) {
      if (!card?.uid) continue;
      const uid = String(card.uid);
      existingCardByUid.set(uid, existingCardByUid.has(uid) ? null : card);
    }
    for (const card of expandedGenerated) {
      const uid = String(card.uid || card.cardUid || card.card_uid || '').trim();
      if (uid && existingCardByUid.get(uid) === null) {
        const error = new Error(`UID de cartão ambíguo no estado: ${uid}.`);
        error.code = 'STATE_INTEGRITY_ERROR';
        throw error;
      }
    }

    const hasDeckRef = body.deckId !== undefined && body.deckId !== null && body.deckId !== '' && body.deckId !== '__new__';
    let deckId = hasDeckRef ? Number(body.deckId) : null;
    if (hasDeckRef && (!Number.isSafeInteger(deckId) || deckId <= 0)) {
      return jsonResponse({ error: 'Baralho de destino inválido.' }, 400);
    }
    if (!deckId) {
      const exactMatches = findDecksByExactPath(state.decks, finalTitle);
      if (exactMatches.length > 1) {
        return jsonResponse({ error: 'Caminho de baralho ambíguo; informe deckId.' }, 409);
      }
      const existingSameTitle = exactMatches[0] || null;
      if (existingSameTitle) {
        deckId = existingSameTitle.id;
        existingSameTitle.updated_at_ms = nowMs;
      } else {
        deckId = state.nextDeckId++;
        state.decks.push({
          id: deckId,
          uid: generateUniqueStableId('deck', state.decks, 'uid'),
          slug: generateUniqueStableId('deck', state.decks, 'slug'),
          title: finalTitle,
          description: aiPack?.deckMeta?.description || 'Gerado automaticamente no Farolingo',
          category: aiPack?.deckMeta?.category || 'Personalizado',
          icon: aiPack?.deckMeta?.icon || body.icon || '🧠',
          color: aiPack?.deckMeta?.color || body.color || '#6366f1',
          unit_order: state.decks.length + 1,
          crowns: 0,
          created_at: nowMs,
          updated_at_ms: nowMs,
        });
      }
    }
    if (!state.decks.some((d) => d.id === deckId)) {
      return jsonResponse({ error: 'Baralho de destino não encontrado.' }, 404);
    }
    const existingDeckCardsByFront = new Map();
    for (const ec of state.cards || []) {
      if (ec.deck_id === deckId && !ec.is_reversed_sibling) {
        const fk = `${String(ec.front || '').trim().replace(/\s+/g, ' ').toLowerCase()}|||${Number(ec.card_ord || 0)}`;
        if (!existingDeckCardsByFront.has(fk)) {
          existingDeckCardsByFront.set(fk, ec);
        }
      }
    }

    let updatedExistingCount = 0;
    let newlyInsertedCount = 0;
    for (const c of expandedGenerated) {
      const fk = `${String(c.front || '').trim().replace(/\s+/g, ' ').toLowerCase()}|||${Number(c.card_ord || 0)}`;
      const importedCardUid = String(c.uid || c.cardUid || c.card_uid || '').trim();
      const existingSameFront = importedCardUid
        ? existingCardByUid.get(importedCardUid) || null
        : existingDeckCardsByFront.get(fk);
      if (existingSameFront) {
        existingSameFront.title = c.title || existingSameFront.title;
        existingSameFront.front = c.front || existingSameFront.front;
        existingSameFront.back = c.back || existingSameFront.back;
        if (c.quiz_answer !== undefined) existingSameFront.quiz_answer = c.quiz_answer;
        if (c.explanation) existingSameFront.explanation = c.explanation;
        if (c.mnemonic) existingSameFront.mnemonic = c.mnemonic;
        if (c.hint) existingSameFront.hint = c.hint;
        if (Array.isArray(c.distractors) && c.distractors.length > 0) {
          existingSameFront.distractors = c.distractors;
        }
        if (c.word_bank) existingSameFront.word_bank = c.word_bank;
        if (c.cloze_sentence) existingSameFront.cloze_sentence = c.cloze_sentence;
        if (c.cloze_target) existingSameFront.cloze_target = c.cloze_target;
        if (c.match_left) existingSameFront.match_left = c.match_left;
        if (c.match_right) existingSameFront.match_right = c.match_right;
        if (c.image_url) existingSameFront.image_url = c.image_url;
        if (c.image_caption) existingSameFront.image_caption = c.image_caption;
        if (c.mindmap) existingSameFront.mindmap = c.mindmap;
        if (c.molecule_3d) existingSameFront.molecule_3d = c.molecule_3d;
        if (Array.isArray(c.variants) && c.variants.length > 0) {
          existingSameFront.variants = c.variants;
        }
        if (c.html_content) existingSameFront.html_content = c.html_content;
        if (Array.isArray(c.tags) && c.tags.length > 0) {
          existingSameFront.tags = Array.from(
            new Set([...(existingSameFront.tags || []), ...c.tags]),
          );
        }
        if (importedCardUid) {
          existingSameFront.deck_id = deckId;
          for (const key of ['deckId', 'deck_uid', 'deckUid', 'cardUid', 'card_uid']) {
            delete existingSameFront[key];
          }
        }
        existingSameFront.updated_at_ms = nowMs;
        updatedExistingCount++;
        continue;
      }

      const cardId = state.nextCardId++;
      const inserted = {
        ...cardDataWithoutImportReferences(c),
        id: cardId,
        uid:
          importedCardUid && !existingCardByUid.has(importedCardUid)
            ? importedCardUid
            : generateUniqueStableId('card', state.cards, 'uid'),
        deck_id: deckId,
        suspended: false,
        taught: c.card_type === 'html_interactive',
        state: 'new',
        stability: 0,
        difficulty: 5,
        ease_factor: 2.5,
        interval_days: 0,
        due_ms: nowMs,
        last_review_ms: 0,
        reps: 0,
        lapses: 0,
        created_at_ms: nowMs,
        updated_at_ms: nowMs,
        fsrs_updated_at_ms: nowMs,
      };
      state.cards.push(inserted);
      if (importedCardUid && !existingCardByUid.has(importedCardUid)) {
        existingCardByUid.set(importedCardUid, inserted);
      }
      newlyInsertedCount++;

      if (body.includeReverse || c.reverse === true || c.note_type === 'basic_reversed') {
        const rev = buildReverseSiblingCard(
          inserted,
          state.cards.filter((x) => x.deck_id === deckId),
          nowMs,
        );
        if (rev) {
          const revId = state.nextCardId++;
          state.cards.push({
            ...rev,
            id: revId,
            uid: generateUniqueStableId('card', state.cards, 'uid'),
            created_at_ms: nowMs,
            updated_at_ms: nowMs,
            fsrs_updated_at_ms: nowMs,
          });
        }
      }
    }
    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      isAiPack: Boolean(aiPack),
      deckId,
      createdCount: newlyInsertedCount + updatedExistingCount,
      updatedCardsCount: updatedExistingCount,
      coverageSummary: aiPack?.coverageSummary || [],
      cards: generated,
    });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/html-cards' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const hasDeckRef = body.deckId !== undefined && body.deckId !== null && body.deckId !== '' && body.deckId !== '__new__';
    const rawDeckId = hasDeckRef ? Number(body.deckId) : null;
    let deckId = Number.isSafeInteger(rawDeckId) && rawDeckId > 0 ? rawDeckId : null;
    if (hasDeckRef && !deckId) {
      return jsonResponse({ error: 'Baralho de destino inválido.' }, 400);
    }
    const requestedNewTitle = normDeckPath(body.newDeckTitle || '');

    if (!deckId && requestedNewTitle) {
      const exactMatches = findDecksByExactPath(state.decks, requestedNewTitle);
      if (exactMatches.length > 1) {
        return jsonResponse({ error: 'Caminho de baralho ambíguo; informe deckId.' }, 409);
      }
      const existingSameTitle = exactMatches[0] || null;
      if (existingSameTitle) {
        deckId = existingSameTitle.id;
        existingSameTitle.updated_at_ms = nowMs;
      } else {
        deckId = state.nextDeckId++;
        state.decks.push({
          id: deckId,
          uid: generateUniqueStableId('deck', state.decks, 'uid'),
          slug: generateUniqueStableId('deck', state.decks, 'slug'),
          title: requestedNewTitle,
          description: 'Arquivos HTML/CSS interativos personalizados',
          category: requestedNewTitle.includes('::')
            ? requestedNewTitle.split('::')[0].trim()
            : 'HTML Interativo',
          icon: '🧩',
          color: '#ec4899',
          unit_order: state.decks.length + 1,
          crowns: 0,
          created_at: nowMs,
          updated_at_ms: nowMs,
        });
      }
    } else if (!deckId) {
      deckId = state.decks[0]?.id;
      if (!deckId) {
        deckId = state.nextDeckId++;
        state.decks.push({
          id: deckId,
          uid: generateUniqueStableId('deck', state.decks, 'uid'),
          slug: generateUniqueStableId('deck', state.decks, 'slug'),
          title: 'Módulos HTML/CSS',
          description: 'Arquivos interativos',
          category: 'HTML Interativo',
          icon: '🧩',
          color: '#ec4899',
          unit_order: state.decks.length + 1,
          crowns: 0,
          created_at: nowMs,
          updated_at_ms: nowMs,
        });
      }
    }
    if (!state.decks.some((d) => d.id === deckId)) {
      return jsonResponse({ error: 'Baralho de destino não encontrado.' }, 404);
    }
    const cardId = state.nextCardId++;
    const insertedCard = {
      id: cardId,
      uid: generateUniqueStableId('card', state.cards, 'uid'),
      deck_id: deckId,
      card_type: 'html_interactive',
      title: body.title || 'Módulo HTML/CSS',
      front: body.front || 'Complete a atividade interativa abaixo:',
      back: body.back || body.title || 'Concluído',
      match_left: truncatePreservingMath(body.title || 'HTML', 45),
      match_right: truncatePreservingMath(body.back || 'Exercício interativo HTML/CSS', 65),
      explanation: body.explanation || 'Módulo HTML/CSS agendado pelo FSRS.',
      hint: body.hint || 'Interaja diretamente com os controles da tela.',
      html_content: body.html_content ?? body.htmlContent ?? '',
      css_content: body.css_content ?? body.cssContent ?? '',
      js_content: body.js_content ?? body.jsContent ?? '',
      image_url: '',
      image_caption: '',
      distractors: [],
      word_bank: { correctBlocks: [], distractorBlocks: [] },
      tags: ['html-custom'],
      suspended: false,
      taught: true,
      state: 'new',
      stability: 0,
      difficulty: 5,
      ease_factor: 2.5,
      interval_days: 0,
      due_ms: nowMs,
      last_review_ms: 0,
      reps: 0,
      lapses: 0,
      created_at_ms: nowMs,
      updated_at_ms: nowMs,
      fsrs_updated_at_ms: nowMs,
    };
    state.cards.push(insertedCard);
    await saveStateAsync(state);
    return jsonResponse({ ok: true, cardId, deckId, card: insertedCard });
  },
);

addRoute(
  ({ pathname, method }) => pathname.startsWith('/api/html-cards/') && method === 'PUT',
  async ({ pathname, body, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const target = state.cards.find((c) => c.id === cardId);
    if (!target) return jsonResponse({ error: 'Não encontrado' }, 404);
    if (body.title !== undefined) target.title = String(body.title);
    if (body.front !== undefined) target.front = String(body.front);
    if (body.back !== undefined) target.back = String(body.back);
    if (body.explanation !== undefined) target.explanation = String(body.explanation);
    if (body.hint !== undefined) target.hint = String(body.hint);
    if (body.html_content !== undefined) target.html_content = String(body.html_content);
    if (body.css_content !== undefined) target.css_content = String(body.css_content);
    if (body.js_content !== undefined) target.js_content = String(body.js_content);
    target.updated_at_ms = nowMs;
    await saveStateAsync(state);
    return jsonResponse({ ok: true });
  },
);
