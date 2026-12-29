/**
 * ============================================================================
 * FAROLINGO — Estatísticas Completas estilo Anki + Review Heatmap Anual (365d)
 * Arquivo: js/views/stats-view.js
 * ============================================================================
 *
 * Entrega todos os painéis analíticos clássicos do Anki Desktop + add-on
 * Review Heatmap em uma interface limpa e responsiva:
 *   1) Review Heatmap anual completo (365 dias) com seletor de ano e recordes
 *   2) Previsão de Revisões Futuras (próximos 30 dias — Jovens vs. Maduros)
 *   3) Maturidade da Coleção (Novos, Aprendendo, Jovens, Maduros, Ocultos, Pausados)
 *   4) Retenção Real (*True Retention*) e distribuição das notas (1 a 4)
 *   5) Histograma de Intervalos FSRS + Desempenho por Turno do Dia
 *   6) Status e teste rápido da ponte compatível com AnkiConnect v6
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';

const {
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  Clock,
  Code2,
  Eye,
  Flame,
  Layers,
  Play,
  RefreshCw,
  Sparkles,
  Target,
  Trophy,
} = Icons;
const { useEffect, useState } = React;

const HEATMAP_CELL_CLS = [
  'bg-slate-100',
  'bg-emerald-200',
  'bg-emerald-400',
  'bg-emerald-500',
  'bg-emerald-600',
];

function StatsView({ onStartFilteredQuery, onRefreshBootstrap }) {
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear());
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [selectedDayInfo, setSelectedDayInfo] = useState(null);
  const [ankiConnectStatus, setAnkiConnectStatus] = useState('');
  const [unburyNotice, setUnburyNotice] = useState('');

  async function loadStats(yr = selectedYear) {
    setLoading(true);
    try {
      const res = await fetch(`/api/stats/full?year=${yr}`);
      const json = await res.json();
      if (json.ok && json.stats) {
        setStats(json.stats);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadStats(selectedYear);
  }, [selectedYear]);

  async function handleUnburyAll() {
    const res = await fetch('/api/cards/unbury', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (data.ok) {
      setUnburyNotice(`${data.unburiedCount} cartão(ões) reexibido(s) para hoje!`);
      scheduleBackgroundCloudPush('unbury-all');
      await loadStats(selectedYear);
      await onRefreshBootstrap?.();
    }
  }

  async function handleTestAnkiConnect() {
    const res = await fetch('/api/ankiconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'deckNames', version: 6 }),
    });
    const data = await res.json();
    if (Array.isArray(data?.result)) {
      setAnkiConnectStatus(
        `AnkiConnect v6 ativo! ${data.result.length} baralho(s) visíveis via API JSON.`,
      );
    }
  }

  if (loading && !stats) {
    return jsx`<div className="rounded-2xl bg-white border border-slate-200 p-8 text-center text-sm font-semibold text-slate-600">
      Calculando estatísticas e mapa anual...
    </div>`;
  }

  if (!stats) return null;

  const { heatmap, maturity, forecast30, intervals, retention, shiftBreakdown, availableYears } =
    stats;
  const maxForecast = Math.max(1, ...forecast30.map((d) => d.total));
  const maxIntervalBucket = Math.max(1, ...intervals.buckets.map((b) => b.count));
  const totalSafeCards = Math.max(1, maturity.totalCards);

  return jsx`<div className="space-y-6 animate-pop">
    <header className="rounded-2xl bg-white border border-slate-200 p-6 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold text-slate-900">Estatísticas e Heatmap Anual</h1>
        <p className="text-sm text-slate-600">
          Constância de 365 dias, previsão de carga, maturidade FSRS, retenção real e intervalos.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        ${
          maturity.buriedCount > 0 &&
          jsx`<button
            type="button"
            onClick=${handleUnburyAll}
            className="px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
            <${Eye} className="w-4 h-4 text-amber-700" />
            Desocultar ${maturity.buriedCount} ${maturity.buriedCount === 1 ? 'cartão oculto' : 'cartões ocultos'} hoje
          </button>`
        }

        <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl">
          ${availableYears.map(
            (yr) => jsx`<button
              key=${yr}
              type="button"
              onClick=${() => setSelectedYear(yr)}
              className=${`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition ${
                yr === selectedYear
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}>
              ${yr}
            </button>`,
          )}
        </div>

        <button
          type="button"
          onClick=${() => loadStats(selectedYear)}
          title="Atualizar estatísticas"
          className="p-2.5 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-600 cursor-pointer">
          <${RefreshCw} className="w-4 h-4" />
        </button>
      </div>
    </header>

    ${
      unburyNotice &&
      jsx`<div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5 text-xs font-bold text-emerald-900 flex items-center justify-between">
        <span>${unburyNotice}</span>
        <button
          type="button"
          onClick=${() => setUnburyNotice('')}
          className="text-emerald-700 cursor-pointer">
          Fechar
        </button>
      </div>`
    }

    <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <${CalendarDays} className="w-5 h-5 text-emerald-600" />
          <h2 className="text-base sm:text-lg font-bold text-slate-900">
            Review Heatmap — ${selectedYear}
          </h2>
        </div>
        <span className="text-xs font-semibold text-slate-500">
          ${selectedDayInfo
            ? `${selectedDayInfo.label}: ${selectedDayInfo.reviews} ${selectedDayInfo.reviews === 1 ? 'revisão' : 'revisões'}`
            : `${heatmap.totalReviewsInYear} revisões em ${selectedYear}`}
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5">
          <div className="text-xs font-semibold text-slate-500">Média nos dias ativos</div>
          <div className="text-xl font-extrabold text-slate-900 mt-0.5">
            ${heatmap.dailyAverageActive} <span className="text-xs font-semibold text-slate-500">cards/dia</span>
          </div>
        </div>
        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5">
          <div className="text-xs font-semibold text-slate-500">Dias estudados</div>
          <div className="text-xl font-extrabold text-emerald-700 mt-0.5">
            ${heatmap.daysLearnedPct}% <span className="text-xs font-semibold text-slate-500">(${heatmap.activeDaysInYear}d)</span>
          </div>
        </div>
        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5">
          <div className="text-xs font-semibold text-slate-500 flex items-center gap-1">
            <${Trophy} className="w-3.5 h-3.5 text-amber-500" /> Maior sequência
          </div>
          <div className="text-xl font-extrabold text-slate-900 mt-0.5">
            ${heatmap.longestStreak} <span className="text-xs font-semibold text-slate-500">dias</span>
          </div>
        </div>
        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5">
          <div className="text-xs font-semibold text-slate-500 flex items-center gap-1">
            <${Flame} className="w-3.5 h-3.5 text-rose-500" /> Sequência atual
          </div>
          <div className="text-xl font-extrabold text-indigo-700 mt-0.5">
            ${heatmap.currentStreak} <span className="text-xs font-semibold text-slate-500">dias</span>
          </div>
        </div>
      </div>

      <p className="sr-only">
        ${`Resumo do mapa anual de ${selectedYear}: ${heatmap.totalReviewsInYear} revisões em ${heatmap.activeDaysInYear} dias ativos (${heatmap.daysLearnedPct}% do ano), média de ${heatmap.dailyAverageActive} cartões por dia estudado, maior sequência de ${heatmap.longestStreak} dias e sequência atual de ${heatmap.currentStreak} dias.`}
      </p>

      <div
        className="overflow-x-auto pb-2"
        role="img"
        aria-label=${`Mapa anual de revisões de ${selectedYear}: ${heatmap.totalReviewsInYear} revisões em ${heatmap.activeDaysInYear} dias estudados`}>
        <div
          style=${{
            display: 'grid',
            gridTemplateRows: 'repeat(7, 12px)',
            gridAutoFlow: 'column',
            gridAutoColumns: '12px',
            gap: '3px',
          }}>
          ${heatmap.days.map((d, idx) =>
            !d.inYear
              ? jsx`<div key=${`pad-${idx}`} className="w-3 h-3 rounded-sm opacity-0" />`
              : jsx`<div
                  key=${d.date}
                  onMouseEnter=${() => setSelectedDayInfo(d)}
                  onClick=${() => setSelectedDayInfo(d)}
                  title=${`${d.label}: ${d.reviews} ${d.reviews === 1 ? 'revisão' : 'revisões'}`}
                  className=${`w-3 h-3 rounded-sm cursor-pointer transition ${
                    HEATMAP_CELL_CLS[d.level] || HEATMAP_CELL_CLS[0]
                  }`} />`,
          )}
        </div>
      </div>

      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>Recorde em 1 dia: <strong>${heatmap.maxReviewsInDay}</strong> cartões</span>
        <div className="flex items-center gap-1.5">
          <span>Menos</span>
          ${HEATMAP_CELL_CLS.map(
            (cls, i) => jsx`<span key=${i} className=${`w-3 h-3 rounded-sm inline-block ${cls}`} />`,
          )}
          <span>Mais</span>
        </div>
      </div>
    </section>

    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <${CalendarClock} className="w-5 h-5 text-indigo-600" />
            <h2 className="text-base font-bold text-slate-900">
              Previsão de Revisões (Próximos 30 dias)
            </h2>
          </div>
          <span className="text-xs font-semibold text-slate-500">
            Jovens vs. Maduros
          </span>
        </div>

        <div
          style=${{ height: '164px', display: 'grid', gridTemplateColumns: 'repeat(30, minmax(0, 1fr))', gap: '3px', alignItems: 'end' }}
          className="pt-4 border-b border-slate-200">
          ${forecast30.map((d) => {
            const totalPct = Math.round((d.total / maxForecast) * 100);
            const maturePct = d.total > 0 ? Math.round((d.mature / d.total) * 100) : 0;
            return jsx`<div
              key=${d.date}
              title=${`${d.shortLabel}: ${d.total} para revisar (${d.young} jovens · ${d.mature} maduros)`}
              style=${{ height: '100%' }}
              className="flex flex-col justify-end items-center">
              <div
                style=${{ height: `${d.total > 0 ? Math.max(8, totalPct) : 2}%`, width: '100%' }}
                className=${`rounded-sm overflow-hidden flex flex-col justify-end ${
                  d.total === 0 ? 'bg-slate-100' : 'bg-indigo-500'
                }`}>
                ${
                  d.mature > 0 &&
                  jsx`<div
                    style=${{ height: `${maturePct}%`, width: '100%' }}
                    className="bg-emerald-500" />`
                }
              </div>
            </div>`;
          })}
        </div>

        <div className="flex items-center justify-between text-xs text-slate-500">
          <span>Hoje (${forecast30[0]?.total || 0})</span>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-indigo-500 inline-block" /> Jovens
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" /> Maduros (≥21d)
            </span>
          </div>
          <span>+30 dias</span>
        </div>
      </section>

      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <${Layers} className="w-5 h-5 text-indigo-600" />
            <h2 className="text-base font-bold text-slate-900">
              Maturidade da Coleção (${maturity.totalCards} cartões)
            </h2>
          </div>
          <span className="text-xs font-semibold text-slate-500">
            Clique para filtrar estudo
          </span>
        </div>

        <div className="h-3.5 rounded-full bg-slate-100 overflow-hidden flex">
          <div style=${{ width: `${(maturity.matureCount / totalSafeCards) * 100}%` }} className="bg-emerald-500" title="Maduros" />
          <div style=${{ width: `${(maturity.youngCount / totalSafeCards) * 100}%` }} className="bg-indigo-500" title="Jovens" />
          <div style=${{ width: `${(maturity.learningCount / totalSafeCards) * 100}%` }} className="bg-amber-500" title="Aprendendo" />
          <div style=${{ width: `${(maturity.newCount / totalSafeCards) * 100}%` }} className="bg-sky-600" title="Novos" />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
          ${[
            { label: 'Novos', count: maturity.newCount, query: 'is:new -is:suspended', cls: 'bg-sky-50 text-sky-800 border-sky-200' },
            { label: 'Aprendendo', count: maturity.learningCount, query: 'is:learn -is:suspended', cls: 'bg-amber-50 text-amber-900 border-amber-200' },
            { label: 'Jovens (<21d)', count: maturity.youngCount, query: 'is:review prop:ivl<21 -is:suspended', cls: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
            { label: 'Maduros (≥21d)', count: maturity.matureCount, query: 'prop:ivl>=21 -is:suspended', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
            { label: 'Com Bandeira', count: maturity.flaggedCount, query: 'flag:any', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
            { label: 'Pausados / Ocultos', count: maturity.suspendedCount + maturity.buriedCount, query: 'is:suspended OR is:buried', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
          ].map(
            (item) => jsx`<button
              key=${item.label}
              type="button"
              disabled=${item.count === 0}
              onClick=${() => onStartFilteredQuery?.(item.query)}
              className=${`p-3 rounded-xl border text-left transition ${item.cls} ${
                item.count > 0 ? 'cursor-pointer hover:opacity-90' : 'opacity-60 cursor-not-allowed'
              }`}>
              <div className="font-semibold">${item.label}</div>
              <div className="text-base font-extrabold mt-0.5 flex items-center justify-between">
                <span>${item.count}</span>
                ${item.count > 0 && jsx`<${Play} className="w-3.5 h-3.5 opacity-70" />`}
              </div>
            </button>`,
          )}
        </div>
      </section>
    </div>

    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <${Target} className="w-5 h-5 text-emerald-600" />
            <h2 className="text-base font-bold text-slate-900">
              Retenção Real (True Retention) e Notas
            </h2>
          </div>
          <span className="text-xs font-semibold text-slate-500">
            <${Clock} className="w-3.5 h-3.5 inline mr-1" />
            ${retention.avgSecondsPerCard}s / cartão
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2.5 text-center">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
            <div className="text-xs font-semibold text-slate-500">Geral</div>
            <div className="text-lg font-extrabold text-slate-900">${retention.overallPct}%</div>
          </div>
          <div className="rounded-xl bg-indigo-50 border border-indigo-200 p-3">
            <div className="text-xs font-semibold text-indigo-700">Jovens</div>
            <div className="text-lg font-extrabold text-indigo-900">${retention.youngPct}%</div>
          </div>
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3">
            <div className="text-xs font-semibold text-emerald-700">Maduros</div>
            <div className="text-lg font-extrabold text-emerald-900">${retention.maturePct}%</div>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-2 text-center text-xs">
          <div className="rounded-xl bg-rose-50 border border-rose-200 p-2.5">
            <div className="font-bold text-rose-700">1 · Errei</div>
            <div className="text-sm font-extrabold text-rose-900 mt-0.5">${retention.ratingCounts[1] || 0}</div>
          </div>
          <div className="rounded-xl bg-amber-50 border border-amber-200 p-2.5">
            <div className="font-bold text-amber-800">2 · Difícil</div>
            <div className="text-sm font-extrabold text-amber-950 mt-0.5">${retention.ratingCounts[2] || 0}</div>
          </div>
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-2.5">
            <div className="font-bold text-emerald-700">3 · Bom</div>
            <div className="text-sm font-extrabold text-emerald-950 mt-0.5">${retention.ratingCounts[3] || 0}</div>
          </div>
          <div className="rounded-xl bg-sky-50 border border-sky-200 p-2.5">
            <div className="font-bold text-sky-700">4 · Fácil</div>
            <div className="text-sm font-extrabold text-sky-900 mt-0.5">${retention.ratingCounts[4] || 0}</div>
          </div>
        </div>

        <div className="space-y-2 pt-1">
          <div className="text-xs font-bold text-slate-700">Desempenho por turno do dia</div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            ${shiftBreakdown.map(
              (s) => jsx`<div
                key=${s.id}
                className="rounded-xl border border-slate-200 px-3 py-2 flex items-center justify-between">
                <span className="font-semibold text-slate-700">${s.label}</span>
                <span className="font-extrabold text-indigo-700">
                  ${s.total > 0 ? `${s.accuracyPct}% (${s.total})` : '—'}
                </span>
              </div>`,
            )}
          </div>
        </div>
      </section>

      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4 flex flex-col justify-between">
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <${Sparkles} className="w-5 h-5 text-violet-600" />
              <h2 className="text-base font-bold text-slate-900">
                Distribuição de Intervalos FSRS
              </h2>
            </div>
            <span className="text-xs font-semibold text-slate-500">
              Média: ${intervals.averageDays}d · Máx: ${intervals.maxDays}d
            </span>
          </div>

          <div className="space-y-2">
            ${intervals.buckets.map((b) => {
              const pct = Math.round((b.count / maxIntervalBucket) * 100);
              return jsx`<div key=${b.label} className="flex items-center gap-3 text-xs">
                <span className="w-14 font-bold text-slate-600 shrink-0">${b.label}</span>
                <div className="flex-1 h-2.5 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    style=${{ width: `${b.count > 0 ? Math.max(5, pct) : 0}%` }}
                    className="h-full rounded-full bg-indigo-600" />
                </div>
                <span className="w-10 font-extrabold text-slate-700 tabular-nums">${b.count}</span>
              </div>`;
            })}
          </div>
        </div>

        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-2 mt-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800">
              <${Code2} className="w-4 h-4 text-indigo-600" />
              API Compatível com AnkiConnect v6 (<code>/api/ankiconnect</code>)
            </div>
            <button
              type="button"
              onClick=${handleTestAnkiConnect}
              className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer">
              Testar API
            </button>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Suporta <code>deckNames</code>, <code>createDeck</code>, <code>addNote</code>, <code>addNotes</code> (incluindo <em>Basic (and reversed card)</em> e <em>Cloze</em> múltiplo), <code>findCards</code> e <code>notesInfo</code>.
          </p>
          ${
            ankiConnectStatus &&
            jsx`<div className="text-xs font-bold text-emerald-700 flex items-center gap-1.5">
              <${CheckCircle2} className="w-3.5 h-3.5" />
              <span>${ankiConnectStatus}</span>
            </div>`
          }
        </div>
      </section>
    </div>
  </div>`;
}

registerOnAG({ StatsView });
export { StatsView };
