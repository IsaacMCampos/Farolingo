import { Icons, React, jsx, registerOnAG } from '../env.js';
import { CardEditorModal } from '../components/card-editor-modal.js';
import { CardPreviewModal } from '../components/card-preview-modal.js';
import {
  DeckFolderMoveModal,
  executeQuickMoveToFolder,
} from '../components/deck-folder-move-modal.js';
import {
  DeckIconBadge,
  DeckIconPickerModal,
  renderInlineDeckIcon,
} from '../components/deck-icon-picker-modal.js';
import { ExamDateModal } from '../components/exam-date-modal.js';
import { JsonDeckImportModal } from '../components/json-deck-import-modal.js';
import { ManualCardCreatorModal } from '../components/manual-card-creator-modal.js';
import { ModalPortal } from '../components/modal-portal.js';
import { RichMathText } from '../components/rich-math-text.js';
import { getFlagMeta } from '../core/anki-power-features.js';
import { buildExamPlanKey } from '../core/exam-planner.js';
import { CLOUD_PULLED_EVENT, scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { pushToast } from '../services/diagnostics.js';
import {
  buildDeckHierarchyTree,
  extractAllFolderPaths,
  formatFolderBreadcrumb,
  formatFutureDueHuman,
  formatLastReviewedHuman,
  getDeckLeafName,
  getDeckParentFolder,
  migratePersistedFolderRename,
  normalizeFolderPath,
  remapFolderStateKeys,
  usePersistedUiState,
} from '../utils/deck-tree.js';
import { saveFileCrossPlatform } from '../utils/download.js';
import { fileToCompactImageDataUri } from '../utils/image.js';

/**
 * ============================================================================
 * FAROLINGO — Tela "Meus Baralhos" (Pastas, Cartões e Pacotes .apkg)
 * Arquivo: js/views/decks-view.js
 * ============================================================================
 *
 * Gerencia toda a coleção de estudos:
 *   - Árvore de pastas e subpastas em quantos níveis desejar
 *   - Busca rápida em todos os cartões por texto ou filtro
 *   - Importação e exportação compatível com Anki (.apkg)
 *   - Edição individual de cartões, imagens, suspensão e modo prova
 */
const { useEffect, useMemo, useState } = React;
const {
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  FileCode2,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  ImagePlus,
  ListChecks,
  PauseCircle,
  Pencil,
  Play,
  PlayCircle,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Shuffle,
  Target,
  Trash2,
  Upload,
  X,
} = Icons;
const SEARCH_FILTERS = [
  { id: 'all', label: 'Todos' },
  { id: 'weak', label: 'Com mais erros' },
  { id: 'flagged', label: 'Com bandeira' },
  { id: 'buried', label: 'Ocultos hoje' },
  { id: 'deferred', label: 'Agendados' },
  { id: 'no_hints', label: 'Sem dicas' },
  { id: 'images', label: 'Com imagem' },
  { id: 'recent', label: 'Recentes' },
  { id: 'suspended', label: 'Pausados' },
];

/** Descreve o estágio atual do cartão sem siglas técnicas. */
function formatCardMemoryLabel(card) {
  if (!card || card.state === 'new') return 'Novo';
  if (card.state === 'learning' || card.state === 'relearning') return 'Aprendendo';
  const days = Math.max(1, Math.round(Number(card.interval_days || card.stability || 1)));
  return days === 1 ? 'Intervalo: 1 dia' : `Intervalo: ${days} dias`;
}

function DecksAndApkgView({
  decks,
  folderMeta = {},
  workload,
  examPlans = [],
  trashCount = 0,
  onOpenTrash,
  onOpenGlobalSearch,
  onStartDeck,
  onStartDeckIds,
  onStartBlindExamFolder,
  onRefresh,
}) {
  const [selectedDeckId, setSelectedDeckId] = useState(null);
  const [deckCards, setDeckCards] = useState([]);
  const [loadingCards, setLoadingCards] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [collapsedPaths, setCollapsedPaths] = usePersistedUiState('decks_collapsed_paths', {
    __defaultCollapsed: true,
  });
  const [openOptionsPath, setOpenOptionsPath] = useState(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState(null);
  const [folderModal, setFolderModal] = useState(null);
  const [iconPickerTarget, setIconPickerTarget] = useState(null);
  const [draggingNode, setDraggingNode] = useState(null);
  const [dragOverPath, setDragOverPath] = useState(null);
  const [examTarget, setExamTarget] = useState(null);

  const examPlanMap = useMemo(
    () => Object.fromEntries((examPlans || []).map((p) => [p.key, p])),
    [examPlans],
  );

  // Busca global de cartões + criador manual + paginação local de baralho aberto
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchResults, setSearchResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [editingCard, setEditingCard] = useState(null);
  const [previewState, setPreviewState] = useState(null);
  const [jsonImportModalPrefix, setJsonImportModalPrefix] = useState(null);
  const [manualCreatorTarget, setManualCreatorTarget] = useState(null);
  const [deckLocalFilter, setDeckLocalFilter] = useState('');
  const [deckVisibleLimit, setDeckVisibleLimit] = useState(50);

  const decksById = useMemo(
    () => new Map((decks || []).map((d) => [d.id, d])),
    [decks],
  );

  const tree = useMemo(
    () => buildDeckHierarchyTree(decks, folderMeta),
    [decks, folderMeta],
  );
  const allFolderPaths = useMemo(() => extractAllFolderPaths(decks), [decks]);
  const isGlobalSearchActive = searchQuery.trim().length > 0 || statusFilter !== 'all';

  useEffect(() => {
    if (!isGlobalSearchActive) {
      setSearchResults(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        if (searchQuery.trim()) params.set('q', searchQuery.trim());
        if (statusFilter !== 'all') params.set('filter', statusFilter);
        const res = await fetch(`/api/cards/search?${params.toString()}`);
        const data = await res.json();
        if (!cancelled) setSearchResults(data);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, statusFilter, isGlobalSearchActive]);

  function isNodeCollapsed(node) {
    if (collapsedPaths[node.fullPath] !== undefined) {
      return Boolean(collapsedPaths[node.fullPath]);
    }
    if (collapsedPaths.__defaultCollapsed !== undefined) {
      return Boolean(collapsedPaths.__defaultCollapsed);
    }
    return true;
  }

  function toggleCollapse(node) {
    const currentlyCollapsed = isNodeCollapsed(node);
    setCollapsedPaths((prev) => ({ ...prev, [node.fullPath]: !currentlyCollapsed }));
  }

  async function reloadCurrentLists() {
    await onRefresh?.();
    if (selectedDeckId) {
      const res = await fetch(`/api/decks/${selectedDeckId}/cards`);
      if (res.ok) {
        const data = await res.json();
        setDeckCards(data.cards || []);
      } else {
        setSelectedDeckId(null);
      }
    }
    if (isGlobalSearchActive) {
      const params = new URLSearchParams();
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      if (statusFilter !== 'all') params.set('filter', statusFilter);
      const res = await fetch(`/api/cards/search?${params.toString()}`);
      const data = await res.json();
      setSearchResults(data);
    }
  }

  // Atualiza automaticamente cartões abertos/busca quando outro aparelho sincroniza
  useEffect(() => {
    const onRemoteUpdate = async () => {
      if (selectedDeckId) {
        const res = await fetch(`/api/decks/${selectedDeckId}/cards`);
        if (res.ok) {
          const data = await res.json();
          setDeckCards(data.cards || []);
        }
      }
      if (isGlobalSearchActive) {
        const params = new URLSearchParams();
        if (searchQuery.trim()) params.set('q', searchQuery.trim());
        if (statusFilter !== 'all') params.set('filter', statusFilter);
        const res = await fetch(`/api/cards/search?${params.toString()}`);
        if (res.ok) {
          const data = await res.json();
          setSearchResults(data);
        }
      }
    };
    window.addEventListener(CLOUD_PULLED_EVENT, onRemoteUpdate);
    return () => window.removeEventListener(CLOUD_PULLED_EVENT, onRemoteUpdate);
  }, [selectedDeckId, isGlobalSearchActive, searchQuery, statusFilter]);

  async function inspectDeck(deckId) {
    if (selectedDeckId === deckId) {
      setSelectedDeckId(null);
      setDeckLocalFilter('');
      setDeckVisibleLimit(50);
      return;
    }
    setSelectedDeckId(deckId);
    setDeckLocalFilter('');
    setDeckVisibleLimit(50);
    setLoadingCards(true);
    try {
      const res = await fetch(`/api/decks/${deckId}/cards`);
      const data = await res.json();
      setDeckCards(data.cards || []);
    } finally {
      setLoadingCards(false);
    }
  }

  async function handleApkgUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setNotice('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/import/apkg', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Não foi possível ler o arquivo .apkg');
      scheduleBackgroundCloudPush();
      const summaryMsg =
        `"${data.title}" importado: ${data.importedCount} cartão(ões)` +
        (Number(data.decksCount || 0) > 1 ? ` em ${data.decksCount} baralhos` : '') +
        (Number(data.skippedLargeMediaCount || 0) > 0
          ? ` (${data.skippedLargeMediaCount} mídia(s) acima do limite ignorada(s))`
          : '') +
        '.';
      setNotice(summaryMsg);
      pushToast({
        tone: 'success',
        message: summaryMsg,
        durationMs: 7500,
      });
      await onRefresh?.();
      if (data.deckId) {
        onStartDeck?.(data.deckId);
      }
    } catch (err) {
      setNotice(`${err.message}`);
    } finally {
      setImporting(false);
      e.target.value = '';
    }
  }

  async function handleReleaseDeferredBatch(deckId) {
    await fetch('/api/workload/release-deck', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deckId,
        maxCards: workload?.dailyLimit || 25,
      }),
    });
    scheduleBackgroundCloudPush();
    setNotice('Próximo lote liberado para estudar hoje.');
    await reloadCurrentLists();
  }

  async function handleDeleteCard(cardId) {
    await fetch(`/api/cards/${cardId}`, { method: 'DELETE' });
    scheduleBackgroundCloudPush();
    setNotice('Cartão movido para a Lixeira.');
    await reloadCurrentLists();
  }

  async function handleToggleSuspend(cardId) {
    await fetch(`/api/cards/${cardId}/suspend`, { method: 'POST' });
    scheduleBackgroundCloudPush();
    await reloadCurrentLists();
  }

  async function handleUpdateCardImage(cardId, file) {
    if (!file) return;
    const dataUri = await fileToCompactImageDataUri(file);
    await fetch(`/api/cards/${cardId}/image`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image_url: dataUri,
        image_caption: file.name.replace(/\.[^.]+$/, ''),
      }),
    });
    scheduleBackgroundCloudPush();
    await reloadCurrentLists();
  }

  async function handleDeleteDeckConfirmed(deck) {
    const key = `deck-${deck.id}`;
    if (confirmDeleteKey !== key) {
      setConfirmDeleteKey(key);
      return;
    }
    await fetch(`/api/decks/${deck.id}`, { method: 'DELETE' });
    setConfirmDeleteKey(null);
    if (selectedDeckId === deck.id) setSelectedDeckId(null);
    scheduleBackgroundCloudPush();
    setNotice(`Baralho "${formatFolderBreadcrumb(deck.title)}" movido para a Lixeira.`);
    await onRefresh?.();
  }

  async function handleDeleteFolderConfirmed(prefix) {
    const key = `folder-${prefix}`;
    if (confirmDeleteKey !== key) {
      setConfirmDeleteKey(key);
      return;
    }
    await fetch('/api/decks/delete-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix }),
    });
    setConfirmDeleteKey(null);
    setSelectedDeckId(null);
    scheduleBackgroundCloudPush();
    setNotice(`Pasta "${formatFolderBreadcrumb(prefix)}" movida para a Lixeira.`);
    await onRefresh?.();
  }

  async function handleExportHierarchyJson(folderPrefix = '') {
    try {
      const params = new URLSearchParams();
      if (folderPrefix) params.set('prefix', folderPrefix);
      const res = await fetch(
        `/api/export/json-decks${params.toString() ? `?${params.toString()}` : ''}`,
      );
      if (!res.ok) throw new Error('Falha ao exportar JSON.');
      const payload = await res.json();
      const jsonText = JSON.stringify(payload, null, 2);
      const safeName =
        String(folderPrefix || 'farolingo_baralhos')
          .replace(/[^a-zA-Z0-9À-ÿ_\-]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'farolingo_baralhos';
      await saveFileCrossPlatform({
        fileName: `${safeName}.json`,
        mimeType: 'application/json;charset=utf-8',
        data: jsonText,
      });
      setNotice(
        folderPrefix
          ? `Pasta "${formatFolderBreadcrumb(folderPrefix)}" exportada em JSON com todas as subpastas!`
          : 'Coleção exportada em JSON mantendo toda a organização de pastas!',
      );
    } catch (err) {
      setNotice(err.message || 'Erro ao exportar JSON.');
    }
  }

  async function handleExportDeckApkg(deck, includeSubdecks = false) {
    try {
      const q = includeSubdecks ? '?subdecks=1' : '';
      const res = await fetch(`/api/export/apkg/${deck.id}${q}`);
      if (!res.ok) throw new Error('Falha ao exportar .apkg');
      const blob = await res.blob();
      const safeName =
        String(deck.title || 'baralho')
          .replace(/[^a-zA-Z0-9À-ÿ_\-]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'baralho';
      await saveFileCrossPlatform({
        fileName: `${safeName}.apkg`,
        mimeType: 'application/octet-stream',
        data: blob,
      });
      setNotice(`Baralho "${formatFolderBreadcrumb(deck.title)}" exportado em .apkg!`);
    } catch (err) {
      setNotice(err.message || 'Erro ao exportar .apkg');
    }
  }

  async function handleExportFolderApkg(folderPrefix) {
    try {
      const params = new URLSearchParams({ prefix: folderPrefix });
      const res = await fetch(`/api/export/apkg-folder?${params.toString()}`);
      if (!res.ok) throw new Error('Falha ao exportar pasta em .apkg');
      const blob = await res.blob();
      const safeName =
        String(folderPrefix || 'pasta_baralhos')
          .replace(/[^a-zA-Z0-9À-ÿ_\-]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'pasta_baralhos';
      await saveFileCrossPlatform({
        fileName: `${safeName}.apkg`,
        mimeType: 'application/octet-stream',
        data: blob,
      });
      setNotice(`Pasta "${formatFolderBreadcrumb(folderPrefix)}" exportada em .apkg com subpastas!`);
    } catch (err) {
      setNotice(err.message || 'Erro ao exportar pasta em .apkg');
    }
  }

  function openCardPreview(card, list = [], deckTitleOverride = '') {
    setPreviewState({
      card,
      cards: Array.isArray(list) && list.length > 0 ? list : [card],
      deckTitle: deckTitleOverride || card.deck_title || decksById.get(card.deck_id)?.title || '',
    });
  }

  function renderCardRow(c, showDeckBadge = false, sourceList = []) {
    return jsx`<div
      key=${c.id}
      className=${`rounded-xl bg-white border px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition ${
        c.suspended ? 'border-amber-300 bg-amber-50/40 opacity-80' : 'border-slate-200 hover:border-indigo-200'
      }`}>
      <div
        onClick=${() => openCardPreview(c, sourceList)}
        title="Clique para visualizar o cartão completo (pergunta e resposta)"
        className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
        ${
          c.image_url &&
          jsx`<img
            src=${c.image_url}
            alt=${c.title}
            className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-50" />`
        }
        <div className="space-y-0.5 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            ${
              Number(c.flag || 0) > 0 &&
              jsx`<span
                title=${getFlagMeta(c.flag).label}
                className=${`w-2.5 h-2.5 rounded-full shrink-0 ${getFlagMeta(c.flag).dotBg}`} />`
            }
            ${
              showDeckBadge &&
              c.deck_title &&
              jsx`<span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-[10px] font-semibold inline-flex items-center gap-1 max-w-xs truncate">
                ${renderInlineDeckIcon(c.deck_icon)}
                <span className="truncate">${formatFolderBreadcrumb(c.deck_title)}</span>
              </span>`
            }
            ${
              c.is_reversed_sibling &&
              jsx`<span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-[10px] font-semibold whitespace-nowrap">
                Reverso
              </span>`
            }
            ${
              c.suspended &&
              jsx`<span className="px-2 py-0.5 rounded-md bg-amber-200 text-amber-900 text-[10px] font-semibold whitespace-nowrap">
                Pausado
              </span>`
            }
            <span className="font-semibold text-xs sm:text-sm text-slate-900 truncate">
              <${RichMathText} text=${c.front || c.title} inline />
            </span>
            ${
              c.card_type === 'html_interactive' &&
              jsx`<span className="px-2 py-0.5 rounded-md bg-pink-100 text-pink-700 text-[10px] font-semibold whitespace-nowrap">
                Interativo
              </span>`
            }
          </div>
          <div className="text-xs text-slate-500 truncate">
            <${RichMathText} text=${c.back} inline />
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1 text-[11px] font-semibold shrink-0">
        <span className="px-2 py-1 rounded-lg bg-slate-100 text-slate-600 whitespace-nowrap">
          ${formatCardMemoryLabel(c)}
        </span>

        <button
          type="button"
          onClick=${() => openCardPreview(c, sourceList)}
          title="Visualizar cartão completo no estilo da revisão"
          className="px-2 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
          <${Eye} className="w-3.5 h-3.5 text-emerald-700" />
          Ver
        </button>

        <button
          type="button"
          onClick=${() => setEditingCard(c)}
          title="Editar cartão"
          className="px-2 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
          <${Pencil} className="w-3.5 h-3.5" />
          Editar
        </button>

        <button
          type="button"
          onClick=${() => handleToggleSuspend(c.id)}
          title=${c.suspended ? 'Retomar cartão' : 'Pausar cartão'}
          className=${`p-1.5 rounded-lg cursor-pointer ${
            c.suspended
              ? 'bg-emerald-100 hover:bg-emerald-200 text-emerald-800'
              : 'bg-amber-50 hover:bg-amber-100 text-amber-800'
          }`}>
          ${
            c.suspended
              ? jsx`<${PlayCircle} className="w-3.5 h-3.5" />`
              : jsx`<${PauseCircle} className="w-3.5 h-3.5" />`
          }
        </button>

        <label
          title=${c.image_url ? 'Trocar imagem' : 'Adicionar imagem'}
          className="p-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 cursor-pointer">
          <${ImagePlus} className="w-3.5 h-3.5" />
          <input
            type="file"
            accept="image/*"
            onChange=${(e) => {
              const f = e.target.files?.[0];
              if (f) handleUpdateCardImage(c.id, f);
              e.target.value = '';
            }}
            className="hidden" />
        </label>

        <button
          type="button"
          onClick=${() => handleDeleteCard(c.id)}
          title="Excluir cartão"
          className="p-1.5 rounded-lg hover:bg-rose-100 text-slate-400 hover:text-rose-600 cursor-pointer">
          <${Trash2} className="w-4 h-4" />
        </button>
      </div>
    </div>`;
  }

  function renderTreeNode(node) {
    const isCollapsed = isNodeCollapsed(node);
    const hasSubItems = node.children && node.children.length > 0;
    const directDeck = node.deck;
    const isInspectingThisDeck = directDeck && selectedDeckId === directDeck.id;
    const isOptionsOpen = openOptionsPath === node.fullPath;
    const delKey = hasSubItems
      ? `folder-${node.fullPath}`
      : directDeck
        ? `deck-${directDeck.id}`
        : '';
    const isConfirmingDelete = delKey && confirmDeleteKey === delKey;
    const pendingToday = Number(node.newCount || 0) + Number(node.dueCount || 0);
    const isDropTarget = dragOverPath === node.fullPath;

    const planKey = hasSubItems
      ? buildExamPlanKey('folder', node.fullPath)
      : directDeck
        ? buildExamPlanKey('deck', directDeck.id)
        : null;
    const activePlan = planKey ? examPlanMap[planKey] : null;

    return jsx`<div key=${node.fullPath} className="space-y-2">
      <div
        onDragOver=${(e) => {
          if (!draggingNode) return;
          e.preventDefault();
          e.stopPropagation();
          if (dragOverPath !== node.fullPath) setDragOverPath(node.fullPath);
        }}
        onDragLeave=${(e) => {
          e.stopPropagation();
          if (dragOverPath === node.fullPath) setDragOverPath(null);
        }}
        onDrop=${async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const item = draggingNode;
          setDragOverPath(null);
          setDraggingNode(null);
          if (!item) return;
          const moved = await executeQuickMoveToFolder({
            ...item,
            targetParentPath: node.fullPath,
          });
          if (moved.ok) {
            setNotice(`Movido para "${formatFolderBreadcrumb(moved.destination)}"!`);
            await reloadCurrentLists();
          }
        }}
        className=${`rounded-xl bg-white border overflow-hidden transition ${
          isDropTarget
            ? 'border-2 border-indigo-500 ring-4 ring-indigo-100'
            : hasSubItems
              ? 'border-indigo-200/90 hover:border-indigo-300'
              : 'border-slate-200 hover:border-slate-300'
        }`}>
        <div className="px-3.5 py-2.5 sm:px-4 sm:py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div
            draggable=${true}
            onDragStart=${(e) => {
              if (e.target?.closest?.('button, a, input, select, textarea, label')) {
                e.preventDefault();
                return;
              }
              e.stopPropagation();
              e.dataTransfer.effectAllowed = 'move';
              setDraggingNode(
                hasSubItems
                  ? {
                      scope: 'folder',
                      oldPrefix: node.fullPath,
                      leafName: node.name,
                      icon: node.customIcon,
                      iconFit: node.customIconFit,
                      color: node.customColor,
                      currentParent: getDeckParentFolder(node.fullPath),
                    }
                  : {
                      scope: 'deck',
                      deck: directDeck,
                      currentParent: getDeckParentFolder(node.fullPath),
                    },
              );
            }}
            onDragEnd=${() => {
              setDraggingNode(null);
              setDragOverPath(null);
            }}
            onClick=${hasSubItems ? () => toggleCollapse(node) : undefined}
            className=${`flex items-center gap-2.5 min-w-0 flex-1 ${hasSubItems ? 'cursor-pointer' : ''}`}>
            ${
              hasSubItems &&
              jsx`<button
                type="button"
                onClick=${(e) => {
                  e.stopPropagation();
                  toggleCollapse(node);
                }}
                className="p-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 shrink-0 cursor-pointer"
                title=${isCollapsed ? 'Mostrar subpastas' : 'Recolher subpastas'}>
                ${
                  isCollapsed
                    ? jsx`<${ChevronRight} className="w-4 h-4" />`
                    : jsx`<${ChevronDown} className="w-4 h-4" />`
                }
              </button>`
            }

            <${DeckIconBadge}
              icon=${node.customIcon}
              color=${node.customColor}
              iconFit=${node.customIconFit}
              isFolder=${hasSubItems}
              isCollapsed=${isCollapsed}
              size="sm-md"
              title=${`Clique para renomear, mudar o emoji ou enviar imagem própria de "${node.name}"`}
              onClick=${() =>
                setIconPickerTarget({
                  scope: hasSubItems ? 'folder' : 'deck',
                  deckId: directDeck?.id || null,
                  folderPath: node.fullPath,
                  title: node.fullPath,
                  icon: node.customIcon,
                  color: node.customColor,
                  iconFit: node.customIconFit,
                })} />

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <h3
                  title=${node.name}
                  className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  ${node.name}
                </h3>
                <button
                  type="button"
                  title=${`Renomear "${node.name}"`}
                  onClick=${(e) => {
                    e.stopPropagation();
                    setIconPickerTarget({
                      scope: hasSubItems ? 'folder' : 'deck',
                      deckId: directDeck?.id || null,
                      folderPath: node.fullPath,
                      title: node.fullPath,
                      icon: node.customIcon,
                      color: node.customColor,
                      iconFit: node.customIconFit,
                      focusName: true,
                    });
                  }}
                  className="p-1 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-slate-100 shrink-0 cursor-pointer transition">
                  <${Pencil} className="w-3.5 h-3.5" />
                </button>

                ${
                  node.isFullyReviewed &&
                  jsx`<span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                    <${CheckCircle2} className="w-3 h-3 text-emerald-600" />
                    Em dia
                  </span>`
                }

                ${
                  !node.isFullyReviewed &&
                  node.isDoneForToday &&
                  node.deferredNewCount > 0 &&
                  jsx`<span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-semibold whitespace-nowrap shrink-0">
                    +${node.deferredNewCount} agendados
                  </span>`
                }

                ${
                  !node.isDoneForToday &&
                  node.dueCount > 0 &&
                  jsx`<span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-200 text-[10px] font-semibold whitespace-nowrap shrink-0">
                    ${node.dueCount} revisar
                  </span>`
                }

                ${
                  !node.isDoneForToday &&
                  node.dueCount === 0 &&
                  node.newCount > 0 &&
                  jsx`<span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-semibold whitespace-nowrap shrink-0">
                    ${node.newCount} ${node.newCount === 1 ? 'novo' : 'novos'}
                  </span>`
                }
              </div>

              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-0.5 text-[11px] font-medium text-slate-500">
                ${
                  hasSubItems &&
                  jsx`<span className="whitespace-nowrap">
                    ${node.children.length} ${node.children.length === 1 ? 'subpasta' : 'subpastas'}
                  </span>`
                }
                <span className="whitespace-nowrap">${node.totalCards} cartões</span>
                <span className="text-emerald-600 whitespace-nowrap">${node.masteryPercent}% fixado</span>
                ${
                  activePlan &&
                  jsx`<span className="text-indigo-600 font-semibold whitespace-nowrap">
                    Prova ${activePlan.examDateFormatted}
                  </span>`
                }
                ${
                  directDeck?.exam_mode &&
                  jsx`<span className="text-rose-600 font-semibold whitespace-nowrap">
                    Modo prova
                  </span>`
                }
                ${
                  node.suspendedCount > 0 &&
                  jsx`<span className="text-amber-700 whitespace-nowrap">
                    ${node.suspendedCount} ${node.suspendedCount === 1 ? 'pausado' : 'pausados'}
                  </span>`
                }
                ${
                  node.isDoneForToday &&
                  node.nextDueMs &&
                  jsx`<span className="text-sky-700 whitespace-nowrap">
                    Próxima: ${formatFutureDueHuman(node.nextDueMs)}
                  </span>`
                }
              </div>
            </div>
          </div>

          <div
            onClick=${(e) => e.stopPropagation()}
            className="flex items-center gap-1.5 shrink-0">
            ${
              directDeck &&
              jsx`<button
                type="button"
                onClick=${() => inspectDeck(directDeck.id)}
                title="Ver e abrir cartões deste baralho"
                className="px-2.5 py-1.5 rounded-lg btn-duo-neutral text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                <${Eye} className="w-3.5 h-3.5" />
                <span className="hidden md:inline">${isInspectingThisDeck ? 'Ocultar' : 'Cartões'}</span>
              </button>`
            }

            <button
              type="button"
              onClick=${() => {
                if (hasSubItems) {
                  setFolderModal({
                    mode: 'move_folder',
                    oldPrefix: node.fullPath,
                    parentPath: getDeckParentFolder(node.fullPath),
                    leafName: node.name,
                    icon: node.customIcon || '📁',
                    icon_fit: node.customIconFit || 'cover',
                    color: node.customColor || '#4f46e5',
                  });
                } else if (directDeck) {
                  setFolderModal({
                    mode: 'edit_deck',
                    deck: directDeck,
                    parentPath: getDeckParentFolder(directDeck.title),
                    leafName: getDeckLeafName(directDeck.title),
                    icon: directDeck.icon || '📚',
                    icon_fit: directDeck.icon_fit || 'cover',
                    color: directDeck.color || '#6366f1',
                  });
                }
              }}
              title="Mover de pasta por cliques"
              className="px-2.5 py-1.5 rounded-lg btn-duo-neutral text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
              <${FolderInput} className="w-3.5 h-3.5 text-indigo-600" />
              <span className="hidden sm:inline">Mover</span>
            </button>

            <button
              type="button"
              onClick=${() =>
                setOpenOptionsPath((prev) => (prev === node.fullPath ? null : node.fullPath))}
              title="Mais opções (Subpasta, Prova, Simulado, Revisão livre, Exportar, Excluir)"
              className=${`p-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition ${
                isOptionsOpen
                  ? 'bg-indigo-100 border-indigo-300 text-indigo-800'
                  : 'btn-duo-neutral text-slate-600'
              }`}>
              <${Settings2} className="w-4 h-4" />
            </button>

            <button
              type="button"
              disabled=${node.totalCards === 0}
              onClick=${() => {
                if (hasSubItems && node.allDeckIds.length > 0) {
                  onStartDeckIds?.(node.allDeckIds);
                } else if (directDeck) {
                  onStartDeck?.(directDeck.id);
                }
              }}
              className=${`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap ${
                node.totalCards === 0
                  ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                  : node.isDoneForToday
                    ? 'btn-duo-neutral text-indigo-700 cursor-pointer'
                    : 'btn-duo-green cursor-pointer'
              }`}>
              ${
                node.isDoneForToday
                  ? jsx`<${React.Fragment}>
                      <${Play} className="w-3.5 h-3.5" />
                      Adiantar
                    <//>`
                  : jsx`<${React.Fragment}>
                      <${Play} className="w-3.5 h-3.5 fill-current" />
                      ${node.dueCount > 0 ? `Revisar (${pendingToday})` : `Estudar (${pendingToday})`}
                    <//>`
              }
            </button>
          </div>
        </div>

        ${
          isOptionsOpen &&
          jsx`<div className="px-3.5 py-2.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick=${() =>
                  setIconPickerTarget({
                    scope: hasSubItems ? 'folder' : 'deck',
                    deckId: directDeck?.id || null,
                    folderPath: node.fullPath,
                    title: node.fullPath,
                    icon: node.customIcon,
                    color: node.customColor,
                    iconFit: node.customIconFit,
                    focusName: true,
                  })}
                className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                <${Pencil} className="w-3.5 h-3.5 text-indigo-600" />
                Renomear
              </button>

              <button
                type="button"
                onClick=${() =>
                  setFolderModal({
                    mode: 'create',
                    parentPath: node.fullPath,
                    leafName: '',
                    icon: '📂',
                    color: directDeck?.color || '#6366f1',
                  })}
                className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                <${FolderPlus} className="w-3.5 h-3.5" />
                Subpasta
              </button>

              <button
                type="button"
                onClick=${() =>
                  setExamTarget({
                    scopeType: hasSubItems ? 'folder' : 'deck',
                    deckId: directDeck?.id || null,
                    folderPath: node.fullPath,
                    title: formatFolderBreadcrumb(node.fullPath),
                    planKey,
                  })}
                className=${`px-2.5 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  activePlan
                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                    : 'bg-white hover:bg-slate-100 border-slate-200 text-slate-700'
                }`}>
                <${CalendarDays} className="w-3.5 h-3.5" />
                ${activePlan ? `Prova ${activePlan.examDateFormatted}` : 'Data de prova'}
              </button>

              <button
                type="button"
                onClick=${async () => {
                  if (hasSubItems) {
                    await fetch('/api/decks/folder-exam-mode', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ prefix: node.fullPath }),
                    });
                  } else if (directDeck) {
                    await fetch(`/api/decks/${directDeck.id}/exam-mode`, { method: 'POST' });
                  }
                  scheduleBackgroundCloudPush();
                  await onRefresh?.();
                }}
                className=${`px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer border transition whitespace-nowrap ${
                  directDeck?.exam_mode
                    ? 'bg-rose-600 text-white border-rose-700'
                    : 'bg-rose-50/70 hover:bg-rose-100 text-rose-700 border-rose-200'
                }`}>
                <${Target} className="w-3.5 h-3.5" />
                ${directDeck?.exam_mode ? 'Modo prova ativo' : 'Modo prova'}
              </button>

              ${
                hasSubItems &&
                node.totalCards > 0 &&
                jsx`<button
                  type="button"
                  onClick=${() => onStartBlindExamFolder?.(node.fullPath)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                  <${Shuffle} className="w-3.5 h-3.5" />
                  Simulado
                </button>`
              }

              ${
                node.totalCards > 0 &&
                jsx`<button
                  type="button"
                  onClick=${() => {
                    const freeOpts = { freeReview: true, scope: 'outside_due', mode: 'flashcard' };
                    if (hasSubItems && node.allDeckIds.length > 0) {
                      onStartDeckIds?.(node.allDeckIds, freeOpts);
                    } else if (directDeck) {
                      onStartDeck?.(directDeck.id, freeOpts);
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50/60 hover:bg-indigo-100 text-indigo-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                  <${RotateCcw} className="w-3.5 h-3.5 text-indigo-600" />
                  Revisão livre
                </button>`
              }

              ${
                directDeck &&
                node.deferredNewCount > 0 &&
                jsx`<button
                  type="button"
                  onClick=${() => handleReleaseDeferredBatch(directDeck.id)}
                  className="px-2.5 py-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-xs font-semibold cursor-pointer whitespace-nowrap">
                  Adiantar lote
                </button>`
              }

              ${
                hasSubItems &&
                jsx`<button
                  type="button"
                  onClick=${() => handleExportHierarchyJson(node.fullPath)}
                  className="px-2.5 py-1.5 rounded-lg btn-duo-neutral text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                  <${Download} className="w-3.5 h-3.5 text-indigo-600" />
                  Exportar JSON
                </button>`
              }

              ${
                hasSubItems &&
                jsx`<button
                  type="button"
                  onClick=${() => handleExportFolderApkg(node.fullPath)}
                  title="Exporta todos os baralhos e subpastas desta pasta preservando a hierarquia :: no Anki"
                  className="px-2.5 py-1.5 rounded-lg btn-duo-neutral text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                  <${Download} className="w-3.5 h-3.5 text-sky-600" />
                  Exportar .apkg (pasta)
                </button>`
              }

              ${
                directDeck &&
                jsx`<button
                  type="button"
                  onClick=${() => handleExportDeckApkg(directDeck, hasSubItems)}
                  className="px-2.5 py-1.5 rounded-lg btn-duo-neutral text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                  <${Download} className="w-3.5 h-3.5 text-sky-600" />
                  Exportar .apkg
                </button>`
              }

              ${
                directDeck &&
                jsx`<button
                  type="button"
                  onClick=${() => setManualCreatorTarget({ initialDeckId: directDeck.id })}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                  <${PlusCircle} className="w-3.5 h-3.5" />
                  + Novo cartão
                </button>`
              }
            </div>

            <div>
              ${
                isConfirmingDelete
                  ? jsx`<div className="inline-flex items-center gap-1 bg-rose-50 border border-rose-300 rounded-lg px-2 py-1">
                      <button
                        type="button"
                        onClick=${() =>
                          hasSubItems
                            ? handleDeleteFolderConfirmed(node.fullPath)
                            : directDeck && handleDeleteDeckConfirmed(directDeck)}
                        className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer">
                        Confirmar
                      </button>
                      <button
                        type="button"
                        onClick=${() => setConfirmDeleteKey(null)}
                        className="px-2 py-1 rounded-md text-xs font-semibold text-slate-600 hover:bg-white cursor-pointer">
                        Cancelar
                      </button>
                    </div>`
                  : jsx`<button
                      type="button"
                      onClick=${() =>
                        hasSubItems
                          ? handleDeleteFolderConfirmed(node.fullPath)
                          : directDeck && handleDeleteDeckConfirmed(directDeck)}
                      title=${hasSubItems ? 'Excluir pasta' : 'Excluir baralho'}
                      className="px-2.5 py-1.5 rounded-lg hover:bg-rose-50 text-rose-600 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer">
                      <${Trash2} className="w-3.5 h-3.5" />
                      Excluir
                    </button>`
              }
            </div>
          </div>`
        }

        ${
          isInspectingThisDeck &&
          (() => {
            const qLocal = deckLocalFilter.trim().toLowerCase();
            const filteredDeckCards = qLocal
              ? deckCards.filter((c) => {
                  const hay = `${c.front || ''} ${c.back || ''} ${c.hint || ''} ${
                    Array.isArray(c.tags) ? c.tags.join(' ') : ''
                  }`.toLowerCase();
                  return hay.includes(qLocal);
                })
              : deckCards;
            const shownDeckCards = filteredDeckCards.slice(0, deckVisibleLimit);
            const remainingCount = Math.max(0, filteredDeckCards.length - shownDeckCards.length);
            return jsx`<div className="border-t border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-slate-600">
                <span className="truncate">
                  Cartões em "${formatFolderBreadcrumb(directDeck.title)}" (${filteredDeckCards.length}/${deckCards.length})
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick=${() => setManualCreatorTarget({ initialDeckId: directDeck.id })}
                    className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer">
                    <${PlusCircle} className="w-3.5 h-3.5" />
                    + Novo cartão
                  </button>
                  ${
                    filteredDeckCards.length > 0 &&
                    jsx`<button
                      type="button"
                      onClick=${() =>
                        openCardPreview(filteredDeckCards[0], filteredDeckCards, directDeck.title)}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer">
                      <${Eye} className="w-3.5 h-3.5" />
                      Visualizar Cartões (${filteredDeckCards.length})
                    </button>`
                  }
                  ${
                    deckCards.length > 0 &&
                    jsx`<button
                      type="button"
                      onClick=${async () => {
                        const res = await fetch('/api/decks/create-reverse', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ deckId: directDeck.id }),
                        });
                        const out = await res.json();
                        scheduleBackgroundCloudPush('deck-reverse');
                        setNotice(
                          out.createdCount > 0
                            ? `${out.createdCount} cartão(ões) reverso(s) (Verso → Frente) criado(s) com sucesso!`
                            : 'Todos os cartões deste baralho já possuem par reverso!',
                        );
                        await reloadCurrentLists();
                      }}
                      title="Gera automaticamente cartões irmãos Verso → Frente (com proteção anti-spoiler no mesmo dia)"
                      className="px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold inline-flex items-center gap-1.5 cursor-pointer">
                      <${RefreshCw} className="w-3.5 h-3.5" />
                      Gerar Reversos
                    </button>`
                  }
                  ${
                    directDeck.totalCards > (workload?.dailyLimit || 35) &&
                    jsx`<button
                      type="button"
                      onClick=${() => onStartDeck?.(directDeck.id, { fullDeck: true })}
                      className="text-indigo-600 hover:text-indigo-800 font-semibold cursor-pointer">
                      Estudar todos de uma vez (${directDeck.totalCards})
                    </button>`
                  }
                </div>
              </div>

              ${
                deckCards.length > 8 &&
                jsx`<div className="ag-input-shell bg-white">
                  <${Search} className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value=${deckLocalFilter}
                    onChange=${(e) => {
                      setDeckLocalFilter(e.target.value);
                      setDeckVisibleLimit(50);
                    }}
                    placeholder="Filtrar cartões dentro deste baralho..."
                    className="text-xs text-slate-900" />
                  ${
                    deckLocalFilter &&
                    jsx`<button
                      type="button"
                      onClick=${() => setDeckLocalFilter('')}
                      className="text-slate-400 hover:text-slate-600 cursor-pointer shrink-0">
                      <${X} className="w-3.5 h-3.5" />
                    </button>`
                  }
                </div>`
              }

              ${
                loadingCards
                  ? jsx`<div className="text-sm text-slate-500 py-4">Carregando cartões...</div>`
                  : deckCards.length === 0
                    ? jsx`<div className="text-xs text-slate-500 py-3">
                        Este baralho ainda está vazio. Clique em <strong>+ Novo cartão</strong> acima para criar direto!
                      </div>`
                    : filteredDeckCards.length === 0
                      ? jsx`<div className="text-xs text-slate-500 py-3">
                          Nenhum cartão corresponde ao filtro "${deckLocalFilter}".
                        </div>`
                      : jsx`<div className="space-y-2">
                          ${shownDeckCards.map((c) => renderCardRow(c, false, filteredDeckCards))}
                          ${
                            remainingCount > 0 &&
                            jsx`<div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                              <button
                                type="button"
                                onClick=${() => setDeckVisibleLimit((prev) => prev + 50)}
                                className="px-4 py-2 rounded-xl bg-white hover:bg-indigo-50 border border-slate-200 text-xs font-bold text-indigo-700 cursor-pointer">
                                Mostrar mais (+${Math.min(50, remainingCount)}) — restam ${remainingCount}
                              </button>
                              ${
                                remainingCount > 50 &&
                                jsx`<button
                                  type="button"
                                  onClick=${() => setDeckVisibleLimit(filteredDeckCards.length)}
                                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">
                                  Mostrar todos (${filteredDeckCards.length})
                                </button>`
                              }
                            </div>`
                          }
                        </div>`
              }
            </div>`;
          })()
        }
      </div>

      ${
        hasSubItems &&
        !isCollapsed &&
        jsx`<div className="pl-3.5 sm:pl-5 border-l border-slate-200 space-y-2">
          ${node.children.map((child) => renderTreeNode(child))}
        </div>`
      }
    </div>`;
  }

  return jsx`<div className="space-y-5 animate-pop">
    <header className="rounded-2xl bg-white border border-slate-200 p-5 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
      <div className="space-y-1 min-w-0">
        <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Meus Baralhos</h1>
        <p className="text-xs sm:text-sm text-slate-600">
          Organize seus baralhos em pastas por clique, edite cartões ou importe pacotes (.apkg / JSON).
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        ${
          onOpenTrash &&
          jsx`<button
            type="button"
            onClick=${onOpenTrash}
            title="Abrir Lixeira para restaurar baralhos ou cartões excluídos"
            className="px-3.5 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-100 font-semibold text-xs sm:text-sm text-slate-700 inline-flex items-center gap-1.5 cursor-pointer">
            <${Trash2} className="w-4 h-4 text-slate-500" />
            <span>Lixeira</span>
            ${
              trashCount > 0 &&
              jsx`<span className="px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-bold">
                ${trashCount}
              </span>`
            }
          </button>`
        }

        <button
          type="button"
          onClick=${() =>
            setManualCreatorTarget({
              initialDeckId: selectedDeckId || decks[0]?.id || '',
            })}
          title="Criar cartões básicos, reversos ou Cloze manualmente (Frente/Verso/Imagem)"
          className="px-4 py-2.5 rounded-xl btn-duo-green font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 cursor-pointer">
          <${PlusCircle} className="w-4 h-4" />
          Novo cartão
        </button>

        <button
          type="button"
          onClick=${() =>
            setFolderModal({
              mode: 'create',
              parentPath: '',
              leafName: '',
              icon: '📁',
              color: '#6366f1',
            })}
          className="px-4 py-2.5 rounded-xl btn-duo-neutral font-bold text-xs sm:text-sm text-slate-800 inline-flex items-center gap-2 cursor-pointer">
          <${FolderPlus} className="w-4 h-4 text-indigo-600" />
          Nova pasta ou baralho
        </button>

        ${
          decks.length > 0 &&
          jsx`<button
            type="button"
            onClick=${() => handleExportHierarchyJson('')}
            title="Exportar toda a árvore de pastas, subpastas e baralhos em JSON"
            className="px-3.5 py-2.5 rounded-xl btn-duo-neutral font-bold text-xs sm:text-sm text-slate-800 inline-flex items-center gap-1.5 cursor-pointer">
            <${Download} className="w-4 h-4 text-indigo-600" />
            Exportar JSON
          </button>`
        }

        <button
          type="button"
          onClick=${() => setJsonImportModalPrefix('')}
          title="Importar JSON de baralhos mantendo todas as pastas e subpastas"
          className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs sm:text-sm inline-flex items-center gap-2 cursor-pointer">
          <${FileCode2} className="w-4 h-4" />
          Importar JSON
        </button>

        <label className="px-4 py-2.5 rounded-xl btn-duo-primary font-bold text-xs sm:text-sm inline-flex items-center gap-2 cursor-pointer">
          <${Upload} className="w-4 h-4" />
          ${importing ? 'Importando...' : 'Importar .apkg'}
          <input
            type="file"
            accept=".apkg"
            onChange=${handleApkgUpload}
            disabled=${importing}
            className="hidden" />
        </label>
      </div>
    </header>

    <section className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 space-y-3">
      <div className="space-y-2.5">
        <div className="ag-input-shell">
          <${Search} className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            value=${searchQuery}
            onChange=${(e) => setSearchQuery(e.target.value)}
            placeholder='Texto, #tag ou sintaxe Anki (prop:ivl>=21, rated:7:1, flag:1, -is:suspended)...'
            className="text-xs sm:text-sm text-slate-900" />
          ${
            searchQuery &&
            jsx`<button
              type="button"
              onClick=${() => setSearchQuery('')}
              aria-label="Limpar busca"
              className="text-slate-400 hover:text-slate-600 cursor-pointer shrink-0">
              <${X} className="w-4 h-4" />
            </button>`
          }
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          ${SEARCH_FILTERS.map(
            (f) => jsx`<button
              key=${f.id}
              type="button"
              onClick=${() => setStatusFilter(f.id)}
              className=${`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                statusFilter === f.id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}>
              ${f.label}
            </button>`,
          )}
          ${
            onOpenGlobalSearch &&
            jsx`<button
              type="button"
              onClick=${onOpenGlobalSearch}
              className="ml-auto px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-bold text-indigo-700 inline-flex items-center gap-1.5 cursor-pointer">
              <${ListChecks} className="w-3.5 h-3.5" />
              Em lote
            </button>`
          }
        </div>
      </div>

      ${
        isGlobalSearchActive &&
        jsx`<div className="pt-2 border-t border-slate-100 space-y-2.5">
          <div className="flex items-center justify-between text-xs font-semibold text-indigo-700">
            <span>
              ${
                searching
                  ? 'Buscando...'
                  : `${searchResults?.totalFound ?? 0} ${
                      (searchResults?.totalFound ?? 0) === 1
                        ? 'cartão encontrado'
                        : 'cartões encontrados'
                    }`
              }
            </span>
            <button
              type="button"
              onClick=${() => {
                setSearchQuery('');
                setStatusFilter('all');
              }}
              className="text-slate-500 hover:text-slate-800 cursor-pointer">
              Limpar busca
            </button>
          </div>
          <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
            ${(searchResults?.cards || []).map((c) => renderCardRow(c, true, searchResults?.cards || []))}
          </div>
        </div>`
      }
    </section>

    ${
      notice &&
      jsx`<div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-sm font-semibold text-emerald-900 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <${CheckCircle2} className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>${notice}</span>
        </div>
        <button
          type="button"
          onClick=${() => setNotice('')}
          className="text-emerald-700 hover:text-emerald-950 text-xs font-semibold cursor-pointer">
          Fechar
        </button>
      </div>`
    }

    ${
      tree.length === 0
        ? jsx`<div className="rounded-2xl bg-white border border-slate-200 p-8 text-center text-sm text-slate-600">
            Você ainda não possui baralhos. Clique em <strong>Importar JSON</strong>, <strong>Importar .apkg</strong> ou use a aba <strong>Criar Cartões</strong>.
          </div>`
        : jsx`<div className="space-y-2">
            ${
              allFolderPaths.length > 1 &&
              jsx`<div className="flex items-center justify-between gap-2 px-1 text-xs text-slate-500">
                <span>${decks.length} ${decks.length === 1 ? 'baralho' : 'baralhos'} na coleção</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick=${() => {
                      const next = { __defaultCollapsed: false };
                      allFolderPaths.forEach((p) => {
                        next[p] = false;
                      });
                      setCollapsedPaths(next);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold cursor-pointer">
                    Expandir tudo
                  </button>
                  <button
                    type="button"
                    onClick=${() => {
                      const next = { __defaultCollapsed: true };
                      allFolderPaths.forEach((p) => {
                        next[p] = true;
                      });
                      setCollapsedPaths(next);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold cursor-pointer">
                    Recolher tudo
                  </button>
                </div>
              </div>`
            }
            ${
              draggingNode &&
              draggingNode.currentParent &&
              jsx`<div
                onDragOver=${(e) => {
                  e.preventDefault();
                  if (dragOverPath !== '__ROOT__') setDragOverPath('__ROOT__');
                }}
                onDragLeave=${() => {
                  if (dragOverPath === '__ROOT__') setDragOverPath(null);
                }}
                onDrop=${async (e) => {
                  e.preventDefault();
                  const item = draggingNode;
                  setDragOverPath(null);
                  setDraggingNode(null);
                  if (!item) return;
                  const moved = await executeQuickMoveToFolder({
                    ...item,
                    targetParentPath: '',
                  });
                  if (moved.ok) {
                    setNotice(`Movido para o nível principal: "${formatFolderBreadcrumb(moved.destination)}"!`);
                    await reloadCurrentLists();
                  }
                }}
                className=${`rounded-xl p-3 border-2 border-dashed text-center text-xs font-bold transition ${
                  dragOverPath === '__ROOT__'
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-800'
                    : 'border-slate-300 bg-slate-50 text-slate-600'
                }`}>
                Solte aqui para mover para fora de pastas (nível principal)
              </div>`
            }
            ${tree.map((node) => renderTreeNode(node))}
          </div>`
    }

    ${
      folderModal &&
      jsx`<${DeckFolderMoveModal}
        modalState=${folderModal}
        decks=${decks}
        folderMeta=${folderMeta}
        onClose=${() => setFolderModal(null)}
        onCompleted=${async (res) => {
          if (folderModal?.mode === 'move_folder' && folderModal?.oldPrefix && res?.destination) {
            migratePersistedFolderRename(folderModal.oldPrefix, res.destination);
            setCollapsedPaths((prev) =>
              remapFolderStateKeys(prev, folderModal.oldPrefix, res.destination),
            );
          }
          if (res?.message) setNotice(res.message);
          await reloadCurrentLists();
        }} />`
    }

    ${
      examTarget &&
      jsx`<${ExamDateModal}
        target=${examTarget}
        existingPlan=${examTarget.planKey ? examPlanMap[examTarget.planKey] : null}
        decks=${decks}
        cards=${examTarget.deckId && examTarget.deckId === selectedDeckId ? deckCards : []}
        onClose=${() => setExamTarget(null)}
        onSaved=${reloadCurrentLists} />`
    }

    ${
      manualCreatorTarget &&
      jsx`<${ManualCardCreatorModal}
        decks=${decks}
        initialDeckId=${manualCreatorTarget.initialDeckId}
        onClose=${() => setManualCreatorTarget(null)}
        onCreated=${async (res) => {
          if (res?.deckId && (!selectedDeckId || selectedDeckId === res.deckId)) {
            setSelectedDeckId(res.deckId);
          }
          await reloadCurrentLists();
        }} />`
    }

    ${
      jsonImportModalPrefix !== null &&
      jsx`<${JsonDeckImportModal}
        initialRootPrefix=${jsonImportModalPrefix}
        onClose=${() => setJsonImportModalPrefix(null)}
        onImported=${async (result) => {
          setJsonImportModalPrefix(null);
          setNotice(
            `Importação concluída: ${result.createdDecksCount + result.reusedDecksCount} baralho(s)/pasta(s) e ${result.importedCardsCount} cartões organizados com sucesso!`,
          );
          await reloadCurrentLists();
        }} />`
    }

    ${
      previewState &&
      jsx`<${CardPreviewModal}
        card=${previewState.card}
        cards=${previewState.cards}
        deckTitle=${previewState.deckTitle}
        decksById=${decksById}
        onClose=${() => setPreviewState(null)}
        onEditCard=${(cardToEdit) => {
          setPreviewState(null);
          setEditingCard(cardToEdit);
        }} />`
    }

    ${
      iconPickerTarget &&
      jsx`<${DeckIconPickerModal}
        target=${iconPickerTarget}
        onClose=${() => setIconPickerTarget(null)}
        onSaved=${async (res) => {
          if (res?.renamed && res?.folderPath && iconPickerTarget?.folderPath) {
            migratePersistedFolderRename(iconPickerTarget.folderPath, res.folderPath);
            setCollapsedPaths((prev) =>
              remapFolderStateKeys(prev, iconPickerTarget.folderPath, res.folderPath),
            );
            setOpenOptionsPath((prev) =>
              prev === iconPickerTarget.folderPath ? res.folderPath : prev,
            );
          }
          setNotice(
            res?.renamed ? 'Nome e personalização atualizados!' : 'Personalização atualizada!',
          );
          await reloadCurrentLists();
        }} />`
    }

    ${
      editingCard &&
      jsx`<${CardEditorModal}
        card=${editingCard}
        decks=${decks}
        onClose=${() => setEditingCard(null)}
        onSaved=${reloadCurrentLists} />`
    }
  </div>`;
}

registerOnAG({ DecksAndApkgView });
export { DecksAndApkgView };
