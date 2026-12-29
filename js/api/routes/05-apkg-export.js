import { exportDeckToApkgInBrowser } from '../../apkg/apkg-export.js';
import { normDeckPath } from '../helpers.js';
import { addRoute } from '../router.js';
import { jsonResponse } from '../storage.js';

addRoute(
  ({ pathname, method }) => pathname.startsWith('/api/export/apkg/') && method === 'GET',
  async ({ pathname, url, state }) => {
    const deckId = Number(pathname.split('/')[4]);
    const deck = state.decks.find((d) => d.id === deckId);
    if (!deck) return jsonResponse({ error: 'Baralho não encontrado' }, 404);

    const rootPath = normDeckPath(deck.title);
    const includeSubdecks = url.searchParams.get('includeSubdecks') !== '0';
    const matchingDecks = includeSubdecks
      ? state.decks.filter((d) => {
          if (d.id === deckId) return true;
          const cur = normDeckPath(d.title);
          return Boolean(rootPath && cur.startsWith(`${rootPath}::`));
        })
      : [deck];

    const deckTitleById = Object.fromEntries(matchingDecks.map((d) => [d.id, normDeckPath(d.title)]));
    const matchedIds = new Set(matchingDecks.map((d) => d.id));
    const deckCards = state.cards
      .filter((c) => matchedIds.has(c.deck_id))
      .map((c) => ({ ...c, _deckTitle: deckTitleById[c.deck_id] || rootPath }));

    const apkgBlob = await exportDeckToApkgInBrowser(deck, deckCards, matchingDecks);
    return new Response(apkgBlob, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
      },
    });
  },
);

addRoute(
  ({ pathname, method }) =>
    pathname === '/api/export/apkg-folder' && (method === 'GET' || method === 'POST'),
  async ({ body, url, state }) => {
    const rawPrefix = url?.searchParams?.get('prefix') ?? body?.prefix ?? '';
    const prefix = normDeckPath(rawPrefix);
    if (!prefix) return jsonResponse({ error: 'Pasta inválida.' }, 400);
    const matchingDecks = state.decks.filter((d) => {
      const cur = normDeckPath(d.title);
      return cur === prefix || cur.startsWith(`${prefix}::`);
    });
    if (matchingDecks.length === 0) {
      return jsonResponse({ error: 'Nenhum baralho encontrado nesta pasta.' }, 404);
    }
    const deckTitleById = Object.fromEntries(matchingDecks.map((d) => [d.id, normDeckPath(d.title)]));
    const matchedIds = new Set(matchingDecks.map((d) => d.id));
    const deckCards = state.cards
      .filter((c) => matchedIds.has(c.deck_id))
      .map((c) => ({ ...c, _deckTitle: deckTitleById[c.deck_id] || prefix }));

    const virtualDeck = { title: prefix, description: `Pasta exportada do Farolingo (${matchingDecks.length} baralhos)` };
    const apkgBlob = await exportDeckToApkgInBrowser(virtualDeck, deckCards, matchingDecks);
    return new Response(apkgBlob, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
      },
    });
  },
);
