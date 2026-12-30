import { addRoute } from '../router.js';
import { generateUniqueStableId } from '../../core/identity.js';
import { jsonResponse, saveStateAsync } from '../storage.js';

addRoute(
  ({ pathname, method }) => pathname === '/api/occlusion-cards' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const incoming = Array.isArray(body.cards) ? body.cards : [];
    if (incoming.length === 0) {
      return jsonResponse({ error: 'Desenhe pelo menos 1 caixa de oclusão.' }, 400);
    }
    const wantsNewDeck =
      body.deckId === undefined || body.deckId === null || body.deckId === '' || body.deckId === '__new__';
    const rawDeckId = wantsNewDeck ? null : Number(body.deckId);
    if (!wantsNewDeck && (!Number.isSafeInteger(rawDeckId) || rawDeckId <= 0)) {
      return jsonResponse({ error: 'Identificador de baralho inválido.' }, 400);
    }
    let deckId = wantsNewDeck ? null : rawDeckId;
    if (deckId === null) {
      deckId = state.nextDeckId++;
      const cleanDeckTitle = String(body.newDeckTitle || '').trim() || 'Oclusão de Imagem Interativa';
      state.decks.push({
        id: deckId,
        uid: generateUniqueStableId('deck', state.decks, 'uid'),
        slug: generateUniqueStableId('deck', state.decks, 'slug'),
        title: cleanDeckTitle,
        description: 'Cartões visuais gerados com Oclusão de Imagem',
        category: cleanDeckTitle.includes('::') ? cleanDeckTitle.split('::')[0].trim() : 'Oclusão de Imagem',
        icon: '🖼️',
        color: '#ec4899',
        unit_order: state.decks.length + 1,
        crowns: 0,
        created_at: nowMs,
        updated_at_ms: nowMs,
      });
    }
    if (!state.decks.some((d) => d.id === deckId)) {
      return jsonResponse({ error: 'Baralho de destino não encontrado.' }, 404);
    }
    const createdCards = [];
    for (const c of incoming) {
      const cardId = state.nextCardId++;
      const inserted = {
        id: cardId,
        uid: generateUniqueStableId('card', state.cards, 'uid'),
        deck_id: deckId,
        card_type: 'html_interactive',
        title: c.title || 'Oclusão de Imagem',
        front: c.front || 'Identifique o rótulo destacado:',
        back: c.back || 'Rótulo revelado',
        match_left: (c.title || 'Oclusão').slice(0, 50),
        match_right: (c.back || 'Rótulo').slice(0, 65),
        explanation: c.explanation || 'Oclusão de imagem ativa no FSRS-5.',
        mnemonic: '',
        hint: c.hint || 'Pense no nome antes de clicar para revelar!',
        html_content: c.html_content || '',
        css_content: c.css_content || '',
        js_content: c.js_content || '',
        image_url: c.image_url || '',
        image_caption: c.image_caption || '',
        distractors: [],
        word_bank: { correctBlocks: [], distractorBlocks: [] },
        tags: c.tags || ['oclusao-imagem', 'visual'],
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
      state.cards.push(inserted);
      createdCards.push(inserted);
    }
    await saveStateAsync(state);
    return jsonResponse({ ok: true, deckId, createdCount: createdCards.length, cards: createdCards });
  },
);
