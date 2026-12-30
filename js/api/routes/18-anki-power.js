/**
 * ============================================================================
 * FAROLINGO — Rotas Power-User: Estatísticas Anki, Bandeiras, Bury, Reversos e AnkiConnect
 * Arquivo: js/api/routes/18-anki-power.js
 * ============================================================================
 */

import {
  buildAnkiFullStats,
  buildReverseSiblingCard,
  buryCardToday,
  buryNoteSiblingsToday,
  expandMultiClozeSiblings,
  filterCardsByAnkiQuery,
  unburyCards,
} from '../../core/anki-power-features.js';
import { generateUniqueStableId } from '../../core/identity.js';
import { parseHierarchicalDecksJson } from '../../core/json-deck-importer.js';
import { findDecksByExactPath, normDeckPath } from '../helpers.js';
import { addRoute } from '../router.js';
import { hydrateLocalCard, jsonResponse, saveStateAsync } from '../storage.js';
import { commitParsedHierarchicalDecks } from './17-json-decks.js';

// 1) Estatísticas Completas estilo Anki + Review Heatmap de 365 dias
addRoute(
  ({ pathname, method }) => pathname === '/api/stats/full' && method === 'GET',
  async ({ url, nowMs, state }) => {
    const yearParam = url.searchParams.get('year');
    const fullStats = buildAnkiFullStats(
      state.cards || [],
      state.decks || [],
      state.revlog || [],
      nowMs,
      yearParam ? Number(yearParam) : null,
    );
    return jsonResponse({ ok: true, stats: fullStats });
  },
);

// 2) Marcar / alternar Bandeira Colorida do Anki (`flag: 0..6`)
addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') && pathname.endsWith('/flag') && method === 'POST',
  async ({ pathname, body, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const card = state.cards.find((c) => c.id === cardId);
    if (!card) return jsonResponse({ error: 'Cartão não encontrado.' }, 404);

    const requested = Number(body?.flag ?? 0);
    // Se apertar Ctrl+1 novamente sobre um cartão que já tem flag 1 (com toggleIfSame !== false), limpa para 0!
    const nextFlag =
      body?.toggleIfSame !== false && Number(card.flag || 0) === requested && requested > 0
        ? 0
        : Math.max(0, Math.min(7, requested));
    card.flag = nextFlag;
    card.updated_at_ms = nowMs;
    await saveStateAsync(state);
    return jsonResponse({ ok: true, cardId, flag: nextFlag });
  },
);

// 3) Ocultar cartão até amanhã (*Bury Card* / *Bury Note Siblings*)
addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') && pathname.endsWith('/bury') && method === 'POST',
  async ({ pathname, body, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const card = state.cards.find((c) => c.id === cardId);
    if (!card) return jsonResponse({ error: 'Cartão não encontrado.' }, 404);

    buryCardToday(card, nowMs);
    let siblingsBuried = 0;
    if (body?.burySiblings !== false && card.note_id) {
      siblingsBuried = buryNoteSiblingsToday(state.cards, card, nowMs);
    }
    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      cardId,
      buried_until_day: card.buried_until_day,
      siblingsBuried,
    });
  },
);

// 4) Reexibir cartões ocultos hoje (*Unbury*)
addRoute(
  ({ pathname, method }) => pathname === '/api/cards/unbury' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const deckIdSet =
      Array.isArray(body?.deckIds) && body.deckIds.length > 0
        ? new Set(body.deckIds.map(Number))
        : body?.deckId
          ? new Set([Number(body.deckId)])
          : null;
    const unburiedCount = unburyCards(state.cards, deckIdSet, nowMs);
    await saveStateAsync(state);
    return jsonResponse({ ok: true, unburiedCount });
  },
);

// 5) Gerar cartão irmão Reverso (`Verso → Frente`) em 1 clique para um cartão ou baralho inteiro
addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') && pathname.endsWith('/create-reverse') && method === 'POST',
  async ({ pathname, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const source = state.cards.find((c) => c.id === cardId);
    if (!source) return jsonResponse({ error: 'Cartão não encontrado.' }, 404);

    const deckCards = state.cards.filter((c) => c.deck_id === source.deck_id);
    const revTemplate = buildReverseSiblingCard(source, deckCards, nowMs);
    if (!revTemplate) {
      return jsonResponse({
        ok: true,
        alreadyExisted: true,
        createdCount: 0,
        message: 'Este cartão já possui seu par reverso (Verso → Frente).',
      });
    }

    const newId = state.nextCardId++;
    const newCard = {
      ...revTemplate,
      id: newId,
      uid: generateUniqueStableId('card', state.cards, 'uid'),
    };
    state.cards.push(newCard);
    await saveStateAsync(state);

    return jsonResponse({
      ok: true,
      createdCount: 1,
      reverseCard: hydrateLocalCard(newCard, nowMs),
    });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/decks/create-reverse' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const deckId = Number(body?.deckId);
    const deck = state.decks.find((d) => d.id === deckId);
    if (!deck) return jsonResponse({ error: 'Baralho não encontrado.' }, 404);

    const originals = state.cards.filter(
      (c) => c.deck_id === deckId && !c.is_reversed_sibling && c.card_type !== 'html_interactive',
    );
    let createdCount = 0;
    for (const src of originals) {
      const currentDeckCards = state.cards.filter((c) => c.deck_id === deckId);
      const rev = buildReverseSiblingCard(src, currentDeckCards, nowMs);
      if (rev) {
        const newId = state.nextCardId++;
        state.cards.push({
          ...rev,
          id: newId,
          uid: generateUniqueStableId('card', state.cards, 'uid'),
        });
        createdCount++;
      }
    }
    await saveStateAsync(state);
    return jsonResponse({ ok: true, createdCount });
  },
);

// 6) Compatibilidade Nativa com Protocolo AnkiConnect v6 (`POST /api/ankiconnect`)
addRoute(
  ({ pathname, method }) => pathname === '/api/ankiconnect' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const action = String(body?.action || '');
    const version = Number(body?.version || 6);
    const params = body?.params || {};

    const reply = (result, error = null) =>
      version <= 2 ? jsonResponse(result) : jsonResponse({ result, error });

    try {
      switch (action) {
        case 'version':
          return reply(6);

        case 'deckNames':
          return reply(state.decks.map((d) => d.title));

        case 'deckNamesAndIds': {
          const map = {};
          for (const d of state.decks) map[d.title] = d.id;
          return reply(map);
        }

        case 'createDeck': {
          const clean = normDeckPath(params.deck || '');
          if (!clean) return reply(null, 'Deck name is required');
          const exactMatches = findDecksByExactPath(state.decks, clean);
          if (exactMatches.length > 1) {
            return reply(null, 'Deck name is ambiguous; use a numeric deck id.');
          }
          if (exactMatches[0]) return reply(exactMatches[0].id);
          const newId = state.nextDeckId++;
          state.decks.push({
            id: newId,
            uid: generateUniqueStableId('deck', state.decks, 'uid'),
            slug: generateUniqueStableId('deck', state.decks, 'slug'),
            title: clean,
            description: 'Criado via AnkiConnect',
            category: clean.split('::')[0] || 'Geral',
            icon: '📘',
            color: '#6366f1',
            unit_order: state.decks.length + 1,
            crowns: 0,
            created_at: nowMs,
            updated_at_ms: nowMs,
          });
          await saveStateAsync(state);
          return reply(newId);
        }

        case 'modelNames':
          return reply(['Basic', 'Basic (and reversed card)', 'Cloze']);

        case 'modelFieldNames': {
          const m = String(params.modelName || 'Basic').toLowerCase();
          if (m.includes('cloze')) return reply(['Text', 'Back Extra']);
          return reply(['Front', 'Back']);
        }

        case 'canAddNotes': {
          const notes = Array.isArray(params.notes) ? params.notes : [];
          return reply(
            notes.map((n) => {
              const fields = n?.fields || {};
              const front = String(fields.Front ?? fields.Text ?? fields.Frente ?? '').trim();
              return Boolean(front);
            }),
          );
        }

        case 'addNote':
        case 'addNotes': {
          const notesInput = action === 'addNote' ? [params.note] : params.notes || [];
          const createdNoteIds = [];

          for (const note of notesInput) {
            if (!note) {
              createdNoteIds.push(null);
              continue;
            }
            const deckName = normDeckPath(note.deckName || 'Default') || 'Default';
            const modelName = String(note.modelName || 'Basic');
            const fields = note.fields || {};
            const front = String(
              fields.Front ?? fields.Text ?? fields.Frente ?? Object.values(fields)[0] ?? '',
            ).trim();
            const back = String(
              fields.Back ?? fields['Back Extra'] ?? fields.Verso ?? Object.values(fields)[1] ?? '',
            ).trim();
            if (!front) {
              createdNoteIds.push(null);
              continue;
            }

            const parsed = parseHierarchicalDecksJson({
              decks: [
                {
                  title: deckName,
                  cards: [
                    {
                      front,
                      back: back || front,
                      tags: Array.isArray(note.tags) ? note.tags : [],
                    },
                  ],
                },
              ],
            });

            if (!parsed.ok || parsed.decks.length === 0) {
              createdNoteIds.push(null);
              continue;
            }

            const expandedCards = [];
            const noteId = generateUniqueStableId('note', state.cards, 'note_id');
            for (const c of parsed.decks[0].cards) {
              const multi = expandMultiClozeSiblings({ ...c, note_id: String(noteId) }, nowMs);
              expandedCards.push(...multi);
            }
            parsed.decks[0].cards = expandedCards;

            const committed = commitParsedHierarchicalDecks(state, parsed, { nowMs, mergeExisting: true });

            if (/reversed/i.test(modelName)) {
              const targetDeck = state.decks.find((d) => d.id === committed.firstDeckId);
              if (targetDeck) {
                const deckCards = state.cards.filter((c) => c.deck_id === targetDeck.id);
                const lastAdded = deckCards[deckCards.length - 1];
                if (lastAdded) {
                  lastAdded.note_id = String(noteId);
                  const rev = buildReverseSiblingCard(lastAdded, deckCards, nowMs);
                  if (rev) {
                    const revId = state.nextCardId++;
                    state.cards.push({
                      ...rev,
                      id: revId,
                      uid: generateUniqueStableId('card', state.cards, 'uid'),
                    });
                  }
                }
              }
            }

            createdNoteIds.push(noteId);
          }

          await saveStateAsync(state);
          return reply(action === 'addNote' ? createdNoteIds[0] : createdNoteIds);
        }

        case 'findCards':
        case 'findNotes': {
          const deckMap = Object.fromEntries(state.decks.map((d) => [d.id, d]));
          const hydrated = state.cards.map((c) => ({
            ...hydrateLocalCard(c, nowMs),
            deck_title: deckMap[c.deck_id]?.title || 'Default',
          }));
          const matched = filterCardsByAnkiQuery(hydrated, params.query || '', {
            revlog: state.revlog,
            nowMs,
          });
          return reply(matched.map((c) => c.id));
        }

        case 'cardsInfo':
        case 'notesInfo': {
          const ids = new Set((params.cards || params.notes || []).map(Number));
          const deckMap = Object.fromEntries(state.decks.map((d) => [d.id, d]));
          const info = state.cards
            .filter((c) => ids.has(c.id))
            .map((c) => ({
              cardId: c.id,
              note: c.note_id || c.id,
              deckName: deckMap[c.deck_id]?.title || 'Default',
              modelName: c.note_type === 'cloze' ? 'Cloze' : c.is_reversed_sibling ? 'Basic (and reversed card)' : 'Basic',
              fields: {
                Front: { value: c.front, order: 0 },
                Back: { value: c.back, order: 1 },
              },
              tags: c.tags || [],
              interval: Number(c.interval_days || 0),
              reps: Number(c.reps || 0),
              lapses: Number(c.lapses || 0),
              flags: Number(c.flag || 0),
            }));
          return reply(info);
        }

        case 'suspend':
        case 'unsuspend': {
          const ids = new Set((params.cards || []).map(Number));
          const val = action === 'suspend';
          for (const c of state.cards) {
            if (ids.has(c.id)) {
              c.suspended = val;
              c.updated_at_ms = nowMs;
            }
          }
          await saveStateAsync(state);
          return reply(true);
        }

        case 'sync':
          await saveStateAsync(state);
          return reply(null);

        default:
          return reply(null, `Unsupported AnkiConnect action: ${action}`);
      }
    } catch (err) {
      return reply(null, err.message || 'AnkiConnect error');
    }
  },
);
