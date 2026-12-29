/**
 * ============================================================================
 * FAROLINGO — Modal de Meta "Data de Prova" (Plano Regressivo)
 * Arquivo: js/components/exam-date-modal.js
 * ============================================================================
 *
 * Permite escolher uma data de prova para qualquer pasta ou baralho e calcula
 * na hora quantos cartões por dia garantem estudar e revisar tudo 2x a tempo.
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { buildExamPlanKey, evaluateExamPlan } from '../core/exam-planner.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { ModalPortal } from './modal-portal.js';

const { CalendarDays, Check, Trash2, X } = Icons;
const { useEffect, useMemo, useState } = React;

function defaultDatePlusDays(days = 14) {
  const d = new Date(Date.now() + days * 86_400_000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function ExamDateModal({
  target, // { scopeType: 'deck' | 'folder', deckId?, folderPath?, title }
  existingPlan,
  decks = [],
  cards = [],
  onClose,
  onSaved,
}) {
  const [label, setLabel] = useState(existingPlan?.label || `Prova · ${target?.title || 'Matéria'}`);
  const [examDateIso, setExamDateIso] = useState(
    existingPlan?.examDateIso || defaultDatePlusDays(14),
  );
  const [saving, setSaving] = useState(false);
  const [fetchedCards, setFetchedCards] = useState([]);

  useEffect(() => {
    if (Array.isArray(cards) && cards.length > 0) {
      setFetchedCards(cards);
      return undefined;
    }
    if (!target) return undefined;
    let cancelled = false;
    (async () => {
      try {
        if (target.scopeType === 'deck' && target.deckId) {
          const res = await fetch(`/api/decks/${target.deckId}/cards`);
          if (res.ok) {
            const json = await res.json();
            if (!cancelled && Array.isArray(json.cards)) {
              setFetchedCards(json.cards);
            }
          }
        } else if (target.scopeType === 'folder' && target.folderPath) {
          const res = await fetch('/api/cards/search?limit=5000');
          if (res.ok) {
            const json = await res.json();
            if (!cancelled && Array.isArray(json.cards)) {
              setFetchedCards(json.cards);
            }
          }
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [target, cards]);

  const effectiveCards = cards && cards.length > 0 ? cards : fetchedCards;

  const preview = useMemo(() => {
    if (!examDateIso || !target) return null;
    const draftPlan = {
      key: buildExamPlanKey(target.scopeType, target.scopeType === 'folder' ? target.folderPath : target.deckId),
      scopeType: target.scopeType,
      deckId: target.deckId,
      folderPath: target.folderPath,
      label,
      examDateIso,
    };
    return evaluateExamPlan(draftPlan, effectiveCards, decks, Date.now());
  }, [examDateIso, label, target, effectiveCards, decks]);

  async function handleSave(e) {
    e.preventDefault();
    if (!examDateIso) return;
    setSaving(true);
    try {
      await fetch('/api/exam-plan/set', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scopeType: target.scopeType,
          deckId: target.deckId,
          folderPath: target.folderPath,
          label: label.trim() || `Prova · ${target.title}`,
          examDateIso,
          applySchedule: true,
        }),
      });
      scheduleBackgroundCloudPush();
      await onSaved?.();
      onClose?.();
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove() {
    setSaving(true);
    try {
      await fetch('/api/exam-plan/set', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scopeType: target.scopeType,
          deckId: target.deckId,
          folderPath: target.folderPath,
          examDateIso: '',
        }),
      });
      scheduleBackgroundCloudPush();
      await onSaved?.();
      onClose?.();
    } finally {
      setSaving(false);
    }
  }

  return jsx`<${ModalPortal}
    onClose=${saving ? undefined : onClose}
    closeOnBackdrop=${!saving}
    closeOnEscape=${!saving}>
    <form
      onSubmit=${handleSave}
      className="ag-modal-dialog max-w-md p-6 space-y-4 overflow-y-auto animate-pop">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <${CalendarDays} className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-slate-900 text-base">Definir data de prova</h3>
            <p className="text-xs text-slate-500">${target?.title}</p>
          </div>
        </div>
        <button
          type="button"
          onClick=${onClose}
          className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 cursor-pointer">
          <${X} className="w-5 h-5" />
        </button>
      </div>

      <div className="space-y-3">
        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">Nome da prova</label>
          <input
            type="text"
            value=${label}
            onChange=${(e) => setLabel(e.target.value)}
            placeholder="Ex.: Prova de Anatomia"
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-medium focus:border-indigo-500 focus:outline-none" />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">Data do exame</label>
          <input
            type="date"
            value=${examDateIso}
            onChange=${(e) => setExamDateIso(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-medium focus:border-indigo-500 focus:outline-none" />
        </div>
      </div>

      ${
        preview &&
        jsx`<div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-1">
          <div className="flex items-center justify-between text-xs font-bold text-slate-800">
            <span>
              ${preview.daysUntilExam <= 0 ? 'Data selecionada' : `Faltam ${preview.daysUntilExam} ${preview.daysUntilExam === 1 ? 'dia' : 'dias'}`}
            </span>
            <span className="text-indigo-600">${preview.statusLabel}</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            ${preview.summaryText} O plano agenda automaticamente os cartões para revisar tudo pelo menos 2 vezes antes da data.
          </p>
        </div>`
      }

      <div className="flex items-center justify-between gap-2 pt-1">
        ${
          existingPlan
            ? jsx`<button
                type="button"
                disabled=${saving}
                onClick=${handleRemove}
                className="px-3 py-2.5 rounded-xl text-rose-600 hover:bg-rose-50 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                <${Trash2} className="w-3.5 h-3.5" />
                Remover data
              </button>`
            : jsx`<span />`
        }

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick=${onClose}
            className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer">
            Cancelar
          </button>
          <button
            type="submit"
            disabled=${saving || !examDateIso}
            className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
            <${Check} className="w-4 h-4" />
            ${saving ? 'Salvando...' : 'Ativar plano'}
          </button>
        </div>
      </div>
    </form>
  </${ModalPortal}>`;
}

registerOnAG({ ExamDateModal });
