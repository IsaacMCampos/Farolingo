import { Icons, React, jsx, registerOnAG } from './env.js';
import {
  DeckFolderMoveModal,
  executeQuickMoveToFolder,
} from './components/deck-folder-move-modal.js';
import {
  DeckIconBadge,
  DeckIconPickerModal,
} from './components/deck-icon-picker-modal.js';
import { GlobalSearchModal } from './components/global-search-modal.js';
import { OnboardingModal } from './components/onboarding-modal.js';
import { ProgressOverviewCard } from './components/progress-overview.js';
import { RichMathText } from './components/rich-math-text.js';
import { SyncAndMobileModal, captureOAuthHashIfPresent } from './components/sync-modal.js';
import { ThemeToggle } from './components/theme-toggle.js';
import { ToastViewport } from './components/toast-viewport.js';
import { TrashModal } from './components/trash-modal.js';
import { UserMenu } from './components/user-menu.js';
import { WorkloadBalancerPanel } from './components/workload-panel.js';
import { sortDecksForOptimalConsolidation } from './core/workload-balancer.js';
import {
  CLOUD_PULLED_EVENT,
  autoPullAndMergeFromCloudOnBoot,
  scheduleBackgroundCloudPush,
  subscribeCloudSyncStatus,
} from './services/cloud-sync.js';
import { pushToast } from './services/diagnostics.js';
import { themeService } from './services/theme.js';
import {
  buildDeckHierarchyTree,
  formatFolderBreadcrumb,
  formatFutureDueHuman,
  getDeckLeafName,
  getDeckParentFolder,
  migratePersistedFolderRename,
  remapFolderStateKeys,
  usePersistedUiState,
} from './utils/deck-tree.js';
import { ArenaView } from './views/arena-view.js';
import { AutoGeneratorView } from './views/auto-generator-view.js';
import { DecksAndApkgView } from './views/decks-view.js';
import { GuidedSessionPlayer } from './views/guided-session-player.js';
import { HtmlStudioView } from './views/html-studio-view.js';
import { MaterialsView } from './views/materials-view.js';
import { MentalSpeedView } from './views/mental-speed-view.js';
import { OnigiriBentoView } from './views/onigiri-bento-view.js';
import { StatsView } from './views/stats-view.js';

/**
 * ============================================================================
 * FAROLINGO — Componente Raiz e Estrutura Principal da Interface
 * Arquivo: js/app.js
 * ============================================================================
 *
 * Organiza a navegação principal em 5 seções claras:
 *   1. Hoje           (activeTab === 'trail')      -> Fila diária priorizada e redistribuição
 *   2. Meus Baralhos  (activeTab === 'decks')      -> Pastas, edição de cartões e pacotes .apkg
 *   3. Criar Cartões  (activeTab === 'autogen')    -> Criação com IA ou lista simples
 *   4. Praticar       (activeTab === 'arena')      -> Exercícios avulsos por filtro e formato
 *   5. Estúdio Visual (activeTab === 'htmlstudio') -> Oclusão de imagem e módulos HTML/CSS
 *
 * Código dividido em subcomponentes pequenos e nomeados para facilitar manutenção.
 */
const { useCallback, useEffect, useState } = React;
const {
  AlertCircle,
  Brain,
  CalendarClock,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  Compass,
  Crown,
  EyeOff,
  FileCode2,
  Flame,
  Folder,
  FolderInput,
  FolderOpen,
  Gamepad2,
  Library,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Stethoscope,
  Target,
  Trash2,
  Trophy,
  Wand2,
} = Icons;
/** Proteção de interface para nunca desmontar a janela em tela preta caso algum cartão corrompido falhe. */
class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Farolingo UI ErrorBoundary:', error, info);
  }

  render() {
    if (this.state.error) {
      const wrapperClass = this.props.overlay
        ? 'fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 ag-overlay p-6'
        : 'min-h-screen flex items-center justify-center bg-slate-50 p-6';
      const errDetail = String(this.state.error?.message || '').trim();
      return jsx`<div className=${wrapperClass}>
        <div className="max-w-md w-full rounded-2xl bg-white border border-slate-200 p-6 space-y-4 shadow-xl animate-pop">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <${AlertCircle} className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                Não foi possível abrir este exercício
              </h2>
              <p className="text-xs text-slate-500">
                Seus baralhos, cartões e progresso continuam intactos.
              </p>
            </div>
          </div>

          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            Encontramos um formato inesperado em um dos cartões desta sessão. Você pode voltar agora para escolher outro baralho ou modo de prática.
          </p>

          ${
            errDetail &&
            jsx`<details className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-500">
              <summary className="cursor-pointer font-semibold select-none">
                Ver detalhe técnico
              </summary>
              <div className="mt-1.5 font-mono overflow-x-auto">
                ${errDetail}
              </div>
            </details>`
          }

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button
              type="button"
              onClick=${() => {
                this.setState({ error: null });
                this.props.onRecover?.();
              }}
              className="px-4 py-2.5 rounded-xl btn-duo-primary text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
              <${RotateCcw} className="w-3.5 h-3.5" />
              <span>Voltar e continuar</span>
            </button>
          </div>
        </div>
      </div>`;
    }
    return this.props.children;
  }
}

/** Ícone vetorial da marca Farolingo. */
function BrandLogo({ sizeRem = '2.25rem', iconPx = 20 }) {
  return jsx`<div className="ag-logo-mark" style=${{ width: sizeRem, height: sizeRem }}>
    <svg
      width=${iconPx}
      height=${iconPx}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M15.5 8.5l-2 5-5 2 2-5z" />
    </svg>
  </div>`;
}

/** Barra lateral esquerda (computador) — navegação principal e secundária enxuta. */
function DesktopSidebar({ navItems, activeTab, onSelectTab, dailyPct }) {
  const primary = navItems.filter((item) => item.primary);
  const secondary = navItems.filter((item) => !item.primary);

  const renderNavItem = (item, compact = false) => {
    const Icon = item.icon;
    const isActive = activeTab === item.id;
    return jsx`<button
      key=${item.id}
      type="button"
      onClick=${() => onSelectTab(item.id)}
      title=${item.label}
      className=${`w-full flex items-center justify-between ${compact ? 'px-3 py-2 text-xs' : 'px-3.5 py-2.5 text-sm'} rounded-xl font-semibold transition cursor-pointer ${
        isActive
          ? 'bg-indigo-50 text-indigo-700'
          : 'text-slate-600 hover:bg-slate-100'
      }`}>
      <span className="flex items-center gap-3 min-w-0">
        <${Icon} className=${`${compact ? 'w-4 h-4' : 'w-5 h-5'} shrink-0 ${isActive ? 'text-indigo-600' : 'text-slate-400'}`} />
        <span className="truncate">${item.label}</span>
      </span>
      ${
        item.badge !== null &&
        jsx`<span className="px-1.5 py-0.5 rounded-full bg-slate-200/80 text-slate-700 text-[10px] font-bold shrink-0">
          ${item.badge}
        </span>`
      }
    </button>`;
  };

  return jsx`<aside className="hidden lg:flex lg:w-56 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 px-3.5 py-5 justify-between">
    <div className="space-y-6">
      <div className="px-2 flex items-center gap-2.5">
        <${BrandLogo} sizeRem="2rem" iconPx=${18} />
        <div className="font-black text-lg tracking-tight text-slate-900">Farolingo</div>
      </div>

      <nav className="space-y-1" aria-label="Navegação principal">
        ${primary.map((item) => renderNavItem(item))}
      </nav>

      <div className="pt-2 border-t border-slate-100 space-y-1">
        <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
          Mais
        </div>
        ${secondary.map((item) => renderNavItem(item, true))}
      </div>
    </div>

    <div className="px-2 space-y-1.5">
      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
        <span>Meta de hoje</span>
        <span>${dailyPct}%</span>
      </div>
      <div className="h-1.5 bg-slate-300 rounded-full overflow-hidden">
        <div className="h-full bg-emerald-500 rounded-full" style=${{ width: `${dailyPct}%` }} />
      </div>
    </div>
  </aside>`;
}

/** Cabeçalho superior enxuto: só o essencial, demais ações no menu "⋯". */
function TopBar({
  profile,
  cloudStatus,
  isBrowserOnline = true,
  onOpenSearch,
  onOpenBackup,
  onOpenSettings,
  onOpenStats,
}) {
  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuRef = React.useRef(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointerDown = (e) => {
      if (!menuRef.current?.contains(e.target)) setMenuOpen(false);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const syncActive = cloudStatus.syncing || cloudStatus.connected || cloudStatus.lastSyncedAt;

  return jsx`<header className="ag-topbar sticky top-0 z-30 border-b border-slate-200 px-4 sm:px-8 py-2.5 flex items-center justify-between gap-3">
    <div className="flex items-center gap-2.5 min-w-0">
      <div className="flex items-center gap-2 lg:hidden">
        <${BrandLogo} sizeRem="1.75rem" iconPx=${16} />
        <span className="font-black text-base text-slate-900">Farolingo</span>
      </div>
      ${
        !isBrowserOnline
          ? jsx`<span
              title="Sem conexão no momento. Seu progresso continua salvo neste aparelho."
              className="text-[11px] font-semibold text-amber-600 lg:hidden">
              Offline
            </span>`
          : syncActive &&
            jsx`<span
              title=${cloudStatus.syncing ? 'Sincronizando...' : 'Sincronizado'}
              className="hidden sm:inline-flex w-2 h-2 rounded-full bg-emerald-500" />`
      }
    </div>

    <div className="flex items-center gap-1.5 sm:gap-2">
      <button
        type="button"
        onClick=${onOpenSearch}
        title="Buscar cartões (Ctrl+K)"
        aria-label="Buscar cartões"
        className="ag-icon-btn cursor-pointer">
        <${Search} className="w-4 h-4" />
      </button>

      <div
        title=${`${profile.streak_days} ${profile.streak_days === 1 ? 'dia seguido' : 'dias seguidos'} estudando`}
        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-orange-50 border border-orange-200 text-orange-700 font-bold text-xs">
        <${Flame}
          className=${`w-3.5 h-3.5 ${profile.streak_days > 0 ? 'fill-orange-500 text-orange-600' : 'text-slate-400'}`} />
        ${profile.streak_days}
      </div>

      <${ThemeToggle} />

      <div className="relative" ref=${menuRef}>
        <button
          type="button"
          onClick=${() => setMenuOpen((v) => !v)}
          title="Mais opções"
          aria-label="Mais opções"
          aria-expanded=${menuOpen}
          className="ag-icon-btn cursor-pointer">
          <${Settings2} className="w-4 h-4" />
        </button>
        ${
          menuOpen &&
          jsx`<div className="absolute right-0 mt-2 w-52 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 z-40 animate-pop">
            <div className="px-3.5 py-1.5 text-[11px] font-semibold text-slate-500 truncate">
              ${profile.name}
            </div>
            <button
              type="button"
              onClick=${() => {
                setMenuOpen(false);
                onOpenBackup();
              }}
              className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100 inline-flex items-center gap-2 cursor-pointer">
              <${Cloud} className="w-3.5 h-3.5 text-slate-500" />
              Backup e sincronização
            </button>
            <button
              type="button"
              onClick=${() => {
                setMenuOpen(false);
                onOpenSettings();
              }}
              className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100 inline-flex items-center gap-2 cursor-pointer">
              <${Settings2} className="w-3.5 h-3.5 text-slate-500" />
              Preferências de estudo
            </button>
            ${
              onOpenStats &&
              jsx`<button
                type="button"
                onClick=${() => {
                  setMenuOpen(false);
                  onOpenStats();
                }}
                className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100 inline-flex items-center gap-2 cursor-pointer">
                <${Trophy} className="w-3.5 h-3.5 text-slate-500" />
                Estatísticas
              </button>`
            }
            <div className="my-1 border-t border-slate-100"></div>
            <div className="px-3.5 py-1">
              <${UserMenu} />
            </div>
          </div>`
        }
      </div>
    </div>
  </header>`;
}

/** Cartão principal de chamada para estudo na aba "Hoje". */
function TodayHeroBanner({
  mentor,
  decksCount,
  totalCards,
  vacation,
  onResumeVacation,
  onStartDeck,
  onStartQuickMinutes,
  onSelectTab,
}) {
  return jsx`<section className="ag-hero rounded-2xl p-6 sm:p-7 relative overflow-hidden">
    <div className="relative z-10 space-y-3.5">
      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 text-xs font-semibold">
        ${
          vacation?.active
            ? jsx`<${CalendarClock} className="w-3.5 h-3.5 text-amber-300" />`
            : jsx`<${Sparkles} className="w-3.5 h-3.5 text-emerald-300" />`
        }
        ${vacation?.active ? 'Fila pausada' : 'Estudo de hoje'}
      </div>

      <h1 className="text-2xl sm:text-3xl font-extrabold leading-tight">
        ${mentor.headline}
      </h1>

      <p className="text-slate-200 text-sm sm:text-base leading-relaxed max-w-2xl">
        ${mentor.body}
      </p>

      ${
        !vacation?.active &&
        mentor.allReviewed &&
        mentor.nextScheduledDueMs &&
        jsx`<div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/15 border border-white/20 text-xs sm:text-sm font-semibold text-emerald-200">
          <${CalendarDays} className="w-4 h-4 text-emerald-300 shrink-0" />
          <span>
            Próxima revisão:{' '}
            <strong className="text-white">
              ${getDeckLeafName(mentor.nextScheduledDeckTitle || 'Baralho')}
            </strong>{' '}
            (${formatFutureDueHuman(mentor.nextScheduledDueMs)})
          </span>
        </div>`
      }

      <div className="flex flex-wrap items-center gap-3 pt-1.5">
        ${
          vacation?.active
            ? jsx`<button
                type="button"
                onClick=${onResumeVacation}
                className="px-6 py-3.5 rounded-xl btn-duo-green font-bold text-sm sm:text-base inline-flex items-center gap-2 cursor-pointer">
                <${Play} className="w-4 h-4 fill-current" />
                Retomar estudos agora
              </button>`
            : mentor.recommendedDeckId
              ? jsx`<button
                  type="button"
                  onClick=${() => onStartDeck(mentor.recommendedDeckId)}
                  className="px-6 py-3.5 rounded-xl btn-duo-green font-bold text-sm sm:text-base inline-flex items-center gap-2 cursor-pointer">
                  <${Play} className="w-4 h-4 fill-current" />
                  ${mentor.ctaLabel}
                </button>`
              : decksCount === 0
                ? jsx`<button
                    type="button"
                    onClick=${() => onSelectTab('autogen')}
                    className="px-6 py-3.5 rounded-xl btn-duo-green font-bold text-sm sm:text-base inline-flex items-center gap-2 cursor-pointer">
                    <${Wand2} className="w-4 h-4" />
                    Criar meu primeiro baralho
                  </button>`
                : jsx`<${React.Fragment}>
                    <button
                      type="button"
                      onClick=${() => onSelectTab('decks')}
                      className="px-5 py-3 rounded-xl btn-duo-green font-bold text-sm inline-flex items-center gap-2 cursor-pointer">
                      <${Library} className="w-4 h-4" />
                      Ver meus baralhos (${decksCount})
                    </button>
                    <button
                      type="button"
                      onClick=${() => onSelectTab('autogen')}
                      className="px-5 py-3 rounded-xl bg-white/15 hover:bg-white/25 text-white font-semibold text-sm inline-flex items-center gap-2 cursor-pointer">
                      <${Wand2} className="w-4 h-4" />
                      Adicionar cartões
                    </button>
                  <//>`
        }

      </div>

      ${
        !vacation?.active &&
        totalCards > 0 &&
        jsx`<div className="pt-1 flex flex-wrap items-center gap-2 text-xs text-slate-200">
          <span className="inline-flex items-center gap-1 font-medium opacity-90">
            <${Clock} className="w-3.5 h-3.5 text-emerald-300" />
            Sessão rápida:
          </span>
          ${[5, 10, 20].map(
            (m) => jsx`<button
              key=${m}
              type="button"
              onClick=${() => onStartQuickMinutes(m)}
              className="px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white font-semibold cursor-pointer transition">
              ${m} min
            </button>`,
          )}
        </div>`
      }
    </div>
  </section>`;
}

/** Resumo enxuto de Provas Agendadas (só aparece quando há data de prova definida). */
function ActiveExamPlansCard({ examPlans = [], onStudyPlan, onApplyPlan }) {
  if (!examPlans.length) return null;
  return jsx`<section className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 space-y-3">
    <div className="flex items-center justify-between gap-2">
      <span className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
        <${CalendarDays} className="w-4 h-4 text-indigo-600" />
        Suas próximas provas
      </span>
    </div>
    <div className="space-y-2.5">
      ${examPlans.map((plan) => {
        const isBehind = plan.status === 'behind';
        return jsx`<div
          key=${plan.key}
          className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-sm text-slate-900">${plan.label}</span>
              <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-[11px] font-bold text-slate-700">
                ${plan.examDateFormatted} · ${plan.daysUntilExam === 0 ? 'Hoje' : `${plan.daysUntilExam}d`}
              </span>
              <span
                className=${`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                  isBehind ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-800'
                }`}>
                ${plan.statusLabel}
              </span>
            </div>
            <p className="text-xs text-slate-500">${plan.summaryText}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            ${
              isBehind &&
              jsx`<button
                type="button"
                onClick=${() => onApplyPlan(plan.key)}
                className="px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold cursor-pointer">
                Recalcular ritmo
              </button>`
            }
            <button
              type="button"
              onClick=${() => onStudyPlan(plan)}
              className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
              <${Play} className="w-3 h-3 fill-current" />
              Estudar
            </button>
          </div>
        </div>`;
      })}
    </div>
  </section>`;
}

/** Cartão de cada baralho pendente na fila de hoje. */
function PendingDeckRow({
  unit,
  isRecommended,
  workload,
  hideParentBreadcrumb = false,
  confirmDeleteId,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onStartDeck,
  onPickIcon,
  onMoveDeck,
  onDragStartItem,
  onDragEndItem,
}) {
  const parentFolder = hideParentBreadcrumb ? '' : getDeckParentFolder(unit.title);
  const pendingToday = Number(unit.actionableCount || 0);
  const sessionBatch = workload?.autoPaceEnabled
    ? Math.min(pendingToday, workload.dailyLimit)
    : pendingToday;
  const isReviewFocus = Number(unit.dueCount || 0) > 0;

  return jsx`<div
    className=${`rounded-xl bg-white px-4 py-3 transition ${
      isRecommended
        ? 'border-2 border-indigo-500 ring-2 ring-indigo-100'
        : 'border border-slate-200 hover:border-slate-300'
    }`}>
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div
        draggable=${Boolean(onDragStartItem)}
        onDragStart=${(e) => {
          if (!onDragStartItem) return;
          if (e.target?.closest?.('button, a, input, select, textarea, label')) {
            e.preventDefault();
            return;
          }
          e.stopPropagation();
          e.dataTransfer.effectAllowed = 'move';
          onDragStartItem({
            scope: 'deck',
            deck: unit,
            currentParent: getDeckParentFolder(unit.title),
          });
        }}
        onDragEnd=${() => onDragEndItem?.()}
        className="flex items-center gap-3 min-w-0 flex-1">
        <${DeckIconBadge}
          icon=${unit.icon || '📚'}
          color=${unit.color || '#6366f1'}
          iconFit=${unit.icon_fit || 'cover'}
          size="sm-md"
          title=${`Clique para renomear, mudar o emoji ou enviar imagem própria de "${getDeckLeafName(unit.title)}"`}
          onClick=${() =>
            onPickIcon?.({
              scope: 'deck',
              deckId: unit.id,
              title: unit.title,
              icon: unit.icon || '📚',
              color: unit.color || '#6366f1',
              iconFit: unit.icon_fit || 'cover',
            })} />

        <div className="space-y-0.5 min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <h3
              title=${getDeckLeafName(unit.title)}
              className="text-sm sm:text-base font-bold text-slate-900 truncate">
              <${RichMathText} text=${getDeckLeafName(unit.title)} inline />
            </h3>
            ${
              onPickIcon &&
              jsx`<button
                type="button"
                title=${`Renomear "${getDeckLeafName(unit.title)}"`}
                onClick=${(e) => {
                  e.stopPropagation();
                  onPickIcon({
                    scope: 'deck',
                    deckId: unit.id,
                    title: unit.title,
                    icon: unit.icon || '📚',
                    color: unit.color || '#6366f1',
                    iconFit: unit.icon_fit || 'cover',
                    focusName: true,
                  });
                }}
                className="p-1 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-slate-100 shrink-0 cursor-pointer transition">
                <${Pencil} className="w-3.5 h-3.5" />
              </button>`
            }
            ${
              isRecommended &&
              jsx`<span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-semibold whitespace-nowrap shrink-0">
                Prioridade
              </span>`
            }
            ${
              unit.dueCount > 0 &&
              jsx`<span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-semibold whitespace-nowrap shrink-0">
                ${unit.dueCount} revisar
              </span>`
            }
            ${
              unit.newCount > 0 &&
              jsx`<span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-semibold whitespace-nowrap shrink-0">
                ${unit.newCount} ${unit.newCount === 1 ? 'novo' : 'novos'}
              </span>`
            }
            ${
              unit.exam_mode &&
              jsx`<span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                <${Target} className="w-3 h-3" />
                Prova
              </span>`
            }
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-medium text-slate-500">
            ${
              parentFolder &&
              jsx`<span className="inline-flex items-center gap-1 truncate max-w-xs">
                <${FolderOpen} className="w-3 h-3 text-indigo-500 shrink-0" />
                <span className="truncate">${formatFolderBreadcrumb(parentFolder)}</span>
              </span>`
            }
            <span className="whitespace-nowrap">
              ${unit.studiedCount || 0}/${unit.totalCards} estudados · ${unit.masteryPercent}% fixado
            </span>
            ${
              unit.deferredNewCount > 0 &&
              jsx`<span className="text-slate-400 whitespace-nowrap">
                +${unit.deferredNewCount} agendados
              </span>`
            }
            ${
              unit.crowns > 0 &&
              jsx`<span className="inline-flex items-center gap-1 font-semibold text-amber-600 whitespace-nowrap">
                <${Crown} className="w-3 h-3 fill-amber-400 text-amber-500" />
                ${unit.crowns}/3
              </span>`
            }
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        ${
          onMoveDeck &&
          jsx`<button
            type="button"
            title="Mover baralho para outra pasta por cliques"
            onClick=${() => onMoveDeck(unit)}
            className="px-2.5 py-1.5 rounded-lg btn-duo-neutral text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
            <${FolderInput} className="w-3.5 h-3.5 text-indigo-600" />
            <span className="hidden sm:inline">Mover</span>
          </button>`
        }

        <button
          type="button"
          onClick=${() => onStartDeck(unit.id)}
          className="px-3.5 py-2 rounded-lg btn-duo-primary text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap">
          <${Play} className="w-3.5 h-3.5 fill-current" />
          ${isReviewFocus ? `Revisar (${sessionBatch})` : `Estudar (${sessionBatch})`}
        </button>

        ${
          confirmDeleteId === unit.id
            ? jsx`<div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick=${() => onConfirmDelete(unit.id)}
                  className="px-2 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap">
                  Excluir
                </button>
                <button
                  type="button"
                  onClick=${onCancelDelete}
                  className="px-2 py-1.5 rounded-lg bg-slate-100 text-slate-600 text-xs font-medium cursor-pointer whitespace-nowrap">
                  Cancelar
                </button>
              </div>`
            : jsx`<button
                type="button"
                title="Excluir baralho"
                onClick=${() => onRequestDelete(unit.id)}
                className="p-2.5 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer transition">
                <${Trash2} className="w-4 h-4" />
              </button>`
        }
      </div>
    </div>
  </div>`;
}

/**
 * Árvore hierárquica enxuta da fila "Para estudar hoje":
 * Agrupa os baralhos pendentes dentro de suas pastas e subpastas (recolhidas por padrão
 * para não poluir a tela principal), permitindo abrir cada pasta por clique, estudar a pasta
 * inteira ou mover baralhos/pastas entre pastas por cliques ou arrastar-e-soltar.
 */
function TodayPendingHierarchy({
  pendingTree = [],
  mentor,
  workload,
  expandedFolders = {},
  onToggleFolder,
  confirmDeleteId,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onPickIcon,
  onOpenMoveModal,
  onQuickDropMove,
  onStartDeck,
  onStartFolderDeckIds,
}) {
  const [draggingItem, setDraggingItem] = useState(null);
  const [dragOverKey, setDragOverKey] = useState(null);

  function handleDropOnTarget(e, targetParentPath) {
    e.preventDefault();
    e.stopPropagation();
    const item = draggingItem;
    setDragOverKey(null);
    setDraggingItem(null);
    if (!item) return;
    onQuickDropMove?.(item, targetParentPath);
  }

  function renderNode(node) {
    const hasSubItems = node.children.length > 0;
    const directDeck = node.deck;

    if (!hasSubItems && directDeck) {
      return jsx`<${PendingDeckRow}
        key=${`deck-${directDeck.id}`}
        unit=${directDeck}
        isRecommended=${directDeck.id === mentor?.recommendedDeckId}
        workload=${workload}
        hideParentBreadcrumb=${node.depth > 0}
        confirmDeleteId=${confirmDeleteId}
        onRequestDelete=${onRequestDelete}
        onCancelDelete=${onCancelDelete}
        onConfirmDelete=${onConfirmDelete}
        onPickIcon=${onPickIcon}
        onMoveDeck=${(u) =>
          onOpenMoveModal?.({
            mode: 'edit_deck',
            deck: u,
          })}
        onDragStartItem=${setDraggingItem}
        onDragEndItem=${() => {
          setDraggingItem(null);
          setDragOverKey(null);
        }}
        onStartDeck=${onStartDeck} />`;
    }

    const isExpanded = Boolean(expandedFolders[node.fullPath]);
    const hasRecommendedInside = Boolean(
      mentor?.recommendedDeckId && node.allDeckIds.includes(mentor.recommendedDeckId),
    );
    const pendingToday = Number(node.actionableCount || 0);
    const folderBatch = workload?.autoPaceEnabled
      ? Math.min(pendingToday, workload.dailyLimit)
      : pendingToday;
    const isReviewFocus = Number(node.dueCount || 0) > 0;
    const isDropTarget = dragOverKey === node.fullPath;

    return jsx`<div key=${`folder-${node.fullPath}`} className="space-y-2.5">
      <div
        onDragOver=${(e) => {
          if (!draggingItem) return;
          e.preventDefault();
          e.stopPropagation();
          if (dragOverKey !== node.fullPath) setDragOverKey(node.fullPath);
        }}
        onDragLeave=${(e) => {
          e.stopPropagation();
          if (dragOverKey === node.fullPath) setDragOverKey(null);
        }}
        onDrop=${(e) => handleDropOnTarget(e, node.fullPath)}
        onClick=${() => onToggleFolder(node.fullPath)}
        className=${`rounded-xl bg-white px-4 py-3 transition cursor-pointer ${
          isDropTarget
            ? 'border-2 border-indigo-500 ring-4 ring-indigo-100'
            : hasRecommendedInside
              ? 'border-2 border-indigo-500/80 ring-2 ring-indigo-100'
              : 'border border-slate-200 hover:border-slate-300'
        }`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div
            draggable=${true}
            onDragStart=${(e) => {
              if (e.target?.closest?.('button, a, input, select, textarea, label')) {
                e.preventDefault();
                return;
              }
              e.stopPropagation();
              e.dataTransfer.effectAllowed = 'move';
              setDraggingItem({
                scope: 'folder',
                oldPrefix: node.fullPath,
                leafName: node.name,
                icon: node.customIcon,
                iconFit: node.customIconFit,
                color: node.customColor,
                currentParent: getDeckParentFolder(node.fullPath),
              });
            }}
            onDragEnd=${() => {
              setDraggingItem(null);
              setDragOverKey(null);
            }}
            className="flex items-center gap-2.5 min-w-0 flex-1">
            <span className="text-slate-400 shrink-0">
              ${
                isExpanded
                  ? jsx`<${ChevronDown} className="w-4 h-4" />`
                  : jsx`<${ChevronRight} className="w-4 h-4" />`
              }
            </span>

            <${DeckIconBadge}
              icon=${node.customIcon}
              color=${node.customColor}
              iconFit=${node.customIconFit}
              isFolder=${true}
              isCollapsed=${!isExpanded}
              size="sm-md"
              title=${`Clique para renomear, trocar o emoji ou enviar imagem própria da pasta "${node.name}"`}
              onClick=${() =>
                onPickIcon?.({
                  scope: 'folder',
                  folderPath: node.fullPath,
                  title: node.fullPath,
                  icon: node.customIcon,
                  color: node.customColor,
                  iconFit: node.customIconFit,
                })} />

            <div className="space-y-0.5 min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <h3
                  title=${node.name}
                  className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  ${node.name}
                </h3>
                ${
                  onPickIcon &&
                  jsx`<button
                    type="button"
                    title=${`Renomear pasta "${node.name}"`}
                    onClick=${(e) => {
                      e.stopPropagation();
                      onPickIcon({
                        scope: 'folder',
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
                  </button>`
                }
                ${
                  hasRecommendedInside &&
                  jsx`<span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-semibold whitespace-nowrap shrink-0">
                    Prioridade
                  </span>`
                }
                ${
                  node.dueCount > 0 &&
                  jsx`<span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-semibold whitespace-nowrap shrink-0">
                    ${node.dueCount} revisar
                  </span>`
                }
                ${
                  node.newCount > 0 &&
                  jsx`<span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-semibold whitespace-nowrap shrink-0">
                    ${node.newCount} ${node.newCount === 1 ? 'novo' : 'novos'}
                  </span>`
                }
              </div>

              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-medium text-slate-500">
                <span className="whitespace-nowrap">
                  ${node.decksCount} ${node.decksCount === 1 ? 'baralho' : 'baralhos'} hoje
                </span>
                <span className="text-emerald-600 whitespace-nowrap">${node.masteryPercent}% fixado</span>
                <span className="text-slate-400 whitespace-nowrap">
                  · ${isExpanded ? 'recolher' : 'abrir pasta'}
                </span>
              </div>
            </div>
          </div>

          <div
            onClick=${(e) => e.stopPropagation()}
            className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              title="Mover ou renomear esta pasta por cliques"
              onClick=${() =>
                onOpenMoveModal?.({
                  mode: 'move_folder',
                  oldPrefix: node.fullPath,
                  parentPath: getDeckParentFolder(node.fullPath),
                  leafName: node.name,
                  icon: node.customIcon || '📁',
                  icon_fit: node.customIconFit || 'cover',
                  color: node.customColor || '#4f46e5',
                })}
              className="px-2.5 py-1.5 rounded-lg btn-duo-neutral text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
              <${FolderInput} className="w-3.5 h-3.5 text-indigo-600" />
              <span className="hidden sm:inline">Mover</span>
            </button>

            <button
              type="button"
              onClick=${() => onStartFolderDeckIds(node.allDeckIds)}
              className="px-3.5 py-2 rounded-lg btn-duo-primary text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap">
              <${Play} className="w-3.5 h-3.5 fill-current" />
              ${isReviewFocus ? `Revisar (${folderBatch})` : `Estudar (${folderBatch})`}
            </button>
          </div>
        </div>
      </div>

      ${
        isExpanded &&
        jsx`<div className="pl-3.5 sm:pl-5 border-l border-slate-200 space-y-2">
          ${
            directDeck &&
            jsx`<${PendingDeckRow}
              key=${`own-deck-${directDeck.id}`}
              unit=${directDeck}
              isRecommended=${directDeck.id === mentor?.recommendedDeckId}
              workload=${workload}
              hideParentBreadcrumb=${true}
              confirmDeleteId=${confirmDeleteId}
              onRequestDelete=${onRequestDelete}
              onCancelDelete=${onCancelDelete}
              onConfirmDelete=${onConfirmDelete}
              onPickIcon=${onPickIcon}
              onMoveDeck=${(u) =>
                onOpenMoveModal?.({
                  mode: 'edit_deck',
                  deck: u,
                })}
              onDragStartItem=${setDraggingItem}
              onDragEndItem=${() => {
                setDraggingItem(null);
                setDragOverKey(null);
              }}
              onStartDeck=${onStartDeck} />`
          }
          ${node.children.map((ch) => renderNode(ch))}
        </div>`
      }
    </div>`;
  }

  return jsx`<div className="space-y-3">
    ${
      draggingItem &&
      draggingItem.currentParent &&
      jsx`<div
        onDragOver=${(e) => {
          e.preventDefault();
          if (dragOverKey !== '__ROOT__') setDragOverKey('__ROOT__');
        }}
        onDragLeave=${() => {
          if (dragOverKey === '__ROOT__') setDragOverKey(null);
        }}
        onDrop=${(e) => handleDropOnTarget(e, '')}
        className=${`rounded-xl p-3 border-2 border-dashed text-center text-xs font-bold transition ${
          dragOverKey === '__ROOT__'
            ? 'border-indigo-500 bg-indigo-50 text-indigo-800'
            : 'border-slate-300 bg-slate-50 text-slate-600'
        }`}>
        Solte aqui para tirar da pasta (mover para a Tela Principal)
      </div>`
    }
    ${pendingTree.map((node) => renderNode(node))}
  </div>`;
}

/** Painel lateral direito com resumo de progresso e previsão da semana. */
function ProgressOverviewSidebar({ stats, onOpenBalancer }) {
  return jsx`<div className="space-y-5">
    <section className="rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
      <div className="flex items-center gap-2.5">
        <div className="p-2 rounded-xl bg-emerald-100 text-emerald-700">
          <${Brain} className="w-5 h-5" />
        </div>
        <div>
          <h3 className="font-bold text-slate-900 text-sm sm:text-base">Seu progresso</h3>
          <p className="text-xs text-slate-500">${stats.totalCards} cartões ativos</p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
          <div className="text-[11px] font-medium text-slate-500">Novos</div>
          <div className="text-xl font-bold text-slate-800">${stats.memoryBuckets.novo}</div>
        </div>
        <div className="rounded-xl bg-amber-50 border border-amber-200 p-3">
          <div className="text-[11px] font-medium text-amber-700">Aprendendo</div>
          <div className="text-xl font-bold text-amber-700">${stats.memoryBuckets.aprendendo}</div>
        </div>
        <div className="rounded-xl bg-indigo-50 border border-indigo-200 p-3">
          <div className="text-[11px] font-medium text-indigo-700">Em fixação</div>
          <div className="text-xl font-bold text-indigo-700">${stats.memoryBuckets.jovem}</div>
        </div>
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3">
          <div className="text-[11px] font-medium text-emerald-700">Dominados</div>
          <div className="text-xl font-bold text-emerald-700">${stats.memoryBuckets.maduro}</div>
        </div>
      </div>

      ${
        Array.isArray(stats.forecast7Days) &&
        stats.forecast7Days.length > 0 &&
        jsx`<div className="pt-3 border-t border-slate-100 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700">
              <${CalendarDays} className="w-3.5 h-3.5 text-indigo-600" />
              Próximos 7 dias
            </span>
            <button
              type="button"
              onClick=${onOpenBalancer}
              className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-1 cursor-pointer">
              <${SlidersHorizontal} className="w-3 h-3" />
              Redistribuir
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center">
            ${stats.forecast7Days.map(
              (f, idx) => jsx`<div
                key=${f.date}
                title=${`${f.label}: ${f.dueCount} cartões (~${f.estimatedMinutes} min)`}
                className=${`rounded-lg py-1.5 px-1 border ${
                  idx === 0 && f.dueCount > 0
                    ? 'bg-indigo-50 border-indigo-300 text-indigo-900'
                    : 'bg-slate-50 border-slate-200/80 text-slate-700'
                }`}>
                <div className="text-[9px] font-semibold uppercase opacity-75 truncate">
                  ${f.label.slice(0, 3)}
                </div>
                <div className="text-xs font-bold">${f.dueCount}</div>
                <div className="text-[9px] text-slate-400">${f.estimatedMinutes}m</div>
              </div>`,
            )}
          </div>
        </div>`
      }

      ${
        Array.isArray(stats.activityHeatmap) &&
        stats.activityHeatmap.length > 0 &&
        jsx`<div className="pt-3 border-t border-slate-100 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-700">
            <span>Constância (28 dias)</span>
            <span className="text-[11px] text-emerald-600 font-semibold">
              ${stats.activityHeatmap.filter((d) => d.reviews > 0).length} dias ativos
            </span>
          </div>
          <div className="grid grid-cols-7 gap-1.5 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
            ${stats.activityHeatmap.map((day) => {
              const intensity =
                day.reviews === 0
                  ? 'bg-slate-200/70 text-slate-400'
                  : day.reviews < 5
                    ? 'bg-emerald-200 text-emerald-900'
                    : day.reviews < 15
                      ? 'bg-emerald-400 text-white'
                      : 'bg-emerald-600 text-white';
              return jsx`<div
                key=${day.date}
                title=${`${day.date}: ${day.reviews} respostas`}
                className=${`h-6 rounded-md flex items-center justify-center text-[9px] font-semibold transition ${intensity}`}>
                ${day.dayNumber}
              </div>`;
            })}
          </div>
        </div>`
      }
    </section>
  </div>`;
}

const ACTIVE_SESSION_STORAGE_KEY = 'farolingo_active_session_v1';

function readPersistedActiveSession() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.steps) && parsed.steps.length > 0) {
      return parsed;
    }
  } catch {}
  return null;
}

function resolveInitialTabFromHash() {
  try {
    if (typeof location === 'undefined') return 'trail';
    const h = String(location.hash || '').replace(/^#/, '').trim().toLowerCase();
    if (h === 'baralhos' || h === 'decks') return 'decks';
    if (h === 'materiais' || h === 'materials') return 'materials';
    if (h === 'criar' || h === 'autogen') return 'autogen';
    if (h === 'praticar' || h === 'arena') return 'arena';
    if (h === 'stats' || h === 'estatisticas') return 'stats';
  } catch {}
  return 'trail';
}

/** Componente principal da aplicação. */
function App() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState(resolveInitialTabFromHash);
  const [activeSession, setActiveSession] = useState(readPersistedActiveSession);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [showGlobalSearch, setShowGlobalSearch] = useState(false);
  const [showTrashModal, setShowTrashModal] = useState(false);
  const [showWorkloadPanel, setShowWorkloadPanel] = useState(false);
  const [showProgressSummary, setShowProgressSummary] = useState(false);
  const [showMoreNav, setShowMoreNav] = useState(false);
  const [trailIconPickerTarget, setTrailIconPickerTarget] = useState(null);
  const [trailMoveModalState, setTrailMoveModalState] = useState(null);
  const [expandedTodayFolders, setExpandedTodayFolders] = usePersistedUiState(
    'today_expanded_folders',
    {},
  );
  const [trailNotice, setTrailNotice] = useState('');
  const [designConfig, setDesignConfig] = useState(() => themeService.getDesignConfig());
  const [confirmDeleteTrailDeckId, setConfirmDeleteTrailDeckId] = useState(null);
  const [cloudStatus, setCloudStatus] = useState({
    connected: false,
    syncing: false,
    lastSyncedAt: null,
  });
  const [isBrowserOnline, setIsBrowserOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );

  useEffect(() => {
    const goOnline = () => setIsBrowserOnline(true);
    const goOffline = () => setIsBrowserOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const res = await fetch('/api/bootstrap');
      const json = await res.json();
      setData(json);
    } catch (err) {
      console.error('Erro ao carregar dados iniciais:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsub = subscribeCloudSyncStatus(setCloudStatus);
    const oauthSession = captureOAuthHashIfPresent();
    if (oauthSession) {
      setShowSyncModal(true);
    }
    loadBootstrap().then(() => {
      autoPullAndMergeFromCloudOnBoot().then((pulled) => {
        if (pulled) loadBootstrap();
      });
    });

    const onPulled = () => loadBootstrap();
    window.addEventListener(CLOUD_PULLED_EVENT, onPulled);
    return () => {
      unsub();
      window.removeEventListener(CLOUD_PULLED_EVENT, onPulled);
    };
  }, [loadBootstrap]);

  useEffect(() => {
    try {
      if (typeof sessionStorage === 'undefined') return;
      if (activeSession && Array.isArray(activeSession.steps) && activeSession.steps.length > 0) {
        sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, JSON.stringify(activeSession));
      } else {
        sessionStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY);
      }
    } catch {}
  }, [activeSession]);

  useEffect(() => {
    const onCrossTab = () => loadBootstrap();
    window.addEventListener('farolingo:cross-tab-sync', onCrossTab);
    return () => window.removeEventListener('farolingo:cross-tab-sync', onCrossTab);
  }, [loadBootstrap]);

  useEffect(() => themeService.subscribe(({ design }) => design && setDesignConfig(design)), []);

  // Integração com botão físico "Voltar" no aplicativo nativo Android (.apk)
  useEffect(() => {
    function onHardwareBack(e) {
      if (e.defaultPrevented) return;
      if (showGlobalSearch) {
        e.preventDefault();
        setShowGlobalSearch(false);
      } else if (showSyncModal) {
        e.preventDefault();
        setShowSyncModal(false);
      } else if (showOnboarding) {
        e.preventDefault();
        setShowOnboarding(false);
      } else if (showTrashModal) {
        e.preventDefault();
        setShowTrashModal(false);
      } else if (activeSession) {
        e.preventDefault();
        setActiveSession(null);
        loadBootstrap();
      } else if (activeTab !== 'trail') {
        e.preventDefault();
        setActiveTab('trail');
      }
    }
    window.addEventListener('farolingo:hardware-back', onHardwareBack);
    return () => window.removeEventListener('farolingo:hardware-back', onHardwareBack);
  }, [activeSession, showGlobalSearch, showSyncModal, showOnboarding, showTrashModal, activeTab, loadBootstrap]);
  // Atalho global Ctrl+K / Cmd+K para abrir a Busca Global de cartões
  useEffect(() => {
    function handleCmdK(e) {
      if ((e.metaKey || e.ctrlKey) && String(e.key || '').toLowerCase() === 'k') {
        e.preventDefault();
        setShowGlobalSearch((v) => !v);
      }
    }
    window.addEventListener('keydown', handleCmdK);
    return () => window.removeEventListener('keydown', handleCmdK);
  }, []);

  async function startGuidedSession({
    deckId = null,
    deckIds = [],
    folderPrefix = '',
    blindExam = false,
    weakOnly = false,
    fullDeck = false,
    freeReview = false,
    scope = '',
    stateFilter = '',
    quickMinutes = null,
    category = '',
    tags = [],
    ankiQuery = '',
    cardIds = [],
    order = 'fsrs',
    limit = null,
    infinite = false,
    mode = 'guided',
  } = {}) {
    const params = new URLSearchParams();
    if (deckId) params.set('deckId', String(deckId));
    if (deckIds && deckIds.length > 0) params.set('deckIds', deckIds.join(','));
    if (folderPrefix) params.set('folderPrefix', folderPrefix);
    if (blindExam) params.set('blindExam', '1');
    if (weakOnly) params.set('weakOnly', '1');
    if (fullDeck) params.set('fullDeck', '1');
    if (freeReview) params.set('freeReview', '1');
    if (scope) params.set('scope', scope);
    if (stateFilter) params.set('stateFilter', stateFilter);
    if (quickMinutes) params.set('quickMinutes', String(quickMinutes));
    if (category) params.set('category', category);
    if (tags && tags.length > 0) params.set('tags', tags.join(','));
    if (ankiQuery) params.set('ankiQuery', ankiQuery);
    if (cardIds && cardIds.length > 0) params.set('cardIds', cardIds.join(','));
    if (order) params.set('order', order);
    if (limit) params.set('limit', String(limit));
    if (infinite) params.set('infinite', '1');
    if (mode) params.set('mode', mode);

    const res = await fetch(`/api/session?${params.toString()}`);
    const sessionJson = await res.json();
    if (sessionJson.steps && sessionJson.steps.length > 0) {
      setActiveSession({
        ...sessionJson,
        _sessionMountId: Date.now(),
      });
      return true;
    }
    setTrailNotice(
      sessionJson.message || 'Nenhum cartão disponível para o filtro selecionado neste momento.',
    );
    setTimeout(() => setTrailNotice(''), 4500);
    return false;
  }

  async function handleUnburyAllToday() {
    const res = await fetch('/api/cards/unbury', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const out = await res.json().catch(() => ({}));
    scheduleBackgroundCloudPush('unbury-all');
    if (out.unburiedCount > 0) {
      setTrailNotice(
        `${out.unburiedCount} ${out.unburiedCount === 1 ? 'cartão reexibido' : 'cartões reexibidos'} para hoje!`,
      );
      setTimeout(() => setTrailNotice(''), 3800);
    }
    await loadBootstrap();
  }

  async function handleResumeVacation() {
    await fetch('/api/vacation/resume', { method: 'POST' });
    scheduleBackgroundCloudPush();
    await loadBootstrap();
  }

  async function handleApplyExamPlan(planKey) {
    await fetch('/api/exam-plan/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: planKey }),
    });
    scheduleBackgroundCloudPush();
    await loadBootstrap();
  }

  async function handleDeleteDeckFromToday(deckId) {
    await fetch(`/api/decks/${deckId}`, { method: 'DELETE' });
    setConfirmDeleteTrailDeckId(null);
    scheduleBackgroundCloudPush();
    await loadBootstrap();
  }

  async function handleQuickDropMoveToday(item, targetParentPath) {
    const moved = await executeQuickMoveToFolder({
      ...item,
      targetParentPath,
    });
    if (moved.ok) {
      setTrailNotice(`Movido para "${formatFolderBreadcrumb(moved.destination)}"!`);
      setTimeout(() => setTrailNotice(''), 3500);
      await loadBootstrap();
    }
  }

  if (loading || !data) {
    return jsx`<div className="min-h-screen flex items-center justify-center bg-slate-50">
      <div className="text-center space-y-3">
        <div className="flex justify-center">
          <${BrandLogo} sizeRem="2.75rem" iconPx=${22} />
        </div>
        <div className="text-sm font-semibold text-slate-700">Carregando...</div>
      </div>
    </div>`;
  }

  const {
    profile,
    mentor,
    workload,
    vacation,
    examPlans = [],
    weakNotebook,
    evolution,
    decks,
    templates,
    stats,
  } = data;
  const pendingDecks = sortDecksForOptimalConsolidation(
    decks.filter((d) => Number(d.actionableCount || 0) > 0),
  );
  const pendingTree = buildDeckHierarchyTree(pendingDecks, data?.folderMeta || {});
  const allPendingFolderPaths = [];
  (function collectFolderPaths(nodes) {
    for (const n of nodes) {
      if (n.children.length > 0) {
        allPendingFolderPaths.push(n.fullPath);
        collectFolderPaths(n.children);
      }
    }
  })(pendingTree);
  const hasPendingFolders = allPendingFolderPaths.length > 0;
  const anyTodayFolderExpanded = allPendingFolderPaths.some((p) => expandedTodayFolders[p]);
  const dailyPct = Math.min(
    100,
    Math.round(((profile.xp_today || 0) / Math.max(1, profile.daily_xp_goal || 60)) * 100),
  );

  const navItems = [
    {
      id: 'trail',
      label: 'Hoje',
      shortLabel: 'Hoje',
      icon: Compass,
      primary: true,
      badge: pendingDecks.length > 0 ? `${pendingDecks.length}` : null,
    },
    {
      id: 'decks',
      label: 'Meus Baralhos',
      shortLabel: 'Baralhos',
      icon: Library,
      primary: true,
      badge: null,
    },
    {
      id: 'autogen',
      label: 'Criar Cartões',
      shortLabel: 'Criar',
      icon: Wand2,
      primary: true,
      badge: null,
    },
    {
      id: 'arena',
      label: 'Praticar',
      shortLabel: 'Praticar',
      icon: Gamepad2,
      primary: true,
      badge: null,
    },
    {
      id: 'materials',
      label: 'Meus Materiais',
      shortLabel: 'Materiais',
      icon: FolderOpen,
      primary: false,
      badge: null,
    },
    {
      id: 'htmlstudio',
      label: 'Estúdio Visual',
      shortLabel: 'Visual',
      icon: FileCode2,
      primary: false,
      badge: null,
    },
    {
      id: 'stats',
      label: 'Estatísticas',
      shortLabel: 'Stats',
      icon: Trophy,
      primary: false,
      badge: null,
    },
  ];

  const isOnigiriLayout = designConfig?.layoutMode === 'onigiri';
  const trashCount = Number(data?.trashSummary?.totalItems || 0);

  return jsx`<div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
    ${
      isOnigiriLayout
        ? jsx`<div className="flex-1 min-w-0">
            <${OnigiriBentoView}
              data=${data}
              pendingDecks=${pendingDecks}
              dailyPct=${dailyPct}
              design=${designConfig}
              onStartGuidedSession=${startGuidedSession}
              onOpenSearch=${() => setShowGlobalSearch(true)}
              onOpenBackup=${() => setShowSyncModal(true)}
              onOpenSettings=${() => setShowOnboarding(true)}
              onOpenTrash=${() => setShowTrashModal(true)}
              onRefresh=${loadBootstrap} />
          </div>`
        : jsx`<${React.Fragment}>
    <${DesktopSidebar}
      navItems=${navItems}
      activeTab=${activeTab}
      onSelectTab=${setActiveTab}
      dailyPct=${dailyPct} />

    <div className="flex-1 lg:pl-56 flex flex-col min-h-screen pb-20 lg:pb-8">
      <${TopBar}
        profile=${profile}
        cloudStatus=${cloudStatus}
        isBrowserOnline=${isBrowserOnline}
        onOpenSearch=${() => setShowGlobalSearch(true)}
        onOpenBackup=${() => setShowSyncModal(true)}
        onOpenSettings=${() => setShowOnboarding(true)}
        onOpenStats=${() => setActiveTab('stats')} />

      <main className="max-w-5xl w-full mx-auto px-4 sm:px-8 py-5 sm:py-6 flex-1">
        ${
          activeTab === 'trail' &&
          jsx`<div className="space-y-5">
            <div className="space-y-5">
              <${TodayHeroBanner}
                mentor=${mentor}
                decksCount=${decks.length}
                totalCards=${stats.totalCards}
                vacation=${vacation}
                onResumeVacation=${handleResumeVacation}
                onStartDeck=${(id) => startGuidedSession({ deckId: id, mode: 'guided' })}
                onStartQuickMinutes=${(m) =>
                  startGuidedSession({ quickMinutes: m, mode: 'flashcard' })}
                onSelectTab=${setActiveTab} />

              <${ActiveExamPlansCard}
                examPlans=${examPlans}
                onApplyPlan=${handleApplyExamPlan}
                onStudyPlan=${(plan) =>
                  plan.scopeType === 'folder'
                    ? startGuidedSession({ folderPrefix: plan.folderPath, mode: 'guided' })
                    : startGuidedSession({ deckId: plan.deckId, mode: 'guided' })} />

              <${WorkloadBalancerPanel}
                workload=${workload}
                forceOpen=${showWorkloadPanel}
                onCloseForceOpen=${() => setShowWorkloadPanel(false)}
                onUpdated=${loadBootstrap} />

              ${
                Number(workload?.buriedTodayCount || data?.buriedTodayCount || 0) > 0 &&
                jsx`<div className="rounded-2xl bg-sky-50 border border-sky-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs sm:text-sm font-semibold text-sky-900">
                    ${Number(workload?.buriedTodayCount || data?.buriedTodayCount || 0)} ${
                      Number(workload?.buriedTodayCount || data?.buriedTodayCount || 0) === 1
                        ? 'cartão oculto até amanhã'
                        : 'cartões ocultos até amanhã'
                    }
                    <span className="font-normal text-sky-700 ml-1">
                      (irmãos ou ocultados manualmente)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick=${handleUnburyAllToday}
                    className="px-3.5 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold cursor-pointer">
                    Desocultar agora
                  </button>
                </div>`
              }

              <section className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                  <h2 className="text-base sm:text-lg font-bold text-slate-900">
                    Para estudar hoje
                  </h2>
                  <div className="flex flex-wrap items-center gap-2">
                    ${
                      !vacation?.active &&
                      weakNotebook?.totalWeakCount > 0 &&
                      jsx`<button
                        type="button"
                        onClick=${() =>
                          startGuidedSession({ weakOnly: true, mode: 'guided', limit: 15 })}
                        className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer">
                        <${Stethoscope} className="w-3.5 h-3.5" />
                        Pontos fracos (${weakNotebook.totalWeakCount})
                      </button>`
                    }
                    ${
                      hasPendingFolders &&
                      jsx`<button
                        type="button"
                        onClick=${() => {
                          if (anyTodayFolderExpanded) {
                            setExpandedTodayFolders({});
                          } else {
                            const next = {};
                            allPendingFolderPaths.forEach((p) => {
                              next[p] = true;
                            });
                            setExpandedTodayFolders(next);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold cursor-pointer">
                        ${anyTodayFolderExpanded ? 'Recolher pastas' : 'Expandir pastas'}
                      </button>`
                    }
                    <span className="text-xs font-medium text-slate-500">
                      ${
                        pendingDecks.length > 0
                          ? `${pendingDecks.length} ${pendingDecks.length === 1 ? 'baralho' : 'baralhos'}`
                          : decks.length > 0
                            ? 'Tudo concluído hoje'
                            : ''
                      }
                    </span>
                  </div>
                </div>

                ${
                  trailNotice &&
                  jsx`<div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold flex items-center justify-between">
                    <span>${trailNotice}</span>
                    <button
                      type="button"
                      onClick=${() => setTrailNotice('')}
                      className="text-emerald-700 font-bold cursor-pointer">
                      Fechar
                    </button>
                  </div>`
                }

                ${
                  pendingDecks.length === 0
                    ? jsx`<div className="rounded-2xl bg-white border border-slate-200 p-7 sm:p-8 text-center space-y-4">
                        <div className="w-12 h-12 mx-auto rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                          <svg
                            width="22"
                            height="22"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true">
                            <path d="M20 6L9 17l-5-5" />
                          </svg>
                        </div>

                        <div className="space-y-1.5 max-w-md mx-auto">
                          <h3 className="text-lg font-bold text-slate-900">
                            ${decks.length === 0 ? 'Nenhum baralho criado ainda' : 'Você está em dia'}
                          </h3>
                          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                            ${
                              decks.length === 0
                                ? 'Crie cartões a partir das suas anotações ou importe um arquivo do Anki (.apkg) para começar.'
                                : 'Não há mais cartões pendentes para hoje. Seus baralhos voltarão para cá automaticamente na próxima data de revisão.'
                            }
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                          ${
                            decks.length > 0 &&
                            jsx`<button
                              type="button"
                              onClick=${() => setActiveTab('decks')}
                              className="px-4 py-2.5 rounded-xl btn-duo-neutral text-xs sm:text-sm font-semibold text-slate-800 inline-flex items-center gap-2 cursor-pointer">
                              <${Library} className="w-4 h-4 text-indigo-600" />
                              Ver meus baralhos
                            </button>`
                          }
                          <button
                            type="button"
                            onClick=${() => setActiveTab('autogen')}
                            className="px-4 py-2.5 rounded-xl btn-duo-primary text-xs sm:text-sm font-semibold inline-flex items-center gap-2 cursor-pointer">
                            <${Wand2} className="w-4 h-4" />
                            Criar cartões
                          </button>
                        </div>
                      </div>`
                    : jsx`<${TodayPendingHierarchy}
                        pendingTree=${pendingTree}
                        mentor=${mentor}
                        workload=${workload}
                        expandedFolders=${expandedTodayFolders}
                        onToggleFolder=${(pathKey) =>
                          setExpandedTodayFolders((prev) => ({
                            ...prev,
                            [pathKey]: !prev[pathKey],
                          }))}
                        confirmDeleteId=${confirmDeleteTrailDeckId}
                        onRequestDelete=${setConfirmDeleteTrailDeckId}
                        onCancelDelete=${() => setConfirmDeleteTrailDeckId(null)}
                        onConfirmDelete=${handleDeleteDeckFromToday}
                        onPickIcon=${setTrailIconPickerTarget}
                        onOpenMoveModal=${setTrailMoveModalState}
                        onQuickDropMove=${handleQuickDropMoveToday}
                        onStartDeck=${(id) =>
                          startGuidedSession({ deckId: id, mode: 'guided' })}
                        onStartFolderDeckIds=${(ids) =>
                          startGuidedSession({ deckIds: ids, mode: 'guided' })} />`
                }
              </section>

              <${ProgressOverviewCard}
                evolution=${evolution}
                onOpenFullStats=${() => setActiveTab('stats')}
                onStudyFolder=${(folder) =>
                  startGuidedSession({ folderPrefix: folder, mode: 'guided' })} />

              <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                <button
                  type="button"
                  onClick=${() => setShowProgressSummary((v) => !v)}
                  className="w-full px-5 py-3.5 flex items-center justify-between text-left text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer">
                  <span>Resumo de progresso e próximos 7 dias</span>
                  ${showProgressSummary ? jsx`<${ChevronDown} className="w-4 h-4" />` : jsx`<${ChevronRight} className="w-4 h-4" />`}
                </button>
                ${
                  showProgressSummary &&
                  jsx`<div className="px-5 pb-5">
                    <${ProgressOverviewSidebar}
                      stats=${stats}
                      onOpenBalancer=${() => setShowWorkloadPanel(true)} />
                  </div>`
                }
              </div>
            </div>
          </div>`
        }

        ${
          activeTab === 'autogen' &&
          jsx`<${AutoGeneratorView}
            decks=${decks}
            onRefresh=${loadBootstrap}
            onCreatedAndStart=${(newDeckId) => {
              setActiveTab('trail');
              startGuidedSession({ deckId: newDeckId, mode: 'guided' });
            }} />`
        }

        ${
          activeTab === 'htmlstudio' &&
          jsx`<${HtmlStudioView}
            decks=${decks}
            templates=${templates}
            onRefresh=${loadBootstrap}
            onSavedAndPractice=${(arg1, arg2) => {
              const resolvedDeckId = typeof arg1 === 'number' ? arg1 : arg2;
              startGuidedSession({ deckId: resolvedDeckId, mode: 'html_only' });
            }} />`
        }

        ${
          activeTab === 'arena' &&
          jsx`<${ArenaView}
            decks=${decks}
            folderMeta=${data.folderMeta || {}}
            arenaMeta=${data.arenaMeta}
            onStartArenaSession=${(opts) => startGuidedSession(opts)} />`
        }

        ${
          activeTab === 'decks' &&
          jsx`<${DecksAndApkgView}
            decks=${decks}
            folderMeta=${data.folderMeta || {}}
            workload=${workload}
            examPlans=${examPlans}
            trashCount=${trashCount}
            onOpenTrash=${() => setShowTrashModal(true)}
            onOpenGlobalSearch=${() => setShowGlobalSearch(true)}
            onRefresh=${loadBootstrap}
            onStartDeck=${(id, opts = {}) =>
              startGuidedSession({ deckId: id, mode: 'guided', ...opts })}
            onStartDeckIds=${(ids, opts = {}) =>
              startGuidedSession({ deckIds: ids, mode: 'guided', ...opts })}
            onStartBlindExamFolder=${(folderPath) =>
              startGuidedSession({
                folderPrefix: folderPath,
                blindExam: true,
                mode: 'guided',
                limit: 10,
              })} />`
        }

        ${
          activeTab === 'materials' &&
          jsx`<${MaterialsView}
            trashCount=${trashCount}
            onOpenTrash=${() => setShowTrashModal(true)}
            onRefreshBootstrap=${loadBootstrap} />`
        }

        ${
          activeTab === 'stats' &&
          jsx`<${StatsView}
            onRefreshBootstrap=${loadBootstrap}
            onStartFilteredQuery=${(ankiQuery) =>
              startGuidedSession({ ankiQuery, fullDeck: true, mode: 'flashcard' })} />`
        }
      </main>
    </div>

    ${
      showMoreNav &&
      jsx`<div className="lg:hidden fixed inset-0 z-40 ag-overlay flex items-end" onClick=${() => setShowMoreNav(false)}>
        <div
          className="w-full bg-white border-t border-slate-200 rounded-t-2xl p-4 space-y-2 animate-pop"
          onClick=${(e) => e.stopPropagation()}>
          <div className="text-xs font-bold text-slate-500 px-1 pb-1">Mais seções</div>
          ${navItems
            .filter((item) => !item.primary)
            .map((item) => {
              const Icon = item.icon;
              return jsx`<button
                key=${item.id}
                type="button"
                onClick=${() => {
                  setActiveTab(item.id);
                  setShowMoreNav(false);
                }}
                className=${`w-full px-3 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-3 cursor-pointer ${
                  activeTab === item.id ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700'
                }`}>
                <${Icon} className="w-4 h-4" />
                ${item.label}
              </button>`;
            })}
        </div>
      </div>`
    }

    <nav
      style=${{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
      className="ag-bottom-nav lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-200 px-1.5 pt-2 flex justify-around">
      ${navItems
        .filter((item) => item.primary)
        .map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return jsx`<button
            key=${item.id}
            type="button"
            onClick=${() => {
              setActiveTab(item.id);
              setShowMoreNav(false);
            }}
            className=${`flex flex-col items-center gap-1 px-2 py-1 rounded-xl text-[10px] font-semibold cursor-pointer ${
              isActive ? 'text-indigo-600' : 'text-slate-500'
            }`}>
            <${Icon} className="w-5 h-5" />
            <span>${item.shortLabel}</span>
          </button>`;
        })}
      <button
        type="button"
        onClick=${() => setShowMoreNav((v) => !v)}
        className=${`flex flex-col items-center gap-1 px-2 py-1 rounded-xl text-[10px] font-semibold cursor-pointer ${
          showMoreNav || navItems.some((i) => !i.primary && i.id === activeTab)
            ? 'text-indigo-600'
            : 'text-slate-500'
        }`}>
        <${SlidersHorizontal} className="w-5 h-5" />
        <span>Mais</span>
      </button>
    </nav>
    <//>`
    }

    ${
      activeSession &&
      jsx`<${AppErrorBoundary}
        overlay=${true}
        key=${activeSession._sessionMountId || activeSession.deckTitle || 'session'}
        onRecover=${() => {
          setActiveSession(null);
          loadBootstrap();
        }}>
        ${
          activeSession.sessionType === 'mental_speed'
            ? jsx`<${MentalSpeedView}
                key=${activeSession._sessionMountId || 'mental-speed'}
                sessionData=${activeSession}
                onExit=${() => {
                  setActiveSession(null);
                  loadBootstrap();
                }} />`
            : jsx`<${GuidedSessionPlayer}
                key=${activeSession._sessionMountId || activeSession.deckTitle || 'player'}
                sessionData=${activeSession}
                profile=${profile}
                decks=${decks || []}
                onClose=${() => {
                  setActiveSession(null);
                  loadBootstrap();
                }}
                onSessionFinished=${() => {
                  loadBootstrap();
                }} />`
        }
      </${AppErrorBoundary}>`
    }

    ${
      showOnboarding &&
      jsx`<${OnboardingModal}
        profile=${profile}
        vacation=${vacation}
        onClose=${() => setShowOnboarding(false)}
        onSaved=${async (updatedProfile) => {
          if (updatedProfile && typeof updatedProfile === 'object') {
            setData((prev) =>
              prev ? { ...prev, profile: { ...prev.profile, ...updatedProfile } } : prev,
            );
          }
          await loadBootstrap();
        }} />`
    }

    ${
      showGlobalSearch &&
      jsx`<${GlobalSearchModal}
        decks=${decks || []}
        onClose=${() => setShowGlobalSearch(false)}
        onRefresh=${loadBootstrap}
        onStartFilteredSession=${({ cardIds, query }) =>
          startGuidedSession({
            cardIds,
            ankiQuery: query || '',
            fullDeck: true,
            mode: 'flashcard',
          })} />`
    }

    ${
      showSyncModal &&
      jsx`<${SyncAndMobileModal}
        onClose=${() => setShowSyncModal(false)}
        onSynced=${loadBootstrap} />`
    }

    ${
      trailMoveModalState &&
      jsx`<${DeckFolderMoveModal}
        modalState=${trailMoveModalState}
        decks=${decks}
        folderMeta=${data.folderMeta || {}}
        onClose=${() => setTrailMoveModalState(null)}
        onCompleted=${async (res) => {
          if (
            trailMoveModalState?.mode === 'move_folder' &&
            trailMoveModalState?.oldPrefix &&
            res?.destination
          ) {
            migratePersistedFolderRename(trailMoveModalState.oldPrefix, res.destination);
            setExpandedTodayFolders((prev) =>
              remapFolderStateKeys(prev, trailMoveModalState.oldPrefix, res.destination),
            );
          }
          if (res?.message) {
            setTrailNotice(res.message);
            setTimeout(() => setTrailNotice(''), 3500);
          }
          await loadBootstrap();
        }} />`
    }

    ${
      trailIconPickerTarget &&
      jsx`<${DeckIconPickerModal}
        target=${trailIconPickerTarget}
        onClose=${() => setTrailIconPickerTarget(null)}
        onSaved=${async (res) => {
          if (res?.renamed && res?.folderPath && trailIconPickerTarget?.folderPath) {
            migratePersistedFolderRename(trailIconPickerTarget.folderPath, res.folderPath);
            setExpandedTodayFolders((prev) =>
              remapFolderStateKeys(prev, trailIconPickerTarget.folderPath, res.folderPath),
            );
          }
          await loadBootstrap();
        }} />`
    }

    ${
      showTrashModal &&
      jsx`<${TrashModal}
        onClose=${() => setShowTrashModal(false)}
        onRestored=${loadBootstrap} />`
    }

    <${ToastViewport} />
  </div>`;
}

function SafeApp() {
  return jsx`<${AppErrorBoundary}><${App} /></${AppErrorBoundary}>`;
}

registerOnAG({ App: SafeApp, AppErrorBoundary });
export { SafeApp as App, AppErrorBoundary };
