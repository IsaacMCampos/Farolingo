import { buildExamPlanKey } from '../../core/exam-planner.js';
import { generateUniqueStableId } from '../../core/identity.js';
import { moveDecksToTrash } from '../../core/trash-bin.js';
import { normDeckPath } from '../helpers.js';
import { addRoute } from '../router.js';
import { hydrateLocalCard, jsonResponse, saveStateAsync } from '../storage.js';

function getParentDeckPath(fullPath = '') {
  const parts = normDeckPath(fullPath).split('::').filter(Boolean);
  return parts.length > 1 ? parts.slice(0, -1).join('::') : '';
}

function sanitizeSingleSegmentName(raw = '') {
  return normDeckPath(String(raw || '').replace(/::+/g, ' - '));
}

function renameFolderPrefixInState(state, oldPrefix, newPrefix, nowMs) {
  if (!oldPrefix || !newPrefix || oldPrefix === newPrefix) return 0;
  let updatedCount = 0;
  for (const d of state.decks) {
    const cur = normDeckPath(d.title);
    if (cur === oldPrefix || cur.startsWith(`${oldPrefix}::`)) {
      d.title = `${newPrefix}${cur.slice(oldPrefix.length)}`;
      d.category = d.title.split('::')[0] || d.category;
      d.updated_at_ms = nowMs;
      updatedCount++;
    }
  }
  if (state.folderMeta && typeof state.folderMeta === 'object') {
    const nextMeta = {};
    for (const [k, val] of Object.entries(state.folderMeta)) {
      const cur = normDeckPath(k);
      if (cur === oldPrefix || cur.startsWith(`${oldPrefix}::`)) {
        const movedKey = `${newPrefix}${cur.slice(oldPrefix.length)}`;
        nextMeta[cur] = { deleted: true, updated_at_ms: nowMs };
        if (!val?.deleted) {
          nextMeta[movedKey] = { ...val, updated_at_ms: nowMs };
        }
      } else {
        nextMeta[k] = val;
      }
    }
    state.folderMeta = nextMeta;
  }
  if (state.examPlans && typeof state.examPlans === 'object') {
    if (!state.deletedExamPlans || typeof state.deletedExamPlans !== 'object') {
      state.deletedExamPlans = {};
    }
    const nextPlans = {};
    for (const [k, plan] of Object.entries(state.examPlans)) {
      if (plan?.scopeType === 'folder' && plan.folderPath) {
        const cur = normDeckPath(plan.folderPath);
        if (cur === oldPrefix || cur.startsWith(`${oldPrefix}::`)) {
          const movedPath = `${newPrefix}${cur.slice(oldPrefix.length)}`;
          const movedKey = buildExamPlanKey('folder', movedPath);
          state.deletedExamPlans[k] = nowMs;
          nextPlans[movedKey] = {
            ...plan,
            key: movedKey,
            folderPath: movedPath,
            updatedAtMs: nowMs,
          };
          continue;
        }
      }
      nextPlans[k] = plan;
    }
    state.examPlans = nextPlans;
  }
  return updatedCount;
}

addRoute(
  ({ pathname, method }) => pathname === '/api/decks' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const cleanTitle = normDeckPath(body.title || '');
    if (!cleanTitle) return jsonResponse({ error: 'Informe o nome da pasta ou baralho.' }, 400);
    const deckUid = generateUniqueStableId('deck', state.decks, 'uid');
    const deckSlug = generateUniqueStableId('deck', state.decks, 'slug');
    const newDeck = {
      id: state.nextDeckId++,
      slug: deckSlug,
      title: cleanTitle,
      description: body.description || 'Baralho organizado em pastas estilo Anki.',
      category: cleanTitle.includes('::')
        ? cleanTitle.split('::')[0]
        : body.category || 'Personalizado',
      icon: body.icon || '📁',
      icon_fit: body.icon_fit || 'cover',
      color: body.color || '#6366f1',
      unit_order: state.decks.length + 1,
      crowns: 0,
      created_at: nowMs,
      updated_at_ms: nowMs,
      uid: deckUid,
    };
    state.decks.push(newDeck);
    await saveStateAsync(state);
    return jsonResponse({ ok: true, deck: newDeck });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/decks/icon' && method === 'POST',
  async ({ body, nowMs, state }) => {
    if (!state.folderMeta || typeof state.folderMeta !== 'object') {
      state.folderMeta = {};
    }
    const scope = body?.scope === 'folder' ? 'folder' : 'deck';
    const nextColor = body?.color ? String(body.color) : '';
    const nextIcon = body?.icon !== undefined ? String(body.icon) : '';
    const nextFit = body?.icon_fit === 'contain' ? 'contain' : 'cover';

    if (scope === 'folder') {
      const oldPrefix = normDeckPath(body?.folderPath || '');
      if (!oldPrefix) return jsonResponse({ error: 'Pasta inválida.' }, 400);

      let prefix = oldPrefix;
      let renamed = false;
      if (body?.newLeafName !== undefined) {
        const cleanLeaf = sanitizeSingleSegmentName(body.newLeafName);
        if (!cleanLeaf) {
          return jsonResponse({ error: 'Informe um nome válido para a pasta.' }, 400);
        }
        const parent = getParentDeckPath(oldPrefix);
        prefix = parent ? `${parent}::${cleanLeaf}` : cleanLeaf;
        if (prefix !== oldPrefix) {
          renameFolderPrefixInState(state, oldPrefix, prefix, nowMs);
          renamed = true;
        }
      }

      if (body?.reset) {
        state.folderMeta[prefix] = {
          icon: '',
          color: '#4f46e5',
          icon_fit: 'cover',
          reset: true,
          updated_at_ms: nowMs,
        };
      } else {
        const prev = state.folderMeta[prefix] || {};
        state.folderMeta[prefix] = {
          icon: nextIcon,
          color: nextColor || prev.color || '#4f46e5',
          icon_fit: nextFit,
          updated_at_ms: nowMs,
        };
      }
      // Se também existir um baralho direto exatamente nesse caminho, mantém sincronizado
      // Metadados de pasta são baseados no caminho; atualiza todos os baralhos com o
      // mesmo caminho exato, sem escolher arbitrariamente um UID.
      for (const directDeck of state.decks) {
        if (normDeckPath(directDeck.title) !== prefix) continue;
        if (body?.reset) {
          directDeck.icon = '📁';
          directDeck.color = '#4f46e5';
          directDeck.icon_fit = 'cover';
        } else {
          if (nextIcon) directDeck.icon = nextIcon;
          if (nextColor) directDeck.color = nextColor;
          directDeck.icon_fit = nextFit;
        }
        directDeck.updated_at_ms = nowMs;
      }
      await saveStateAsync(state);
      return jsonResponse({ ok: true, renamed, folderPath: prefix, folderMeta: state.folderMeta });
    }

    const deckId = Number(body?.deckId);
    const deck = state.decks.find((d) => d.id === deckId);
    if (!deck) return jsonResponse({ error: 'Baralho não encontrado.' }, 404);

    let renamed = false;
    if (body?.newLeafName !== undefined) {
      const cleanLeaf = sanitizeSingleSegmentName(body.newLeafName);
      if (!cleanLeaf) {
        return jsonResponse({ error: 'Informe um nome válido para o baralho.' }, 400);
      }
      const oldTitle = normDeckPath(deck.title);
      const parent = getParentDeckPath(oldTitle);
      const nextTitle = parent ? `${parent}::${cleanLeaf}` : cleanLeaf;
      if (nextTitle !== oldTitle) {
        renameFolderPrefixInState(state, oldTitle, nextTitle, nowMs);
        deck.title = nextTitle;
        deck.category = nextTitle.includes('::') ? nextTitle.split('::')[0] : deck.category;
        renamed = true;
      }
    }

    if (body?.reset) {
      deck.icon = '📚';
      deck.color = '#6366f1';
      deck.icon_fit = 'cover';
    } else {
      if (nextIcon) deck.icon = nextIcon;
      if (nextColor) deck.color = nextColor;
      deck.icon_fit = nextFit;
    }
    deck.updated_at_ms = nowMs;
    await saveStateAsync(state);
    return jsonResponse({ ok: true, renamed, deck });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/decks/move-folder' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const oldPrefix = normDeckPath(body.oldPrefix || '');
    const newPrefix = normDeckPath(body.newPrefix || '');
    if (!oldPrefix || !newPrefix) return jsonResponse({ error: 'Caminho inválido.' }, 400);
    const updatedCount = renameFolderPrefixInState(state, oldPrefix, newPrefix, nowMs);
    if (!state.folderMeta || typeof state.folderMeta !== 'object') {
      state.folderMeta = {};
    }
    if (body.icon !== undefined || body.color !== undefined) {
      const existing = state.folderMeta[newPrefix] || {};
      state.folderMeta[newPrefix] = {
        ...existing,
        icon: body.icon !== undefined ? String(body.icon) : existing.icon || '',
        color: body.color !== undefined ? String(body.color) : existing.color || '#4f46e5',
        icon_fit: body.icon_fit === 'contain' ? 'contain' : existing.icon_fit || 'cover',
        updated_at_ms: nowMs,
      };
    }
    await saveStateAsync(state);
    return jsonResponse({ ok: true, updatedCount });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/decks/delete-folder' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const prefix = normDeckPath(body.prefix || '');
    if (!prefix) return jsonResponse({ error: 'Pasta inválida.' }, 400);
    const targetIds = new Set(
      state.decks
        .filter((d) => {
          const cur = normDeckPath(d.title);
          return cur === prefix || cur.startsWith(`${prefix}::`);
        })
        .map((d) => d.id),
    );
    moveDecksToTrash(state, targetIds, nowMs);
    if (state.folderMeta && typeof state.folderMeta === 'object') {
      for (const k of Object.keys(state.folderMeta)) {
        const cur = normDeckPath(k);
        if (cur === prefix || cur.startsWith(`${prefix}::`)) {
          state.folderMeta[k] = { deleted: true, updated_at_ms: nowMs };
        }
      }
    }
    if (state.examPlans && typeof state.examPlans === 'object') {
      if (!state.deletedExamPlans || typeof state.deletedExamPlans !== 'object') {
        state.deletedExamPlans = {};
      }
      for (const [k, plan] of Object.entries(state.examPlans)) {
        if (plan?.scopeType === 'folder' && plan.folderPath) {
          const cur = normDeckPath(plan.folderPath);
          if (cur === prefix || cur.startsWith(`${prefix}::`)) {
            state.deletedExamPlans[k] = nowMs;
            delete state.examPlans[k];
          }
        }
      }
    }
    await saveStateAsync(state);
    return jsonResponse({ ok: true, deletedDecks: targetIds.size, movedToTrash: true });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/decks/folder-exam-mode' && method === 'POST',
  async ({ body, state }) => {
    const prefix = normDeckPath(body.prefix || '');
    if (!prefix) return jsonResponse({ error: 'Pasta inválida.' }, 400);
    const matched = state.decks.filter((d) => {
      const cur = normDeckPath(d.title);
      return cur === prefix || cur.startsWith(`${prefix}::`);
    });
    const nextVal =
      body.exam_mode !== undefined
        ? Boolean(body.exam_mode)
        : !matched.every((d) => Boolean(d.exam_mode));
    matched.forEach((d) => {
      d.exam_mode = nextVal;
      d.updated_at_ms = Date.now();
    });
    await saveStateAsync(state);
    return jsonResponse({ ok: true, exam_mode: nextVal, updatedCount: matched.length });
  },
);

addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/decks/') && pathname.endsWith('/exam-mode') && method === 'POST',
  async ({ pathname, body, nowMs, state }) => {
    const deckId = Number(pathname.split('/')[3]);
    const deck = state.decks.find((d) => d.id === deckId);
    if (!deck) return jsonResponse({ error: 'Baralho não encontrado.' }, 404);
    deck.exam_mode = body.exam_mode !== undefined ? Boolean(body.exam_mode) : !deck.exam_mode;
    deck.updated_at_ms = nowMs;
    await saveStateAsync(state);
    return jsonResponse({ ok: true, exam_mode: Boolean(deck.exam_mode) });
  },
);

addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/decks/') && !pathname.endsWith('/cards') && method === 'PUT',
  async ({ pathname, body, nowMs, state }) => {
    const deckId = Number(pathname.split('/')[3]);
    const deck = state.decks.find((d) => d.id === deckId);
    if (!deck) return jsonResponse({ error: 'Baralho não encontrado.' }, 404);
    if (body.title !== undefined) deck.title = normDeckPath(body.title) || deck.title;
    if (body.description !== undefined) deck.description = String(body.description);
    if (body.icon !== undefined) deck.icon = String(body.icon);
    if (body.icon_fit !== undefined) {
      deck.icon_fit = body.icon_fit === 'contain' ? 'contain' : 'cover';
    }
    if (body.color !== undefined) deck.color = String(body.color);
    if (body.category !== undefined) {
      deck.category = String(body.category);
    } else if (deck.title.includes('::')) {
      deck.category = deck.title.split('::')[0];
    }
    deck.updated_at_ms = nowMs;
    await saveStateAsync(state);
    return jsonResponse({ ok: true, deck });
  },
);

addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/decks/') && pathname.endsWith('/cards') && method === 'GET',
  async ({ pathname, nowMs, state }) => {
    const deckId = Number(pathname.split('/')[3]);
    const deck = state.decks.find((d) => d.id === deckId);
    const desiredRetention = deck?.exam_mode ? 0.95 : 0.9;
    const cards = state.cards
      .filter((c) => c.deck_id === deckId)
      .map((c) => hydrateLocalCard(c, nowMs, desiredRetention));
    return jsonResponse({ deck, cards });
  },
);
