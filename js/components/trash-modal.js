/**
 * ============================================================================
 * FAROLINGO — Modal de Lixeira com Restauração em 1 Clique e Esvaziar no Topo
 * Arquivo: js/components/trash-modal.js
 * ============================================================================
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { CLOUD_PULLED_EVENT, scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { pushToast } from '../services/diagnostics.js';
import { formatFolderBreadcrumb } from '../utils/deck-tree.js';
import { renderInlineDeckIcon } from './deck-icon-picker-modal.js';
import { ModalPortal } from './modal-portal.js';

const { useCallback, useEffect, useState } = React;
const { CheckCircle2, RotateCcw, Trash2, X } = Icons;

function formatDeletedDate(ms) {
  if (!ms) return '';
  return new Date(Number(ms)).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function TrashModal({ onClose, onRestored }) {
  const [data, setData] = useState({
    summary: { totalItems: 0 },
    decks: [],
    cards: [],
    materials: [],
  });
  const [loading, setLoading] = useState(true);
  const [emptying, setEmptying] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [confirmItemKey, setConfirmItemKey] = useState(null);

  const loadTrash = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/trash');
      const json = await res.json();
      setData(json);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTrash();
    function handleExternalSync() {
      loadTrash();
    }
    window.addEventListener(CLOUD_PULLED_EVENT, handleExternalSync);
    return () => window.removeEventListener(CLOUD_PULLED_EVENT, handleExternalSync);
  }, [loadTrash]);

  async function handleDeleteSingleItem(payload, label = 'Item') {
    const res = await fetch('/api/trash/delete-item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setConfirmItemKey(null);
      setNotice(`${label} excluído permanentemente.`);
      scheduleBackgroundCloudPush('trash-purge-item');
      await loadTrash();
      await onRestored?.();
    }
  }

  async function handleRestoreDeck(trashId, title) {
    const res = await fetch('/api/trash/restore-deck', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashId }),
    });
    if (res.ok) {
      setNotice(`Baralho "${formatFolderBreadcrumb(title)}" restaurado!`);
      scheduleBackgroundCloudPush();
      await loadTrash();
      await onRestored?.();
    }
  }

  async function handleRestoreCard(trashCardId) {
    const res = await fetch('/api/trash/restore-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashCardId }),
    });
    if (res.ok) {
      setNotice('Cartão restaurado para seu baralho!');
      scheduleBackgroundCloudPush();
      await loadTrash();
      await onRestored?.();
    }
  }

  async function handleRestoreMaterial(trashMaterialId, title) {
    const res = await fetch('/api/trash/restore-material', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashMaterialId }),
    });
    if (res.ok) {
      setNotice(`Material "${title}" restaurado!`);
      scheduleBackgroundCloudPush();
      await loadTrash();
      await onRestored?.();
    }
  }

  async function handleEmptyAll() {
    if (emptying) return;
    setEmptying(true);
    try {
      const res = await fetch('/api/trash/empty', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setConfirmEmpty(false);
        setData({ summary: { totalItems: 0 }, decks: [], cards: [], materials: [] });
        setNotice('Lixeira esvaziada permanentemente.');
        pushToast({
          tone: 'success',
          message: 'Lixeira esvaziada com sucesso.',
          durationMs: 4500,
        });
        scheduleBackgroundCloudPush('trash-empty-all');
        await loadTrash();
        await onRestored?.();
      }
    } finally {
      setEmptying(false);
    }
  }

  const total = Number(data?.summary?.totalItems || 0);

  return jsx`<${ModalPortal} onClose=${emptying ? undefined : onClose}>
    <div className="ag-modal ag-modal-dialog max-w-xl overflow-hidden flex flex-col animate-pop">
      <div className="px-5 sm:px-6 py-4 border-b border-slate-200 bg-slate-50 shrink-0 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 text-slate-700 flex items-center justify-center shrink-0">
              <${Trash2} className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg font-bold text-slate-900">Lixeira</h2>
                ${
                  total > 0 &&
                  jsx`<span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 text-xs font-bold tabular-nums">
                    ${total} ${total === 1 ? 'item' : 'itens'}
                  </span>`
                }
              </div>
              <p className="text-xs text-slate-500">
                Restaure baralhos, cartões ou materiais excluídos com 1 clique (guardados por 60 dias).
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            ${
              total > 0 &&
              !confirmEmpty &&
              jsx`<button
                type="button"
                disabled=${emptying}
                onClick=${() => setConfirmEmpty(true)}
                className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                <${Trash2} className="w-3.5 h-3.5" />
                <span>Esvaziar lixeira</span>
              </button>`
            }
            <button
              type="button"
              onClick=${onClose}
              disabled=${emptying}
              aria-label="Fechar"
              className="p-2 rounded-lg hover:bg-slate-200 text-slate-500 cursor-pointer shrink-0">
              <${X} className="w-5 h-5" />
            </button>
          </div>
        </div>

        ${
          total > 0 &&
          confirmEmpty &&
          jsx`<div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex flex-wrap items-center justify-between gap-2.5">
            <span className="text-xs text-rose-800 font-semibold">
              Apagar definitivamente todos os ${total} itens da lixeira?
            </span>
            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                disabled=${emptying}
                onClick=${() => setConfirmEmpty(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer">
                Cancelar
              </button>
              <button
                type="button"
                disabled=${emptying}
                onClick=${handleEmptyAll}
                className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer">
                ${emptying ? 'Esvaziando...' : 'Sim, esvaziar tudo'}
              </button>
            </div>
          </div>`
        }
      </div>

      <div className="p-5 sm:p-6 space-y-4 overflow-y-auto flex-1">
        ${
          notice &&
          jsx`<div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold flex items-center gap-2">
            <${CheckCircle2} className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>${notice}</span>
          </div>`
        }

        ${
          loading
            ? jsx`<div className="py-8 text-center text-xs font-medium text-slate-500">Carregando lixeira...</div>`
            : total === 0
              ? jsx`<div className="py-10 text-center space-y-1.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-sm font-bold text-slate-800">A lixeira está vazia</div>
                  <p className="text-xs text-slate-500">
                    Qualquer baralho ou cartão apagado aparecerá aqui caso precise recuperá-lo.
                  </p>
                </div>`
              : jsx`<div className="space-y-4">
                  ${
                    data.decks?.length > 0 &&
                    jsx`<div className="space-y-2">
                      <div className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                        Baralhos excluídos (${data.decks.length})
                      </div>
                      <div className="space-y-2">
                        ${data.decks.map(
                          (d) => jsx`<div
                            key=${d.trash_id}
                            className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="font-bold text-xs sm:text-sm text-slate-900 truncate flex items-center gap-1.5">
                                ${renderInlineDeckIcon(d.icon)}
                                <span className="truncate">${formatFolderBreadcrumb(d.title)}</span>
                              </div>
                              <div className="text-[11px] text-slate-500">
                                ${d.cardsCount} ${d.cardsCount === 1 ? 'cartão' : 'cartões'} · excluído em ${formatDeletedDate(d.deleted_at_ms)}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              ${
                                confirmItemKey === `deck:${d.trash_id}`
                                  ? jsx`<${React.Fragment}>
                                      <button
                                        type="button"
                                        onClick=${() => handleDeleteSingleItem({ trashId: d.trash_id }, `Baralho "${formatFolderBreadcrumb(d.title)}"`)}
                                        className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer">
                                        Confirmar
                                      </button>
                                      <button
                                        type="button"
                                        onClick=${() => setConfirmItemKey(null)}
                                        className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 cursor-pointer">
                                        Cancelar
                                      </button>
                                    <//>`
                                  : jsx`<${React.Fragment}>
                                      <button
                                        type="button"
                                        onClick=${() => handleRestoreDeck(d.trash_id, d.title)}
                                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                                        <${RotateCcw} className="w-3.5 h-3.5" />
                                        Restaurar
                                      </button>
                                      <button
                                        type="button"
                                        title="Excluir este baralho permanentemente"
                                        onClick=${() => setConfirmItemKey(`deck:${d.trash_id}`)}
                                        className="p-1.5 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 cursor-pointer">
                                        <${Trash2} className="w-3.5 h-3.5" />
                                      </button>
                                    <//>`
                              }
                            </div>
                          </div>`,
                        )}
                      </div>
                    </div>`
                  }

                  ${
                    data.cards?.length > 0 &&
                    jsx`<div className="space-y-2">
                      <div className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                        Cartões avulsos (${data.cards.length})
                      </div>
                      <div className="space-y-2 max-h-60 overflow-y-auto">
                        ${data.cards.map(
                          (c) => jsx`<div
                            key=${c.trash_card_id}
                            className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="font-semibold text-xs text-slate-900 truncate">${c.front}</div>
                              <div className="text-[11px] text-slate-500 truncate">
                                ${formatFolderBreadcrumb(c.original_deck_title)} · ${formatDeletedDate(c.deleted_at_ms)}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              ${
                                confirmItemKey === `card:${c.trash_card_id}`
                                  ? jsx`<${React.Fragment}>
                                      <button
                                        type="button"
                                        onClick=${() => handleDeleteSingleItem({ trashCardId: c.trash_card_id }, 'Cartão')}
                                        className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer">
                                        Confirmar
                                      </button>
                                      <button
                                        type="button"
                                        onClick=${() => setConfirmItemKey(null)}
                                        className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 cursor-pointer">
                                        Cancelar
                                      </button>
                                    <//>`
                                  : jsx`<${React.Fragment}>
                                      <button
                                        type="button"
                                        onClick=${() => handleRestoreCard(c.trash_card_id)}
                                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                                        <${RotateCcw} className="w-3.5 h-3.5" />
                                        Restaurar
                                      </button>
                                      <button
                                        type="button"
                                        title="Excluir este cartão permanentemente"
                                        onClick=${() => setConfirmItemKey(`card:${c.trash_card_id}`)}
                                        className="p-1.5 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 cursor-pointer">
                                        <${Trash2} className="w-3.5 h-3.5" />
                                      </button>
                                    <//>`
                              }
                            </div>
                          </div>`,
                        )}
                      </div>
                    </div>`
                  }

                  ${
                    data.materials?.length > 0 &&
                    jsx`<div className="space-y-2">
                      <div className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                        Materiais excluídos (${data.materials.length})
                      </div>
                      <div className="space-y-2 max-h-60 overflow-y-auto">
                        ${data.materials.map(
                          (m) => jsx`<div
                            key=${m.trash_material_id}
                            className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="font-semibold text-xs text-slate-900 truncate">
                                ${m.title}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">
                                ${m.folder ? `${formatFolderBreadcrumb(m.folder)} · ` : ''}${String(m.kind || 'html').toUpperCase()} · ${formatDeletedDate(m.deleted_at_ms)}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              ${
                                confirmItemKey === `mat:${m.trash_material_id}`
                                  ? jsx`<${React.Fragment}>
                                      <button
                                        type="button"
                                        onClick=${() => handleDeleteSingleItem({ trashMaterialId: m.trash_material_id }, `Material "${m.title}"`)}
                                        className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer">
                                        Confirmar
                                      </button>
                                      <button
                                        type="button"
                                        onClick=${() => setConfirmItemKey(null)}
                                        className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 cursor-pointer">
                                        Cancelar
                                      </button>
                                    <//>`
                                  : jsx`<${React.Fragment}>
                                      <button
                                        type="button"
                                        onClick=${() => handleRestoreMaterial(m.trash_material_id, m.title)}
                                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                                        <${RotateCcw} className="w-3.5 h-3.5" />
                                        Restaurar
                                      </button>
                                      <button
                                        type="button"
                                        title="Excluir este material permanentemente"
                                        onClick=${() => setConfirmItemKey(`mat:${m.trash_material_id}`)}
                                        className="p-1.5 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 cursor-pointer">
                                        <${Trash2} className="w-3.5 h-3.5" />
                                      </button>
                                    <//>`
                              }
                            </div>
                          </div>`,
                        )}
                      </div>
                    </div>`
                  }
                </div>`
        }
      </div>
    </div>
  </${ModalPortal}>`;
}

registerOnAG({ TrashModal });
