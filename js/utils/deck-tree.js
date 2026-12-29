import { React, registerOnAG } from '../env.js';

const { useCallback, useState } = React;
const UI_FOLDER_STATE_PREFIX = 'farolingo_folder_ui_v1:';

/**
 * Lê do localStorage o estado persistido de pastas/árvores de uma aba.
 */
function readPersistedUiState(scopeKey, fallbackValue) {
  try {
    if (typeof localStorage === 'undefined') return fallbackValue;
    const raw = localStorage.getItem(`${UI_FOLDER_STATE_PREFIX}${scopeKey}`);
    if (raw === null || raw === undefined) return fallbackValue;
    const parsed = JSON.parse(raw);
    if (
      fallbackValue !== null &&
      typeof fallbackValue === 'object' &&
      !Array.isArray(fallbackValue)
    ) {
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed
        : fallbackValue;
    }
    return parsed ?? fallbackValue;
  } catch {
    return fallbackValue;
  }
}

/**
 * Grava sincronicamente no localStorage o estado de abertura/fechamento de pastas de uma aba.
 */
function writePersistedUiState(scopeKey, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(`${UI_FOLDER_STATE_PREFIX}${scopeKey}`, JSON.stringify(value));
  } catch {}
}

/**
 * Hook React que mantém o estado de pastas abertas/fechadas salvo entre trocas de abas
 * e após fechar/reabrir o aplicativo ou navegador.
 */
function usePersistedUiState(scopeKey, fallbackValue) {
  const [state, setState] = useState(() => readPersistedUiState(scopeKey, fallbackValue));

  const setPersistedState = useCallback(
    (updater) => {
      setState((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        writePersistedUiState(scopeKey, next);
        return next;
      });
    },
    [scopeKey],
  );

  return [state, setPersistedState];
}

/**
 * Migra chaves de estado (`{ 'Mat::Alg': true }`) quando uma pasta é renomeada ou movida,
 * preservando exatamente se ela e suas subpastas estavam abertas ou fechadas.
 */
function remapFolderStateKeys(stateMap = {}, oldPrefix = '', newPrefix = '') {
  const cleanOld = normalizeFolderPath(oldPrefix);
  const cleanNew = normalizeFolderPath(newPrefix);
  if (!stateMap || typeof stateMap !== 'object' || !cleanOld || !cleanNew || cleanOld === cleanNew) {
    return stateMap;
  }
  const next = {};
  for (const [k, v] of Object.entries(stateMap)) {
    if (k === cleanOld) {
      next[cleanNew] = v;
    } else if (k.startsWith(`${cleanOld}::`)) {
      next[`${cleanNew}${k.slice(cleanOld.length)}`] = v;
    } else {
      next[k] = v;
    }
  }
  return next;
}

/**
 * Construtor de Árvore Infinita de Pastas, Subpastas e Sub-subpastas estilo Anki (`Pasta::Subpasta::Subsubpasta`).
 */
function normalizeFolderPath(raw = '') {
  return String(raw || '')
    .split('::')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('::');
}

function formatFolderBreadcrumb(raw = '') {
  return normalizeFolderPath(raw).split('::').join(' › ');
}

function getDeckLeafName(raw = '') {
  const parts = normalizeFolderPath(raw).split('::').filter(Boolean);
  return parts[parts.length - 1] || raw;
}

function getDeckParentFolder(raw = '') {
  const parts = normalizeFolderPath(raw).split('::').filter(Boolean);
  if (parts.length <= 1) return '';
  return parts.slice(0, -1).join('::');
}

/**
 * Extrai todos os caminhos de pastas e subpastas existentes para seletores rápidos.
 */
function extractAllFolderPaths(decks = [], folderMeta = {}) {
  const set = new Set();
  for (const d of decks) {
    const parts = normalizeFolderPath(d.title).split('::').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      if (i < parts.length || parts.length >= 1) {
        set.add(parts.slice(0, i).join('::'));
      }
    }
  }
  if (folderMeta && typeof folderMeta === 'object') {
    for (const rawKey of Object.keys(folderMeta)) {
      if (folderMeta[rawKey]?.deleted) continue;
      const parts = normalizeFolderPath(rawKey).split('::').filter(Boolean);
      for (let i = 1; i <= parts.length; i++) {
        set.add(parts.slice(0, i).join('::'));
      }
    }
  }
  return Array.from(set).sort((a, b) =>
    a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' }),
  );
}

/**
 * Constrói uma árvore recursiva de nós:
 * Cada nó pode ter `deck` (baralho direto naquele nível), `children` (subpastas/subbaralhos)
 * e estatísticas agregadas de toda a ramificação!
 */
function buildDeckHierarchyTree(decks = [], folderMeta = {}) {
  const rootMap = new Map();
  const safeFolderMeta = folderMeta && typeof folderMeta === 'object' ? folderMeta : {};

  function getOrCreateNode(map, segmentName, fullPath, depth) {
    if (!map.has(segmentName)) {
      map.set(segmentName, {
        name: segmentName,
        fullPath,
        depth,
        deck: null,
        childrenMap: new Map(),
      });
    }
    return map.get(segmentName);
  }

  for (const d of decks) {
    const parts = normalizeFolderPath(d.title).split('::').filter(Boolean);
    if (parts.length === 0) continue;

    let currentMap = rootMap;
    let currentPath = '';
    let lastNode = null;

    parts.forEach((seg, idx) => {
      currentPath = currentPath ? `${currentPath}::${seg}` : seg;
      lastNode = getOrCreateNode(currentMap, seg, currentPath, idx);
      currentMap = lastNode.childrenMap;
    });

    if (lastNode) {
      lastNode.deck = d;
    }
  }

  function compareNaturalNames(a, b) {
    return String(a?.name || '').localeCompare(String(b?.name || ''), 'pt-BR', {
      numeric: true,
      sensitivity: 'base',
    });
  }

  function finalizeNode(node) {
    const children = Array.from(node.childrenMap.values())
      .map(finalizeNode)
      .sort(compareNaturalNames);
    const ownDeckIds = node.deck ? [node.deck.id] : [];
    const allDeckIds = [...ownDeckIds, ...children.flatMap((ch) => ch.allDeckIds)];

    const totalCards =
      (node.deck?.totalCards || 0) + children.reduce((s, ch) => s + ch.totalCards, 0);
    const newCount = (node.deck?.newCount || 0) + children.reduce((s, ch) => s + ch.newCount, 0);
    const deferredNewCount =
      (node.deck?.deferredNewCount || 0) +
      children.reduce((s, ch) => s + (ch.deferredNewCount || 0), 0);
    const totalNewCount =
      (node.deck?.totalNewCount ?? node.deck?.newCount ?? 0) +
      children.reduce((s, ch) => s + (ch.totalNewCount ?? ch.newCount ?? 0), 0);
    const dueCount = (node.deck?.dueCount || 0) + children.reduce((s, ch) => s + ch.dueCount, 0);
    const ownActionable =
      node.deck?.actionableCount !== undefined
        ? Number(node.deck.actionableCount || 0)
        : Number(node.deck?.dueCount || 0) + Number(node.deck?.newCount || 0);
    const actionableCount =
      ownActionable + children.reduce((s, ch) => s + Number(ch.actionableCount || 0), 0);
    const decksCount = allDeckIds.length;
    const suspendedCount =
      (node.deck?.suspendedCount || 0) + children.reduce((s, ch) => s + ch.suspendedCount, 0);
    const htmlCount =
      (node.deck?.htmlCount || 0) + children.reduce((s, ch) => s + ch.htmlCount, 0);
    const learnedCount =
      (node.deck?.learnedCount || 0) + children.reduce((s, ch) => s + ch.learnedCount, 0);
    const studiedCount =
      (node.deck?.studiedCount || 0) + children.reduce((s, ch) => s + (ch.studiedCount || 0), 0);
    const masteryPercent = totalCards > 0 ? Math.round((learnedCount / totalCards) * 100) : 0;
    const isDoneForToday = totalCards > 0 && newCount === 0 && dueCount === 0;
    const isFullyReviewed = isDoneForToday && deferredNewCount === 0;

    const lastReviewMs = Math.max(
      Number(node.deck?.lastReviewMs || 0),
      ...children.map((ch) => Number(ch.lastReviewMs || 0)),
    );

    const candidateNextDues = [node.deck?.nextDueMs, ...children.map((ch) => ch.nextDueMs)]
      .map((x) => Number(x || 0))
      .filter((x) => x > 0);
    const nextDueMs =
      dueCount > 0
        ? Date.now()
        : candidateNextDues.length > 0
          ? Math.min(...candidateNextDues)
          : null;

    const isFolder = children.length > 0;
    const rawFMeta = safeFolderMeta[node.fullPath] || null;
    const fMeta = rawFMeta && !rawFMeta.deleted ? rawFMeta : null;
    const customIcon = isFolder
      ? fMeta && !fMeta.reset && fMeta.icon
        ? String(fMeta.icon)
        : ''
      : String(node.deck?.icon || '');
    const customColor = isFolder
      ? fMeta?.color || node.deck?.color || '#4f46e5'
      : node.deck?.color || '#6366f1';
    const customIconFit = isFolder
      ? fMeta?.icon_fit || node.deck?.icon_fit || 'cover'
      : node.deck?.icon_fit || 'cover';

    return {
      name: node.name,
      fullPath: node.fullPath,
      depth: node.depth,
      deck: node.deck,
      isFolder,
      customIcon,
      customColor,
      customIconFit,
      children,
      allDeckIds,
      decksCount,
      totalCards,
      newCount,
      deferredNewCount,
      totalNewCount,
      dueCount,
      actionableCount,
      suspendedCount,
      htmlCount,
      learnedCount,
      studiedCount,
      isDoneForToday,
      isFullyReviewed,
      lastReviewMs,
      nextDueMs,
      masteryPercent,
    };
  }

  return Array.from(rootMap.values()).map(finalizeNode).sort(compareNaturalNames);
}

/**
 * Formata a data/hora da próxima revisão agendada pelo FSRS em português amigável.
 */
function formatFutureDueHuman(nextDueMs, nowMs = Date.now()) {
  const ts = Number(nextDueMs || 0);
  if (!ts) return '';
  const diffMs = ts - nowMs;
  if (diffMs <= 30_000) return 'agora mesmo';

  const dueDate = new Date(ts);
  const nowDate = new Date(nowMs);
  const hhmm = dueDate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const ddmm = dueDate.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

  const diffMin = Math.round(diffMs / 60_000);
  if (diffMin < 60) {
    return `em ${Math.max(1, diffMin)} min (${hhmm})`;
  }

  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const startOfDueDay = new Date(
    dueDate.getFullYear(),
    dueDate.getMonth(),
    dueDate.getDate(),
  ).getTime();
  const calendarDays = Math.round((startOfDueDay - startOfToday) / 86_400_000);

  if (calendarDays === 0) {
    return `hoje às ${hhmm}`;
  }
  if (calendarDays === 1) {
    return `amanhã (${ddmm})`;
  }
  if (calendarDays < 30) {
    return `em ${calendarDays} dias (${ddmm})`;
  }
  const months = Math.max(1, Math.round(calendarDays / 30));
  return `em ~${months} ${months === 1 ? 'mês' : 'meses'} (${ddmm})`;
}

/**
 * Formata quando o baralho foi revisado pela última vez.
 */
function formatLastReviewedHuman(lastReviewMs, nowMs = Date.now()) {
  const ts = Number(lastReviewMs || 0);
  if (!ts) return '';
  const diffMs = Math.max(0, nowMs - ts);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 2) return 'Revisado agora';
  if (diffMin < 60) return `Revisado há ${diffMin} min`;

  const revDate = new Date(ts);
  const nowDate = new Date(nowMs);
  const startToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const startRev = new Date(
    revDate.getFullYear(),
    revDate.getMonth(),
    revDate.getDate(),
  ).getTime();
  const daysAgo = Math.round((startToday - startRev) / 86_400_000);

  if (daysAgo === 0) return 'Revisado hoje';
  if (daysAgo === 1) return 'Revisado ontem';
  return `Revisado há ${daysAgo} dias`;
}

const ALL_PERSISTED_FOLDER_SCOPES = [
  'today_expanded_folders',
  'decks_collapsed_paths',
  'arena_expanded_folders',
  'onigiri_collapsed_nodes',
  'onigiri_expanded_today',
];

/**
 * Atualiza em todas as abas salvas no localStorage o caminho de uma pasta renomeada/movida.
 */
function migratePersistedFolderRename(oldPrefix = '', newPrefix = '') {
  const cleanOld = normalizeFolderPath(oldPrefix);
  const cleanNew = normalizeFolderPath(newPrefix);
  if (!cleanOld || !cleanNew || cleanOld === cleanNew) return;
  for (const scope of ALL_PERSISTED_FOLDER_SCOPES) {
    const cur = readPersistedUiState(scope, null);
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
      writePersistedUiState(scope, remapFolderStateKeys(cur, cleanOld, cleanNew));
    }
  }
}

registerOnAG({
  buildDeckHierarchyTree,
  extractAllFolderPaths,
  formatFolderBreadcrumb,
  formatFutureDueHuman,
  formatLastReviewedHuman,
  getDeckLeafName,
  getDeckParentFolder,
  migratePersistedFolderRename,
  normalizeFolderPath,
  readPersistedUiState,
  remapFolderStateKeys,
  usePersistedUiState,
  writePersistedUiState,
});
export {
  buildDeckHierarchyTree,
  extractAllFolderPaths,
  formatFolderBreadcrumb,
  formatFutureDueHuman,
  formatLastReviewedHuman,
  getDeckLeafName,
  getDeckParentFolder,
  migratePersistedFolderRename,
  normalizeFolderPath,
  readPersistedUiState,
  remapFolderStateKeys,
  usePersistedUiState,
  writePersistedUiState,
};
