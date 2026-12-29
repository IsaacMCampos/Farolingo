/**
 * ============================================================================
 * FAROLINGO — Painel Simples de Evolução Pessoal (Sem Excesso de Números)
 * Arquivo: js/components/progress-overview.js
 * ============================================================================
 *
 * Exibe de forma limpa e silenciosa:
 *   1) Calendário visual de constância (últimas 16 semanas)
 *   2) Saúde da memória por pasta/matéria (Sólido, Consolidando, Pede atenção)
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';

const { CalendarDays, ChevronDown, ChevronRight, Play } = Icons;
const { useState } = React;

const LEVEL_CLASSES = [
  'bg-slate-100',
  'bg-emerald-200',
  'bg-emerald-400',
  'bg-emerald-500',
  'bg-emerald-600',
];

const STAGE_BADGES = {
  solid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  consolidating: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  attention: 'bg-amber-50 text-amber-800 border-amber-200',
  new: 'bg-slate-100 text-slate-600 border-slate-200',
};

export function ProgressOverviewCard({ evolution, onStudyFolder, onOpenFullStats }) {
  const [expanded, setExpanded] = useState(false);

  if (!evolution || (!evolution.subjectHealth?.length && !evolution.activeDaysCount)) {
    return null;
  }

  return jsx`<section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
    <button
      type="button"
      onClick=${() => setExpanded((v) => !v)}
      className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition cursor-pointer">
      <div className="flex items-center gap-2.5">
        <${CalendarDays} className="w-4 h-4 text-emerald-600" />
        <span className="font-bold text-slate-800 text-sm">Minha evolução e constância</span>
        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">
          ${evolution.activeDaysCount} ${evolution.activeDaysCount === 1 ? 'dia ativo' : 'dias ativos'}
        </span>
      </div>
      ${
        expanded
          ? jsx`<${ChevronDown} className="w-4 h-4 text-slate-400" />`
          : jsx`<${ChevronRight} className="w-4 h-4 text-slate-400" />`
      }
    </button>

    ${
      expanded &&
      jsx`<div className="px-5 pb-5 pt-2 border-t border-slate-100 space-y-5">
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500 font-medium">
            <span>Constância recente</span>
            ${
              onOpenFullStats
                ? jsx`<button
                    type="button"
                    onClick=${onOpenFullStats}
                    className="text-indigo-600 hover:text-indigo-800 font-bold cursor-pointer">
                    Ver Heatmap anual completo (365d) →
                  </button>`
                : jsx`<span>Menos · Mais</span>`
            }
          </div>
          <div
            style=${{
              display: 'grid',
              gridTemplateRows: 'repeat(7, minmax(0, 1fr))',
              gridAutoFlow: 'column',
              gap: '4px',
            }}
            className="overflow-x-auto pb-1">
            ${(evolution.heatmapDays || []).map(
              (d) => jsx`<div
                key=${d.date}
                title=${`${d.label}: ${d.reviews} ${d.reviews === 1 ? 'revisão' : 'revisões'}`}
                className=${`w-3 h-3 rounded-sm ${LEVEL_CLASSES[d.level] || LEVEL_CLASSES[0]}`} />`,
            )}
          </div>
        </div>

        ${
          evolution.subjectHealth?.length > 0 &&
          jsx`<div className="space-y-2">
            <div className="text-xs font-bold text-slate-700">Firmeza por matéria</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              ${evolution.subjectHealth.map((sub) => {
                const badgeStyle = STAGE_BADGES[sub.stage] || STAGE_BADGES.consolidating;
                return jsx`<div
                  key=${sub.folder}
                  className="rounded-xl border border-slate-200 p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0 space-y-1 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-slate-900 truncate">${sub.folder}</span>
                      <span className=${`px-2 py-0.5 rounded-full border text-[11px] font-bold ${badgeStyle}`}>
                        ${sub.stageLabel}
                      </span>
                    </div>
                    <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className=${`h-full rounded-full ${
                          sub.stage === 'solid'
                            ? 'bg-emerald-500'
                            : sub.stage === 'attention'
                              ? 'bg-amber-500'
                              : 'bg-indigo-500'
                        }`}
                        style=${{ width: `${Math.max(4, sub.coveragePct)}%` }} />
                    </div>
                  </div>
                  ${
                    onStudyFolder &&
                    jsx`<button
                      type="button"
                      onClick=${() => onStudyFolder(sub.folder)}
                      title=${`Praticar ${sub.folder}`}
                      className="p-2 rounded-lg bg-slate-100 hover:bg-indigo-50 text-slate-600 hover:text-indigo-600 cursor-pointer shrink-0">
                      <${Play} className="w-3.5 h-3.5 fill-current" />
                    </button>`
                  }
                </div>`;
              })}
            </div>
          </div>`
        }
      </div>`
    }
  </section>`;
}

registerOnAG({ ProgressOverviewCard });
