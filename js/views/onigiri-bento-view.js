/**
 * ============================================================================
 * FAROLINGO — Interface Literal Modo Onigiri Bento
 * Arquivo: js/views/onigiri-bento-view.js
 * ============================================================================
 *
 * Transforma literalmente o Farolingo na interface Bento do tema Onigiri,
 * mantendo 100% das funções originais acessíveis e organizadas:
 *   - Barra lateral flutuante com perfil, + Adicionar, atalhos e árvore de pastas/baralhos
 *   - 4 cartões superiores (Retenção com estrelas, Tempo, Estudados e Ritmo s/cartão)
 *   - Matriz anual/mensal/semanal de Atividade em pontos circulares
 *   - 4 Widgets Bento vivos: Relógio Analógico, Meta/Energia, Clima Local e Post-it Editável
 *   - Suporte direto a Estudar Hoje, Revisão Livre (sem afetar estatísticas) e subtelas completas
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { DeckFolderMoveModal } from '../components/deck-folder-move-modal.js';
import {
  DeckIconPickerModal,
  renderInlineDeckIcon,
} from '../components/deck-icon-picker-modal.js';
import { ProgressOverviewCard } from '../components/progress-overview.js';
import { ThemeToggle } from '../components/theme-toggle.js';
import { UserMenu } from '../components/user-menu.js';
import { WorkloadBalancerPanel } from '../components/workload-panel.js';
import { getLocalDateKey } from '../core/fsrs.js';
import { themeService } from '../services/theme.js';
import {
  buildDeckHierarchyTree,
  formatFolderBreadcrumb,
  getDeckLeafName,
  getDeckParentFolder,
  usePersistedUiState,
} from '../utils/deck-tree.js';
import { ArenaView } from './arena-view.js';
import { AutoGeneratorView } from './auto-generator-view.js';
import { DecksAndApkgView } from './decks-view.js';
import { HtmlStudioView } from './html-studio-view.js';
import { MaterialsView } from './materials-view.js';
import { StatsView } from './stats-view.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';

const { useEffect, useMemo, useState } = React;
const {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  FileCode2,
  Folder,
  FolderInput,
  FolderOpen,
  Gamepad2,
  Layers,
  Library,
  Pencil,
  Play,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  SlidersHorizontal,
  Star,
  Stethoscope,
  Trash2,
  X,
} = Icons;

const MONTH_LABELS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const DAY_ROW_LABELS = ['S', 'T', 'Q', 'Q', 'S', 'S', 'D'];
const WEATHER_CACHE_KEY = 'farolingo_onigiri_weather_v1';

/** Ícone vetorial fofo de Onigiri (bolinho de arroz japonês). */
function OnigiriMascotSvg({ size = 28, muted = false }) {
  if (muted) {
    return jsx`<svg width=${size} height=${size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <path
        d="M15.1 6.2c1.3-2.1 4.5-2.1 5.8 0l10.6 17.3c1.4 2.3-.2 5.3-2.9 5.3H7.4c-2.7 0-4.3-3-2.9-5.3L15.1 6.2z"
        fill="currentColor"
        opacity="0.65" />
      <rect x="13" y="20" width="10" height="8.8" rx="2" fill="#18181b" opacity="0.65" />
    </svg>`;
  }
  return jsx`<svg width=${size} height=${size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
    <path
      d="M15.1 5.6c1.3-2.1 4.5-2.1 5.8 0l11 18c1.4 2.3-.2 5.2-2.9 5.2H7c-2.7 0-4.3-2.9-2.9-5.2l11-18z"
      fill="#ffffff" />
    <rect x="13" y="20.2" width="10" height="8.6" rx="1.8" fill="#27272a" />
    <circle cx="14.3" cy="15.8" r="1.3" fill="#27272a" />
    <circle cx="21.7" cy="15.8" r="1.3" fill="#27272a" />
    <circle cx="12.2" cy="17.6" r="1.3" fill="#f472b6" opacity="0.7" />
    <circle cx="23.8" cy="17.6" r="1.3" fill="#f472b6" opacity="0.7" />
  </svg>`;
}

/** Relógio analógico ao vivo estilo Onigiri Bento. */
function LiveAnalogClockWidget() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') setNow(new Date());
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const sec = now.getSeconds();
  const min = now.getMinutes() + sec / 60;
  const hr = (now.getHours() % 12) + min / 60;

  const secDeg = sec * 6;
  const minDeg = min * 6;
  const hrDeg = hr * 30;

  return jsx`<div className="oni-widget-square oni-widget-clock">
    <svg width="136" height="136" viewBox="0 0 120 120" aria-label="Relógio analógico">
      <circle cx="60" cy="60" r="53" stroke="rgba(255,255,255,0.9)" strokeWidth="2.2" fill="none" />
      ${Array.from({ length: 12 }, (_, idx) => {
        const angle = (idx * 30 * Math.PI) / 180;
        const x1 = 60 + Math.sin(angle) * 44;
        const y1 = 60 - Math.cos(angle) * 44;
        const x2 = 60 + Math.sin(angle) * 50;
        const y2 = 60 - Math.cos(angle) * 50;
        return jsx`<line
          key=${idx}
          x1=${x1}
          y1=${y1}
          x2=${x2}
          y2=${y2}
          stroke="rgba(255,255,255,0.85)"
          strokeWidth=${idx % 3 === 0 ? '2.2' : '1.3'}
          strokeLinecap="round" />`;
      })}
      <line
        x1="60"
        y1="60"
        x2="60"
        y2="31"
        stroke="#ffffff"
        strokeWidth="3.2"
        strokeLinecap="round"
        transform=${`rotate(${hrDeg} 60 60)`} />
      <line
        x1="60"
        y1="60"
        x2="60"
        y2="20"
        stroke="#ffffff"
        strokeWidth="2.2"
        strokeLinecap="round"
        transform=${`rotate(${minDeg} 60 60)`} />
      <line
        x1="60"
        y1="65"
        x2="60"
        y2="16"
        stroke="rgba(255,255,255,0.75)"
        strokeWidth="1.2"
        strokeLinecap="round"
        transform=${`rotate(${secDeg} 60 60)`} />
      <circle cx="60" cy="60" r="3.2" fill="#ffffff" />
    </svg>
  </div>`;
}

/** Traduz código WMO da Open-Meteo em descrição amigável em português. */
function describeWeatherCode(code) {
  const n = Number(code ?? 0);
  if (n === 0) return 'Céu limpo';
  if (n <= 3) return 'Parcialmente nublado';
  if (n === 45 || n === 48) return 'Neblina suave';
  if (n >= 51 && n <= 67) return 'Chuva leve';
  if (n >= 71 && n <= 77) return 'Frio intenso';
  if (n >= 80 && n <= 82) return 'Pancadas leves';
  if (n >= 95) return 'Tempestade';
  return 'Tempo ameno';
}

/** Widget de Clima Local com cache offline automático e troca de cidade em 1 clique. */
function LocalWeatherWidget({ city = 'São Paulo', onSaveCity }) {
  const [editingCity, setEditingCity] = useState(false);
  const [cityDraft, setCityDraft] = useState(city);
  const [weather, setWeather] = useState(() => {
    try {
      const cached = JSON.parse(localStorage.getItem(WEATHER_CACHE_KEY) || 'null');
      if (cached && typeof cached.temp === 'number') return cached;
    } catch {}
    return { temp: 21, high: 24, low: 17, label: 'Tempo ameno', city };
  });

  useEffect(() => {
    setCityDraft(city);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return undefined;
    let cancelled = false;

    (async () => {
      try {
        const geoRes = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=pt&format=json`,
        );
        if (!geoRes.ok) return;
        const geo = await geoRes.json();
        const loc = geo?.results?.[0];
        if (!loc) return;

        const wxRes = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`,
        );
        if (!wxRes.ok) return;
        const wx = await wxRes.json();
        const nextWx = {
          temp: Math.round(Number(wx?.current?.temperature_2m ?? 21)),
          high: Math.round(Number(wx?.daily?.temperature_2m_max?.[0] ?? 24)),
          low: Math.round(Number(wx?.daily?.temperature_2m_min?.[0] ?? 17)),
          label: describeWeatherCode(wx?.current?.weather_code),
          city: loc.name || city,
        };
        if (!cancelled) {
          setWeather(nextWx);
          try {
            localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(nextWx));
          } catch {}
        }
      } catch {}
    })();

    return () => {
      cancelled = true;
    };
  }, [city]);

  if (editingCity) {
    return jsx`<form
      onSubmit=${(e) => {
        e.preventDefault();
        if (cityDraft.trim()) onSaveCity(cityDraft.trim());
        setEditingCity(false);
      }}
      className="oni-widget-square oni-widget-weather">
      <div className="text-xs font-bold">Cidade do clima</div>
      <input
        type="text"
        autoFocus
        value=${cityDraft}
        onChange=${(e) => setCityDraft(e.target.value)}
        placeholder="Ex.: Guarulhos, São Paulo..."
        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900/70 border border-slate-600 text-xs text-white" />
      <div className="flex items-center gap-1.5">
        <button
          type="submit"
          className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold cursor-pointer">
          Salvar
        </button>
        <button
          type="button"
          onClick=${() => setEditingCity(false)}
          className="px-2 py-1 rounded-lg bg-white/15 text-white text-[11px] cursor-pointer">
          Cancelar
        </button>
      </div>
    </form>`;
  }

  return jsx`<div
    onClick=${() => setEditingCity(true)}
    title=${`${weather.city || city} (clique para alterar a cidade)`}
    className="oni-widget-square oni-widget-weather">
    <div className="text-[11px] font-medium opacity-75 truncate text-center">
      ${weather.city || city}
    </div>
    <div className="text-center">
      <div className="text-3xl font-bold tracking-tight">${weather.temp}°</div>
      <div className="text-[11px] opacity-75 mt-0.5">
        Máx: +${weather.high}°  Mín: +${weather.low}°
      </div>
    </div>
    <div className="px-2.5 py-1.5 rounded-lg bg-sky-900/60 text-sky-100 text-[11px] font-semibold flex items-center justify-center gap-1.5">
      <${Cloud} className="w-3.5 h-3.5 text-sky-300 shrink-0" />
      <span className="truncate">${weather.label}</span>
    </div>
  </div>`;
}

/** Constrói as colunas de semanas (Seg -> Dom) para o mapa anual/mensal/semanal do Onigiri. */
function buildOnigiriActivityMatrix(yearlyActivity = {}, targetYear, rangeMode = 'year') {
  const now = new Date();
  let startDate;
  let endDate;

  if (rangeMode === 'week') {
    endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    startDate = new Date(endDate);
    startDate.setDate(endDate.getDate() - 27); // últimas 4 semanas
  } else if (rangeMode === 'month') {
    const m = targetYear === now.getFullYear() ? now.getMonth() : 0;
    startDate = new Date(targetYear, m, 1);
    endDate = new Date(targetYear, m + 1, 0);
  } else {
    startDate = new Date(targetYear, 0, 1);
    endDate = new Date(targetYear, 11, 31);
  }

  // Ajusta o início para Segunda-feira (índice 0 = Seg ... 6 = Dom)
  const startDowMon = (startDate.getDay() + 6) % 7;
  const alignedStart = new Date(startDate);
  alignedStart.setDate(startDate.getDate() - startDowMon);

  const endDowMon = (endDate.getDay() + 6) % 7;
  const alignedEnd = new Date(endDate);
  alignedEnd.setDate(endDate.getDate() + (6 - endDowMon));

  const cells = [];
  const cursor = new Date(alignedStart);
  while (cursor <= alignedEnd) {
    const key = getLocalDateKey(cursor.getTime());
    const inYear = cursor >= startDate && cursor <= endDate;
    const count = inYear ? Number(yearlyActivity[key] || 0) : 0;
    cells.push({
      key,
      inRange: inYear,
      count,
      label: `${cursor.toLocaleDateString('pt-BR')}: ${count} ${count === 1 ? 'revisão' : 'revisões'}`,
    });
    cursor.setDate(cursor.getDate() + 1);
  }
  return cells;
}

export function OnigiriBentoView({
  data = {},
  pendingDecks = [],
  dailyPct = 0,
  design = {},
  onStartGuidedSession,
  onOpenSearch,
  onOpenBackup,
  onOpenSettings,
  onOpenTrash,
  onRefresh,
}) {
  const {
    profile,
    mentor,
    workload,
    vacation,
    examPlans = [],
    weakNotebook,
    evolution,
    trashSummary,
    decks = [],
    templates = [],
    stats = {},
  } = data;

  const [subView, setSubView] = useState('home'); // 'home' | 'stats' | 'decks' | 'autogen' | 'arena' | 'htmlstudio' | 'materials'
  const [moreExpanded, setMoreExpanded] = useState(false);

  // Botão físico "Voltar" no Android retorna subtelas Onigiri para o Home Bento
  useEffect(() => {
    if (subView === 'home') return undefined;
    function onHardwareBack(e) {
      if (e.defaultPrevented) return;
      e.preventDefault();
      setSubView('home');
    }
    window.addEventListener('farolingo:hardware-back', onHardwareBack, true);
    return () => window.removeEventListener('farolingo:hardware-back', onHardwareBack, true);
  }, [subView]);

  async function handleUnburyAllTodayOnigiri() {
    await fetch('/api/cards/unbury', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    scheduleBackgroundCloudPush('unbury-all');
    await onRefresh?.();
  }
  const [homeTreeOpen, setHomeTreeOpen] = usePersistedUiState('onigiri_home_tree_open', true);
  const [collectionTreeOpen, setCollectionTreeOpen] = usePersistedUiState(
    'onigiri_collection_tree_open',
    true,
  );
  const [collapsedNodes, setCollapsedNodes] = usePersistedUiState(
    'onigiri_collapsed_nodes',
    {},
  );
  const [selectedNode, setSelectedNode] = useState(null);
  const [showWorkloadPanel, setShowWorkloadPanel] = useState(false);
  const [iconPickerTarget, setIconPickerTarget] = useState(null);
  const [moveModalState, setMoveModalState] = useState(null);
  const [expandedTodayOnigiri, setExpandedTodayOnigiri] = usePersistedUiState(
    'onigiri_expanded_today',
    {},
  );

  // Controles do mapa de Atividade
  const currentYear = new Date().getFullYear();
  const [selectedYear, setSelectedYear] = useState(currentYear);
  const [activityRange, setActivityRange] = useState('year'); // 'year' | 'month' | 'week'

  // Edição rápida do post-it de citação
  const [editingQuote, setEditingQuote] = useState(false);
  const [quoteDraft, setQuoteDraft] = useState(design.onigiriQuoteText || '');
  const [authorDraft, setAuthorDraft] = useState(design.onigiriQuoteAuthor || '');

  const tree = useMemo(
    () => buildDeckHierarchyTree(decks, data?.folderMeta || {}),
    [decks, data?.folderMeta],
  );
  const pendingTree = useMemo(
    () => buildDeckHierarchyTree(pendingDecks || [], data?.folderMeta || {}),
    [pendingDecks, data?.folderMeta],
  );

  function renderOnigiriPendingNode(node) {
    const hasChildren = node.children.length > 0;
    if (!hasChildren && node.deck) {
      const d = node.deck;
      return jsx`<div
        key=${`oni-d-${d.id}`}
        className="rounded-lg bg-slate-500/10 px-3 py-2 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-xs sm:text-sm truncate flex items-center gap-1.5">
            ${renderInlineDeckIcon(d.icon)}
            <span className="truncate">${getDeckLeafName(d.title)}</span>
          </div>
          <div className="text-[11px] opacity-65">
            ${d.dueCount > 0 ? `${d.dueCount} revisões` : ''}
            ${d.dueCount > 0 && d.newCount > 0 ? ' · ' : ''}
            ${d.newCount > 0 ? `${d.newCount} novos` : ''}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            title="Mover baralho de pasta por cliques"
            onClick=${() => setMoveModalState({ mode: 'edit_deck', deck: d })}
            className="p-1.5 rounded-lg bg-slate-500/15 hover:bg-slate-500/25 cursor-pointer">
            <${FolderInput} className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick=${() => onStartGuidedSession({ deckId: d.id, mode: 'guided' })}
            className="px-3 py-1.5 rounded-lg btn-duo-primary text-white text-xs font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer">
            <${Play} className="w-3 h-3 fill-current" />
            Estudar
          </button>
        </div>
      </div>`;
    }

    const isExpanded = Boolean(expandedTodayOnigiri[node.fullPath]);
    return jsx`<div key=${`oni-f-${node.fullPath}`} className="space-y-1.5">
      <div
        onClick=${() =>
          setExpandedTodayOnigiri((prev) => ({
            ...prev,
            [node.fullPath]: !prev[node.fullPath],
          }))}
        className="rounded-lg bg-slate-500/10 hover:bg-slate-500/15 px-3 py-2 flex items-center justify-between gap-2 cursor-pointer">
        <div className="min-w-0 flex items-center gap-2">
          ${
            isExpanded
              ? jsx`<${ChevronDown} className="w-4 h-4 opacity-70 shrink-0" />`
              : jsx`<${ChevronRight} className="w-4 h-4 opacity-70 shrink-0" />`
          }
          ${
            node.customIcon
              ? renderInlineDeckIcon(node.customIcon, '📁')
              : isExpanded
                ? jsx`<${FolderOpen} className="w-4 h-4 opacity-80 shrink-0" />`
                : jsx`<${Folder} className="w-4 h-4 opacity-80 shrink-0" />`
          }
          <div className="min-w-0">
            <div className="font-bold text-xs sm:text-sm truncate">${node.name}</div>
            <div className="text-[11px] opacity-65">
              ${node.decksCount} ${node.decksCount === 1 ? 'baralho' : 'baralhos'}
              ${node.dueCount > 0 ? ` · ${node.dueCount} revisões` : ''}
              ${node.newCount > 0 ? ` · ${node.newCount} novos` : ''}
            </div>
          </div>
        </div>
        <div onClick=${(e) => e.stopPropagation()} className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            title="Mover pasta por cliques"
            onClick=${() =>
              setMoveModalState({
                mode: 'move_folder',
                oldPrefix: node.fullPath,
                parentPath: getDeckParentFolder(node.fullPath),
                leafName: node.name,
                icon: node.customIcon || '📁',
                icon_fit: node.customIconFit || 'cover',
                color: node.customColor || '#4f46e5',
              })}
            className="p-1.5 rounded-lg bg-slate-500/15 hover:bg-slate-500/25 cursor-pointer">
            <${FolderInput} className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick=${() => onStartGuidedSession({ deckIds: node.allDeckIds, mode: 'guided' })}
            className="px-3 py-1.5 rounded-lg btn-duo-primary text-white text-xs font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer">
            <${Play} className="w-3 h-3 fill-current" />
            Estudar
          </button>
        </div>
      </div>
      ${
        isExpanded &&
        jsx`<div className="pl-4 border-l border-slate-500/25 space-y-1.5">
          ${node.deck ? renderOnigiriPendingNode({ ...node, children: [] }) : null}
          ${node.children.map((ch) => renderOnigiriPendingNode(ch))}
        </div>`
      }
    </div>`;
  }
  const todayMetrics = stats.todayMetrics || {
    retentionPct: 0,
    hasReviewHistory: false,
    timeMinutesToday: 0,
    studiedCardsToday: 0,
    paceSecPerCard: 0,
  };
  const stateCounts = stats.stateCounts || { dueToday: 0, fresh: 0, learning: 0, review: 0 };
  const trashCount = Number(trashSummary?.totalItems || 0);

  const activityCells = useMemo(
    () => buildOnigiriActivityMatrix(stats.yearlyActivity || {}, selectedYear, activityRange),
    [stats.yearlyActivity, selectedYear, activityRange],
  );

  const displayRetention = todayMetrics.hasReviewHistory ? todayMetrics.retentionPct : 100;
  const filledStars = Math.max(0, Math.min(5, Math.round((displayRetention / 100) * 5)));
  const filledGoalBlocks = Math.max(0, Math.min(5, Math.round((dailyPct / 100) * 5)));
  const remainingMinutes = Math.max(
    0,
    Math.round(
      Math.max(1, Number(profile.daily_minutes || 10)) - Number(todayMetrics.timeMinutesToday || 0),
    ),
  );

  function toggleFolderNode(fullPath) {
    setCollapsedNodes((prev) => ({ ...prev, [fullPath]: !prev[fullPath] }));
  }

  function renderSidebarTreeNode(node) {
    const hasChildren = node.children && node.children.length > 0;
    const isCollapsed = collapsedNodes[node.fullPath] !== false; // fechado por padrão como na foto do Onigiri
    const isSelected = selectedNode?.fullPath === node.fullPath;
    const padLeftPx = 12 + node.depth * 14;

    return jsx`<div key=${node.fullPath}>
      <div
        style=${{ paddingLeft: `${padLeftPx}px` }}
        onClick=${() => {
          setSelectedNode(node);
          setSubView('home');
          if (hasChildren) toggleFolderNode(node.fullPath);
        }}
        className=${`oni-tree-row ${isSelected ? 'oni-tree-row-active' : ''}`}>
        ${
          hasChildren
            ? isCollapsed
              ? jsx`<${ChevronRight} className="w-3.5 h-3.5 opacity-60 shrink-0" />`
              : jsx`<${ChevronDown} className="w-3.5 h-3.5 opacity-60 shrink-0" />`
            : jsx`<span className="w-3.5 shrink-0" />`
        }
        <button
          type="button"
          title="Clique para renomear, trocar emoji ou enviar imagem própria"
          onClick=${(e) => {
            e.stopPropagation();
            setIconPickerTarget({
              scope: hasChildren ? 'folder' : 'deck',
              deckId: node.deck?.id || null,
              folderPath: node.fullPath,
              title: node.fullPath,
              icon: node.customIcon,
              color: node.customColor,
              iconFit: node.customIconFit,
            });
          }}
          className="inline-flex items-center justify-center shrink-0 cursor-pointer">
          ${
            node.customIcon
              ? renderInlineDeckIcon(node.customIcon, hasChildren ? '📁' : '📚')
              : hasChildren && !isCollapsed
                ? jsx`<${FolderOpen} className="w-3.5 h-3.5 opacity-75 shrink-0" />`
                : jsx`<${Folder} className="w-3.5 h-3.5 opacity-75 shrink-0" />`
          }
        </button>
        <span className="truncate flex-1">${node.name}</span>
        ${
          node.dueCount + node.newCount > 0 &&
          jsx`<span className="oni-count-badge">${node.dueCount + node.newCount}</span>`
        }
      </div>
      ${
        hasChildren &&
        !isCollapsed &&
        jsx`<div className="space-y-0.5">
          ${node.children.map((ch) => renderSidebarTreeNode(ch))}
        </div>`
      }
    </div>`;
  }

  const shellStyle = design.wallpaperDataUri
    ? {
        backgroundImage: `linear-gradient(rgba(24,24,27,0.78), rgba(24,24,27,0.82)), url(${design.wallpaperDataUri})`,
      }
    : undefined;

  const greetingUpper = (
    design.onigiriGreeting ||
    `BEM-VINDO, ${String(profile.name || 'ONIGIRI').toUpperCase()} !`
  ).toUpperCase();

  return jsx`<div className="oni-shell" style=${shellStyle}>
    <aside className="oni-sidebar">
      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <span className="text-[10px] font-bold tracking-wider opacity-60 truncate">
            ${greetingUpper}
          </span>
          <div className="flex items-center gap-1">
            <${ThemeToggle} />
            <${UserMenu} />
          </div>
        </div>

        <div
          onClick=${onOpenSettings}
          title="Clique para ajustar perfil, temas e mods"
          className="oni-profile-pill">
          <div className="w-7 h-7 rounded-full bg-white/15 flex items-center justify-center shrink-0">
            <${OnigiriMascotSvg} size=${22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="font-bold text-sm truncate">
              ${profile.name && profile.name !== 'Estudante' ? profile.name : 'Onigiri'}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick=${() => setSubView('autogen')}
          className="oni-add-btn">
          <${PlusCircle} className="w-3.5 h-3.5" />
          <span>+ Adicionar</span>
        </button>
      </div>

      <nav className="space-y-0.5">
        <button type="button" onClick=${onOpenSearch} className="oni-nav-item">
          <span className="flex items-center gap-2.5">
            <${Search} className="w-3.5 h-3.5 opacity-75" />
            <span>Explorar</span>
          </span>
        </button>

        <button
          type="button"
          onClick=${() => setSubView(subView === 'materials' ? 'home' : 'materials')}
          className=${`oni-nav-item ${subView === 'materials' ? 'oni-nav-item-active' : ''}`}>
          <span className="flex items-center gap-2.5">
            <${FolderOpen} className="w-3.5 h-3.5 opacity-75" />
            <span>Meus Materiais</span>
          </span>
          ${
            Number(data?.materialsSummary?.totalCount || 0) > 0 &&
            jsx`<span className="oni-count-badge">${data.materialsSummary.totalCount}</span>`
          }
        </button>

        <button
          type="button"
          onClick=${() => setSubView(subView === 'stats' ? 'home' : 'stats')}
          className=${`oni-nav-item ${subView === 'stats' ? 'oni-nav-item-active' : ''}`}>
          <span className="flex items-center gap-2.5">
            <${Layers} className="w-3.5 h-3.5 opacity-75" />
            <span>Estatísticas</span>
          </span>
        </button>

        <button type="button" onClick=${onOpenBackup} className="oni-nav-item">
          <span className="flex items-center gap-2.5">
            <${RefreshCw} className="w-3.5 h-3.5 opacity-75" />
            <span>Sincronizar</span>
          </span>
        </button>

        <button type="button" onClick=${onOpenSettings} className="oni-nav-item">
          <span className="flex items-center gap-2.5">
            <${Settings2} className="w-3.5 h-3.5 opacity-75" />
            <span>Preferências</span>
          </span>
        </button>

        <button
          type="button"
          onClick=${() => setMoreExpanded((v) => !v)}
          className="oni-nav-item">
          <span className="flex items-center gap-2.5">
            <span className="w-3.5 text-center font-bold opacity-75">⋯</span>
            <span>Mais</span>
          </span>
          ${
            moreExpanded
              ? jsx`<${ChevronDown} className="w-3.5 h-3.5 opacity-60" />`
              : jsx`<${ChevronRight} className="w-3.5 h-3.5 opacity-60" />`
          }
        </button>

        ${
          moreExpanded &&
          jsx`<div className="pl-3 pt-1 space-y-0.5 border-l border-slate-500/20 ml-2">
            <button
              type="button"
              onClick=${() => setSubView('decks')}
              className=${`oni-nav-item ${subView === 'decks' ? 'oni-nav-item-active' : ''}`}>
              <span className="flex items-center gap-2">
                <${Library} className="w-3.5 h-3.5 opacity-75" />
                <span>Gerenciar baralhos</span>
              </span>
            </button>
            <button
              type="button"
              onClick=${() => setSubView('arena')}
              className=${`oni-nav-item ${subView === 'arena' ? 'oni-nav-item-active' : ''}`}>
              <span className="flex items-center gap-2">
                <${Gamepad2} className="w-3.5 h-3.5 opacity-75" />
                <span>Praticar</span>
              </span>
            </button>
            <button
              type="button"
              onClick=${() => setSubView('htmlstudio')}
              className=${`oni-nav-item ${subView === 'htmlstudio' ? 'oni-nav-item-active' : ''}`}>
              <span className="flex items-center gap-2">
                <${FileCode2} className="w-3.5 h-3.5 opacity-75" />
                <span>Estúdio Visual</span>
              </span>
            </button>
            <button type="button" onClick=${onOpenTrash} className="oni-nav-item">
              <span className="flex items-center gap-2">
                <${Trash2} className="w-3.5 h-3.5 opacity-75" />
                <span>Lixeira</span>
              </span>
              ${trashCount > 0 && jsx`<span className="oni-count-badge">${trashCount}</span>`}
            </button>
            <button
              type="button"
              onClick=${() => themeService.updateDesignConfig({ layoutMode: 'classic', presetId: 'farolingo' })}
              className="oni-nav-item">
              <span className="flex items-center gap-2">
                <${RotateCcw} className="w-3.5 h-3.5 opacity-75" />
                <span>Visual Clássico</span>
              </span>
            </button>
          </div>`
        }
      </nav>

      <div className="pt-2 border-t border-slate-500/15 space-y-1.5 flex-1">
        <div className="px-1 text-[10px] font-bold tracking-wider opacity-55">BARALHOS</div>

        <div>
          <button
            type="button"
            onClick=${() => {
              setSubView('home');
              setSelectedNode(null);
              setHomeTreeOpen((v) => !v);
            }}
            className=${`oni-tree-row ${subView === 'home' && !selectedNode ? 'oni-tree-row-active' : ''}`}>
            ${
              homeTreeOpen
                ? jsx`<${ChevronDown} className="w-3.5 h-3.5 opacity-60 shrink-0" />`
                : jsx`<${ChevronRight} className="w-3.5 h-3.5 opacity-60 shrink-0" />`
            }
            <${Folder} className="w-3.5 h-3.5 opacity-80 shrink-0" />
            <span className="font-semibold">Home</span>
          </button>

          ${
            homeTreeOpen &&
            jsx`<div className="pl-5 space-y-0.5 mt-0.5">
              ${[
                { id: 'due_today', label: 'Para Hoje', count: stateCounts.dueToday },
                { id: 'fresh', label: 'Novos', count: stateCounts.fresh },
                { id: 'learning', label: 'Aprendendo', count: stateCounts.learning },
                { id: 'review', label: 'Revisão', count: stateCounts.review },
              ].map(
                (flt) => jsx`<button
                  key=${flt.id}
                  type="button"
                  onClick=${() => {
                    if (flt.id === 'due_today' && subView !== 'home') {
                      setSubView('home');
                      return;
                    }
                    if (flt.count > 0) {
                      onStartGuidedSession({ stateFilter: flt.id, mode: 'guided' });
                    } else {
                      setSubView('home');
                    }
                  }}
                  className=${`oni-tree-row ${
                    flt.id === 'due_today' && subView === 'home' && !selectedNode
                      ? 'oni-tree-row-active'
                      : ''
                  }`}>
                  <span className="oni-count-badge">${flt.count}</span>
                  <span className="truncate">${flt.label}</span>
                </button>`,
              )}
            </div>`
          }
        </div>

        ${
          tree.length > 0 &&
          jsx`<div className="pt-1">
            <button
              type="button"
              onClick=${() => setCollectionTreeOpen((v) => !v)}
              className="oni-tree-row">
              ${
                collectionTreeOpen
                  ? jsx`<${ChevronDown} className="w-3.5 h-3.5 opacity-60 shrink-0" />`
                  : jsx`<${ChevronRight} className="w-3.5 h-3.5 opacity-60 shrink-0" />`
              }
              <${FolderOpen} className="w-3.5 h-3.5 opacity-80 shrink-0" />
              <span className="font-semibold truncate">Meus Cartões</span>
            </button>
            ${
              collectionTreeOpen &&
              jsx`<div className="space-y-0.5 mt-0.5">
                ${tree.map((node) => renderSidebarTreeNode(node))}
              </div>`
            }
          </div>`
        }
      </div>
    </aside>

    <main className="oni-main">
      <button
        type="button"
        onClick=${() => {
          setSubView('home');
          setSelectedNode(null);
        }}
        title="Voltar para o Painel Home Onigiri"
        className="oni-watermark-btn">
        <${OnigiriMascotSvg} size=${34} muted />
      </button>

      ${
        subView === 'home' &&
        jsx`<div className="oni-canvas space-y-5 animate-pop">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl font-bold tracking-tight">Home</h1>

            <div className="flex flex-wrap items-center gap-2">
              ${
                mentor?.recommendedDeckId &&
                !vacation?.active &&
                jsx`<button
                  type="button"
                  onClick=${() =>
                    onStartGuidedSession({ deckId: mentor.recommendedDeckId, mode: 'guided' })}
                  className="px-4 py-2 rounded-xl btn-duo-primary text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                  <${Play} className="w-3.5 h-3.5 fill-current" />
                  ${mentor.ctaLabel}
                </button>`
              }
              ${
                (weakNotebook?.totalWeakCount || 0) > 0 &&
                jsx`<button
                  type="button"
                  onClick=${() =>
                    onStartGuidedSession({ weakOnly: true, mode: 'guided', limit: 15 })}
                  className="px-3 py-2 rounded-xl border border-rose-400/40 text-rose-400 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                  <${Stethoscope} className="w-3.5 h-3.5" />
                  Pontos fracos (${weakNotebook.totalWeakCount})
                </button>`
              }
            </div>
          </div>

          ${
            selectedNode &&
            jsx`<div className="oni-card flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-pop">
              <div className="space-y-0.5 min-w-0">
                <div className="text-[11px] font-semibold opacity-60">
                  ${formatFolderBreadcrumb(selectedNode.fullPath)}
                </div>
                <div className="text-base font-bold truncate">
                  ${getDeckLeafName(selectedNode.name)} · ${selectedNode.totalCards} cartões (${selectedNode.masteryPercent}% fixado)
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled=${selectedNode.totalCards === 0}
                  onClick=${() => {
                    if (selectedNode.children?.length > 0) {
                      onStartGuidedSession({ deckIds: selectedNode.allDeckIds, mode: 'guided' });
                    } else if (selectedNode.deck) {
                      onStartGuidedSession({ deckId: selectedNode.deck.id, mode: 'guided' });
                    }
                  }}
                  className="px-3.5 py-2 rounded-lg btn-duo-primary text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
                  <${Play} className="w-3.5 h-3.5 fill-current" />
                  Estudar
                </button>
                <button
                  type="button"
                  disabled=${selectedNode.totalCards === 0}
                  onClick=${() => {
                    const freeOpts = { freeReview: true, scope: 'outside_due', mode: 'flashcard' };
                    if (selectedNode.children?.length > 0) {
                      onStartGuidedSession({ deckIds: selectedNode.allDeckIds, ...freeOpts });
                    } else if (selectedNode.deck) {
                      onStartGuidedSession({ deckId: selectedNode.deck.id, ...freeOpts });
                    }
                  }}
                  title="Revisa cartões fora da data de revisão sem alterar nenhuma estatística ou data do FSRS"
                  className="px-3 py-2 rounded-lg border border-slate-500/30 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
                  <${RotateCcw} className="w-3.5 h-3.5" />
                  Revisão livre
                </button>
                <button
                  type="button"
                  onClick=${() => setSubView('decks')}
                  className="px-2.5 py-2 rounded-lg border border-slate-500/30 text-xs font-semibold cursor-pointer">
                  Cartões
                </button>
                <button
                  type="button"
                  onClick=${() => setSelectedNode(null)}
                  aria-label="Fechar seleção"
                  className="p-1.5 rounded-lg opacity-60 hover:opacity-100 cursor-pointer">
                  <${X} className="w-4 h-4" />
                </button>
              </div>
            </div>`
          }

          <div className="oni-kpi-grid">
            <div className="oni-card text-center space-y-1.5">
              <div className="text-[10px] font-bold tracking-wider uppercase opacity-60">
                RETENÇÃO
              </div>
              <div className="text-xl font-bold">${displayRetention}%</div>
              <div className="flex items-center justify-center gap-1 pt-0.5">
                ${[1, 2, 3, 4, 5].map(
                  (i) => jsx`<${Star}
                    key=${i}
                    style=${{ color: i <= filledStars ? 'var(--ag-accent, #d884b0)' : 'rgba(148,163,184,0.3)', fill: i <= filledStars ? 'var(--ag-accent, #d884b0)' : 'none' }}
                    className="w-3.5 h-3.5" />`,
                )}
              </div>
            </div>

            <div className="oni-card text-center space-y-1.5 flex flex-col justify-center">
              <div className="text-[10px] font-bold tracking-wider uppercase opacity-60">
                TEMPO
              </div>
              <div className="text-xl font-bold">
                ${Number(todayMetrics.timeMinutesToday || 0).toFixed(1)} min
              </div>
            </div>

            <div className="oni-card text-center space-y-1.5 flex flex-col justify-center">
              <div className="text-[10px] font-bold tracking-wider uppercase opacity-60">
                ESTUDADOS
              </div>
              <div className="text-xl font-bold">
                ${todayMetrics.studiedCardsToday || 0} ${(todayMetrics.studiedCardsToday || 0) === 1 ? 'cartão' : 'cartões'}
              </div>
            </div>

            <div className="oni-card text-center space-y-1.5 flex flex-col justify-center">
              <div className="text-[10px] font-bold tracking-wider uppercase opacity-60">
                RITMO
              </div>
              <div className="text-xl font-bold">
                ${Number(todayMetrics.paceSecPerCard || 0).toFixed(1)} s/cartão
              </div>
            </div>
          </div>

          <section className="oni-card space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="font-bold text-sm">Atividade</span>
                <div className="oni-pill-group">
                  <button
                    type="button"
                    onClick=${() => setSelectedYear((y) => y - 1)}
                    className="oni-pill-btn">
                    <${ArrowLeft} className="w-3 h-3" />
                  </button>
                  <span className="px-2">${selectedYear}</span>
                  <button
                    type="button"
                    onClick=${() => setSelectedYear((y) => y + 1)}
                    className="oni-pill-btn">
                    <${ArrowRight} className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-1 rounded-md bg-slate-500/15 text-[11px] font-semibold">
                  ${profile.streak_days || 0} ${(profile.streak_days || 0) === 1 ? 'dia seguido' : 'dias seguidos'}
                </span>

                <div className="oni-pill-group">
                  ${[
                    { id: 'year', label: 'Ano' },
                    { id: 'month', label: 'Mês' },
                    { id: 'week', label: 'Semana' },
                  ].map(
                    (opt) => jsx`<button
                      key=${opt.id}
                      type="button"
                      onClick=${() => setActivityRange(opt.id)}
                      className=${`oni-pill-btn ${activityRange === opt.id ? 'oni-pill-btn-active' : ''}`}>
                      ${opt.label}
                    </button>`,
                  )}
                </div>
              </div>
            </div>

            <div className="oni-heatmap-scroll">
              ${
                activityRange === 'year' &&
                jsx`<div className="flex items-center justify-between text-[10px] opacity-55 pl-5 pr-2 pb-1.5 min-w-max gap-6">
                  ${MONTH_LABELS.map((m) => jsx`<span key=${m}>${m}</span>`)}
                </div>`
              }
              <div className="flex items-start gap-2 min-w-max">
                <div className="flex flex-col justify-between text-[9px] opacity-50 leading-none gap-1 pt-0.5">
                  ${DAY_ROW_LABELS.map((d, idx) => jsx`<span key=${idx} style=${{ height: '0.55rem' }}>${d}</span>`)}
                </div>
                <div className="oni-dot-grid">
                  ${activityCells.map((cell) => {
                    const lvl = !cell.inRange
                      ? ''
                      : cell.count === 0
                        ? ''
                        : cell.count < 6
                          ? 'oni-dot-l1'
                          : cell.count < 18
                            ? 'oni-dot-l2'
                            : 'oni-dot-l3';
                    return jsx`<div
                      key=${cell.key}
                      title=${cell.label}
                      style=${!cell.inRange ? { opacity: 0.2 } : undefined}
                      className=${`oni-dot ${lvl}`} />`;
                  })}
                </div>
              </div>
            </div>
          </section>

          <div className="oni-widgets-grid">
            <${LiveAnalogClockWidget} />

            <div className="oni-widget-square oni-widget-goal">
              <div className="flex items-center justify-center gap-2 pt-1">
                <span className="inline-block w-3.5 h-2 rounded-sm" style=${{ backgroundColor: '#b76892' }} />
                <span className="text-2xl font-bold">${dailyPct}%</span>
              </div>
              <div className="flex items-center gap-1.5 px-1">
                ${[1, 2, 3, 4, 5].map(
                  (seg) => jsx`<div
                    key=${seg}
                    className=${`oni-goal-seg ${seg <= filledGoalBlocks ? 'oni-goal-seg-on' : ''}`} />`,
                )}
              </div>
              <div className="text-[11px] text-center opacity-70">
                ${dailyPct >= 100 ? 'Meta diária concluída' : `~${remainingMinutes} min restantes`}
              </div>
            </div>

            <${LocalWeatherWidget}
              city=${design.onigiriWeatherCity || 'São Paulo'}
              onSaveCity=${(nextCity) =>
                themeService.updateDesignConfig({ onigiriWeatherCity: nextCity })} />

            ${
              editingQuote
                ? jsx`<form
                    onSubmit=${(e) => {
                      e.preventDefault();
                      themeService.updateDesignConfig({
                        onigiriQuoteText: quoteDraft.trim() || 'Às vezes tudo que a vida pede de você é coragem',
                        onigiriQuoteAuthor: authorDraft.trim() || 'Guimarães Rosa',
                      });
                      setEditingQuote(false);
                    }}
                    className="oni-widget-square oni-widget-quote">
                    <textarea
                      rows=${3}
                      value=${quoteDraft}
                      onChange=${(e) => setQuoteDraft(e.target.value)}
                      className="w-full p-2 rounded-lg bg-white/70 text-slate-900 text-xs font-medium" />
                    <input
                      type="text"
                      value=${authorDraft}
                      onChange=${(e) => setAuthorDraft(e.target.value)}
                      placeholder="Autor ou nota"
                      className="w-full px-2 py-1 rounded-lg bg-white/70 text-slate-900 text-xs" />
                    <div className="flex items-center gap-1.5">
                      <button
                        type="submit"
                        className="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer">
                        <${Check} className="w-3 h-3" />
                        Salvar
                      </button>
                      <button
                        type="button"
                        onClick=${() => setEditingQuote(false)}
                        className="px-2 py-1 rounded-lg bg-white/50 text-slate-800 text-[11px] font-semibold cursor-pointer">
                        Cancelar
                      </button>
                    </div>
                  </form>`
                : jsx`<div
                    onClick=${() => {
                      setQuoteDraft(
                        design.onigiriQuoteText ||
                          'Às vezes tudo que a vida pede de você é coragem',
                      );
                      setAuthorDraft(design.onigiriQuoteAuthor || 'Guimarães Rosa');
                      setEditingQuote(true);
                    }}
                    title="Clique para editar sua frase ou lembrete"
                    className="oni-widget-square oni-widget-quote">
                    <p className="text-xs sm:text-sm font-medium leading-snug">
                      ${design.onigiriQuoteText || 'Às vezes tudo que a vida pede de você é coragem'}
                    </p>
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold opacity-85">
                      <span>— ${design.onigiriQuoteAuthor || 'Guimarães Rosa'}</span>
                      <${Pencil} className="w-3 h-3 opacity-60 shrink-0" />
                    </div>
                  </div>`
            }
          </div>

          ${
            Number(workload?.buriedTodayCount || data?.buriedTodayCount || 0) > 0 &&
            jsx`<section className="oni-card flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="font-semibold opacity-90">
                ${Number(workload?.buriedTodayCount || data?.buriedTodayCount || 0)} ${
                  Number(workload?.buriedTodayCount || data?.buriedTodayCount || 0) === 1
                    ? 'cartão oculto até amanhã'
                    : 'cartões ocultos até amanhã'
                }
              </div>
              <button
                type="button"
                onClick=${handleUnburyAllTodayOnigiri}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer">
                <${RotateCcw} className="w-3.5 h-3.5" />
                Desocultar agora
              </button>
            </section>`
          }

          ${
            pendingDecks.length > 0 &&
            jsx`<section className="oni-card space-y-2.5">
              <div className="flex items-center justify-between text-xs font-bold opacity-80">
                <span>Fila de hoje (${pendingDecks.length})</span>
                <button
                  type="button"
                  onClick=${() => setShowWorkloadPanel((v) => !v)}
                  className="inline-flex items-center gap-1 opacity-80 hover:opacity-100 cursor-pointer">
                  <${SlidersHorizontal} className="w-3.5 h-3.5" />
                  Redistribuir
                </button>
              </div>
              <div className="space-y-2">
                ${pendingTree.map((node) => renderOnigiriPendingNode(node))}
              </div>
            </section>`
          }

          <${WorkloadBalancerPanel}
            workload=${workload}
            forceOpen=${showWorkloadPanel}
            onCloseForceOpen=${() => setShowWorkloadPanel(false)}
            onUpdated=${onRefresh} />
        </div>`
      }

      ${
        subView === 'stats' &&
        jsx`<div className="max-w-5xl mx-auto space-y-5 animate-pop">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold">Estatísticas e Evolução</h2>
            <button
              type="button"
              onClick=${() => setSubView('home')}
              className="px-3 py-1.5 rounded-lg border border-slate-500/30 text-xs font-semibold cursor-pointer">
              Voltar ao Home
            </button>
          </div>
          <${ProgressOverviewCard}
            evolution=${evolution}
            onStudyFolder=${(folder) =>
              onStartGuidedSession({ folderPrefix: folder, mode: 'guided' })} />
          <${StatsView}
            onRefreshBootstrap=${onRefresh}
            onStartFilteredQuery=${(ankiQuery) =>
              onStartGuidedSession({ ankiQuery, fullDeck: true, mode: 'flashcard' })} />
        </div>`
      }

      ${
        subView === 'decks' &&
        jsx`<div className="max-w-5xl mx-auto animate-pop">
          <${DecksAndApkgView}
            decks=${decks}
            folderMeta=${data?.folderMeta || {}}
            workload=${workload}
            examPlans=${examPlans}
            trashCount=${trashCount}
            onOpenTrash=${onOpenTrash}
            onOpenGlobalSearch=${onOpenSearch}
            onRefresh=${onRefresh}
            onStartDeck=${(id, opts = {}) =>
              onStartGuidedSession({ deckId: id, mode: 'guided', ...opts })}
            onStartDeckIds=${(ids, opts = {}) =>
              onStartGuidedSession({ deckIds: ids, mode: 'guided', ...opts })}
            onStartBlindExamFolder=${(folderPath) =>
              onStartGuidedSession({
                folderPrefix: folderPath,
                blindExam: true,
                mode: 'guided',
                limit: 10,
              })} />
        </div>`
      }

      ${
        subView === 'autogen' &&
        jsx`<div className="max-w-5xl mx-auto animate-pop">
          <${AutoGeneratorView}
            decks=${decks}
            onRefresh=${onRefresh}
            onCreatedAndStart=${(newDeckId) => {
              setSubView('home');
              onStartGuidedSession({ deckId: newDeckId, mode: 'guided' });
            }} />
        </div>`
      }

      ${
        subView === 'arena' &&
        jsx`<div className="max-w-5xl mx-auto animate-pop">
          <${ArenaView}
            decks=${decks}
            folderMeta=${data?.folderMeta || {}}
            arenaMeta=${data.arenaMeta}
            onStartArenaSession=${(opts) => onStartGuidedSession(opts)} />
        </div>`
      }

      ${
        subView === 'htmlstudio' &&
        jsx`<div className="max-w-5xl mx-auto animate-pop">
          <${HtmlStudioView}
            decks=${decks}
            templates=${templates}
            onRefresh=${onRefresh}
            onSavedAndPractice=${(arg1, arg2) => {
              const resolvedDeckId = typeof arg1 === 'number' ? arg1 : arg2;
              onStartGuidedSession({ deckId: resolvedDeckId, mode: 'html_only' });
            }} />
        </div>`
      }
      ${
        subView === 'materials' &&
        jsx`<div className="max-w-5xl mx-auto animate-pop">
          <${MaterialsView}
            trashCount=${trashCount}
            onOpenTrash=${onOpenTrash}
            onRefreshBootstrap=${onRefresh} />
        </div>`
      }
      ${
        moveModalState &&
        jsx`<${DeckFolderMoveModal}
          modalState=${moveModalState}
          decks=${decks}
          folderMeta=${data?.folderMeta || {}}
          onClose=${() => setMoveModalState(null)}
          onCompleted=${onRefresh} />`
      }
      ${
        iconPickerTarget &&
        jsx`<${DeckIconPickerModal}
          target=${iconPickerTarget}
          onClose=${() => setIconPickerTarget(null)}
          onSaved=${onRefresh} />`
      }
    </main>
  </div>`;
}

registerOnAG({ OnigiriBentoView });
