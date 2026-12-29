import { Icons, React, jsx, registerOnAG } from '../env.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';

/**
 * ============================================================================
 * FAROLINGO — Painel de Redistribuição de Estudos e Revisões
 * Arquivo: js/components/workload-panel.js
 * ============================================================================
 *
 * Exibe um controle simples e humano para equilibrar o volume diário quando
 * há muitos baralhos ou revisões acumuladas no mesmo dia.
 */
const { useState } = React;
const { CalendarDays, CheckCircle2, RotateCcw, SlidersHorizontal, X } = Icons;
const DAILY_LIMIT_PRESETS = [20, 35, 50, 80];

function WorkloadBalancerPanel({ workload, forceOpen = false, onCloseForceOpen, onUpdated }) {
  const [busy, setBusy] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState('');
  const [showSettings, setShowSettings] = useState(false);

  if (!workload) return null;

  const {
    dailyLimit,
    autoPaceEnabled,
    availableTodayCount,
    movableCount,
    keepTodayCount,
    isOverloaded,
    suggestedPlans = [],
    canUndo,
    lastRedistribution,
  } = workload;

  const shouldRenderFullCard = isOverloaded || forceOpen;

  // Se não há sobrecarga nem painel aberto, mostra apenas um aviso discreto caso exista ação recente para desfazer
  if (!shouldRenderFullCard && !feedbackMsg && !canUndo) {
    return null;
  }

  async function handleRedistribute(days) {
    setBusy(true);
    setFeedbackMsg('');
    try {
      const res = await fetch('/api/workload/redistribute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days, keepToday: keepTodayCount }),
      });
      const json = await res.json();
      scheduleBackgroundCloudPush();
      if (json.movedCount > 0) {
        setFeedbackMsg(
          `Pronto: ${json.movedCount} cartões foram distribuídos nos próximos ${json.days} dias. Ficaram ${json.keptTodayCount} para hoje.`,
        );
      } else {
        setFeedbackMsg('Sua carga de hoje já está dentro do limite confortável.');
      }
      onCloseForceOpen?.();
      await onUpdated?.();
    } finally {
      setBusy(false);
    }
  }

  async function handleUndo() {
    setBusy(true);
    setFeedbackMsg('');
    try {
      const res = await fetch('/api/workload/undo', { method: 'POST' });
      const json = await res.json();
      scheduleBackgroundCloudPush();
      if (json.restoredCount > 0) {
        setFeedbackMsg(`Distribuição desfeita (${json.restoredCount} cartões voltaram para hoje).`);
      }
      await onUpdated?.();
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateBudget(patch) {
    setBusy(true);
    try {
      await fetch('/api/workload/budget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      scheduleBackgroundCloudPush();
      await onUpdated?.();
    } finally {
      setBusy(false);
    }
  }

  // Faixa compacta quando a distribuição já foi aplicada e a fila já está equilibrada
  if (!shouldRenderFullCard) {
    return jsx`<div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-emerald-900">
      <div className="flex items-center gap-2 font-semibold">
        <${CheckCircle2} className="w-4 h-4 text-emerald-600 shrink-0" />
        <span>
          ${
            feedbackMsg ||
            `Carga equilibrada: ${lastRedistribution?.movedCount || 0} cartões distribuídos nos próximos ${lastRedistribution?.days || 5} dias.`
          }
        </span>
      </div>
      ${
        canUndo &&
        jsx`<button
          type="button"
          disabled=${busy}
          onClick=${handleUndo}
          className="px-3 py-1.5 rounded-xl bg-white border border-emerald-300 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer hover:bg-emerald-100 disabled:opacity-50">
          <${RotateCcw} className="w-3.5 h-3.5" />
          Desfazer distribuição
        </button>`
      }
    </div>`;
  }

  return jsx`<section className="rounded-2xl bg-amber-50/80 border border-amber-200 p-5 space-y-4">
    <div className="flex items-start justify-between gap-3">
      <div className="flex items-start gap-3">
        <div className="p-2.5 rounded-xl bg-amber-100 text-amber-800 shrink-0 mt-0.5">
          <${CalendarDays} className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-bold text-slate-900">
            ${isOverloaded ? 'Muitos cartões acumulados hoje' : 'Distribuir estudos na semana'}
          </h2>
          <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">
            ${
              movableCount > 0
                ? jsx`Você tem <strong>${availableTodayCount} cartões</strong> na fila hoje. Para memorizar melhor sem cansaço, mantenha os <strong>${keepTodayCount} mais importantes hoje</strong> (priorizando os que têm menor fixação e os baralhos maiores) e divida os outros <strong>${movableCount}</strong> nos próximos dias.`
                : jsx`Hoje há <strong>${availableTodayCount} cartões</strong> na fila, dentro do seu limite confortável de <strong>${dailyLimit} por dia</strong>. Você pode ajustar esse limite abaixo se quiser dividir ainda mais.`
            }
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick=${() => setShowSettings((v) => !v)}
          title="Ajustar limite diário de cartões"
          className="px-2.5 py-1.5 rounded-xl bg-white border border-amber-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer">
          <${SlidersHorizontal} className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Limite (${dailyLimit}/dia)</span>
        </button>
        ${
          forceOpen &&
          !isOverloaded &&
          jsx`<button
            type="button"
            onClick=${onCloseForceOpen}
            aria-label="Fechar"
            className="p-1.5 rounded-lg hover:bg-amber-100 text-slate-500 cursor-pointer">
            <${X} className="w-4 h-4" />
          </button>`
        }
      </div>
    </div>

    ${
      feedbackMsg &&
      jsx`<div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-semibold text-emerald-900 flex items-center gap-2">
        <${CheckCircle2} className="w-4 h-4 text-emerald-600 shrink-0" />
        <span>${feedbackMsg}</span>
      </div>`
    }

    ${
      movableCount > 0 &&
      jsx`<div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        ${suggestedPlans.map(
          (plan) => jsx`<button
            key=${plan.days}
            type="button"
            disabled=${busy}
            onClick=${() => handleRedistribute(plan.days)}
            className="p-3 rounded-xl bg-white border border-amber-300 hover:border-indigo-400 hover:bg-indigo-50/40 text-left transition cursor-pointer disabled:opacity-50">
            <div className="text-xs sm:text-sm font-bold text-slate-900">
              Dividir em ${plan.days} dias
            </div>
            <div className="text-xs text-slate-600 mt-0.5">
              +${plan.avgPerDay} ${plan.avgPerDay === 1 ? 'cartão/dia' : 'cartões/dia'}
            </div>
          </button>`,
        )}
      </div>`
    }

    ${
      showSettings &&
      jsx`<div className="pt-3 border-t border-amber-200/80 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-700">
            Quantos cartões por dia ficam confortáveis para você?
          </span>
          <div className="flex flex-wrap gap-1.5">
            ${DAILY_LIMIT_PRESETS.map(
              (preset) => jsx`<button
                key=${preset}
                type="button"
                disabled=${busy}
                onClick=${() => handleUpdateBudget({ dailyCardLimit: preset })}
                className=${`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border transition ${dailyLimit === preset ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}`}>
                ${preset}/dia
              </button>`,
            )}
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 text-xs text-slate-700 cursor-pointer">
          <span>
            Limitar cada sessão ao ritmo diário para evitar sessões longas demais
          </span>
          <input
            type="checkbox"
            checked=${autoPaceEnabled}
            onChange=${(e) => handleUpdateBudget({ autoPaceWorkload: e.target.checked })}
            className="w-4 h-4 accent-indigo-600 rounded" />
        </label>
      </div>`
    }

    ${
      canUndo &&
      jsx`<div className="flex justify-end">
        <button
          type="button"
          disabled=${busy}
          onClick=${handleUndo}
          className="text-xs font-semibold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer">
          <${RotateCcw} className="w-3.5 h-3.5" />
          Desfazer última distribuição
        </button>
      </div>`
    }
  </section>`;
}

registerOnAG({ WorkloadBalancerPanel });
export { WorkloadBalancerPanel };
