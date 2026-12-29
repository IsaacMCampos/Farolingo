/**
 * ============================================================================
 * FAROLINGO — Busca Global (`Ctrl+K`) com Filtros Inteligentes e Ações em Lote
 * Arquivo: js/components/global-search-modal.js
 * ============================================================================
 *
 * Permite encontrar qualquer cartão em segundos usando filtros práticos
 * (Com mais erros, Agendados, Sem dicas, Com imagem, Recentes) e aplicar
 * edições em lote (mover de baralho, trazer para hoje, adicionar tag, pausar ou excluir).
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { ANKI_FLAGS, getFlagMeta } from '../core/anki-power-features.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { formatFolderBreadcrumb } from '../utils/deck-tree.js';
import { CardEditorModal } from './card-editor-modal.js';
import { CardPreviewModal } from './card-preview-modal.js';
import { ModalPortal } from './modal-portal.js';
import { RichMathText } from './rich-math-text.js';

const {
  Check,
  Eye,
  EyeOff,
  FolderInput,
  ListChecks,
  PauseCircle,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} = Icons;
const { useEffect, useState } = React;

const FILTER_OPTIONS = [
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

const ANKI_SYNTAX_CHIPS = [
  { token: 'is:due', label: 'is:due (hoje)' },
  { token: 'prop:ivl>=21', label: 'prop:ivl>=21 (maduros)' },
  { token: 'prop:lapses>=2', label: 'prop:lapses>=2' },
  { token: 'rated:7:1', label: 'rated:7:1 (errei 7d)' },
  { token: 'flag:any', label: 'flag:any' },
  { token: '-is:suspended', label: '-is:suspended' },
];

export function GlobalSearchModal({ decks = [], onClose, onRefresh, onStartFilteredSession }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [cards, setCards] = useState([]);
  const [totalFound, setTotalFound] = useState(0);
  const [loading, setLoading] = useState(false);

  // Seleção em lote
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [targetDeckId, setTargetDeckId] = useState(decks[0]?.id || '');
  const [tagInput, setTagInput] = useState('');
  const [batchNotice, setBatchNotice] = useState('');
  const [editingCard, setEditingCard] = useState(null);
  const [previewCard, setPreviewCard] = useState(null);

  async function runSearch(currentQuery = query, currentFilter = filter, signal = undefined) {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (currentQuery.trim()) params.set('q', currentQuery.trim());
      if (currentFilter !== 'all') params.set('filter', currentFilter);
      const res = await fetch(`/api/cards/search?${params.toString()}`, signal ? { signal } : undefined);
      if (signal?.aborted) return;
      const data = await res.json();
      if (signal?.aborted) return;
      setCards(data.cards || []);
      setTotalFound(data.totalFound || 0);
    } catch (err) {
      if (err?.name === 'AbortError') return;
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = setTimeout(() => {
      runSearch(query, filter, controller?.signal);
    }, 220);
    return () => {
      clearTimeout(t);
      controller?.abort();
    };
  }, [query, filter]);

  function toggleSelect(id) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleSelectAllVisible() {
    if (selectedIds.length === cards.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(cards.map((c) => c.id));
    }
  }

  async function executeBatch(action, extra = {}) {
    if (selectedIds.length === 0) return;
    const res = await fetch('/api/cards/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, cardIds: selectedIds, ...extra }),
    });
    const data = await res.json();
    scheduleBackgroundCloudPush();
    setBatchNotice(`${data.affected || 0} cartões atualizados.`);
    setSelectedIds([]);
    setTimeout(() => setBatchNotice(''), 3000);
    await runSearch(query, filter);
    await onRefresh?.();
  }

  return jsx`<${ModalPortal} onClose=${onClose} align="top">
    <div className="ag-modal-dialog max-w-3xl overflow-hidden flex flex-col animate-pop">
      <div className="p-4 sm:p-5 border-b border-slate-200 space-y-3">
        <div className="flex items-center gap-2.5">
          <${Search} className="w-5 h-5 text-slate-400 shrink-0" />
          <input
            type="text"
            autoFocus
            value=${query}
            onChange=${(e) => setQuery(e.target.value)}
            placeholder='Texto ou sintaxe Anki: deck:"[Matemática]*" prop:ivl>=21 -is:suspended'
            className="flex-1 text-sm sm:text-base font-medium text-slate-900 bg-transparent focus:outline-none" />
          ${
            cards.length > 0 &&
            onStartFilteredSession &&
            jsx`<button
              type="button"
              onClick=${() => {
                const targetIds =
                  batchMode && selectedIds.length > 0
                    ? selectedIds
                    : cards.slice(0, 60).map((c) => c.id);
                onStartFilteredSession({ cardIds: targetIds, query });
                onClose?.();
              }}
              title="Criar sessão filtrada estilo Filtered Deck do Anki com estes cartões"
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0">
              <${Play} className="w-3.5 h-3.5 fill-current" />
              Estudar (${batchMode && selectedIds.length > 0 ? selectedIds.length : Math.min(60, cards.length)})
            </button>`
          }
          <button
            type="button"
            onClick=${() => {
              setBatchMode((v) => !v);
              setSelectedIds([]);
            }}
            className=${`px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition ${
              batchMode
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}>
            <${ListChecks} className="w-3.5 h-3.5" />
            Selecionar vários
          </button>
          <button
            type="button"
            onClick=${onClose}
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 cursor-pointer">
            <${X} className="w-5 h-5" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          ${FILTER_OPTIONS.map(
            (opt) => jsx`<button
              key=${opt.id}
              type="button"
              onClick=${() => setFilter(opt.id)}
              className=${`px-3 py-1 rounded-full text-xs font-semibold cursor-pointer transition ${
                filter === opt.id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-600'
              }`}>
              ${opt.label}
            </button>`,
          )}
          <span className="ml-auto text-[11px] font-semibold text-slate-400">
            ${loading ? 'Buscando...' : `${totalFound} encontrados`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold text-slate-400">Anki Query:</span>
          ${ANKI_SYNTAX_CHIPS.map(
            (ch) => jsx`<button
              key=${ch.token}
              type="button"
              onClick=${() =>
                setQuery((prev) =>
                  prev.includes(ch.token)
                    ? prev.replace(ch.token, '').replace(/\s+/g, ' ').trim()
                    : `${prev} ${ch.token}`.trim(),
                )}
              className=${`px-2 py-0.5 rounded-lg border text-[11px] font-mono font-semibold cursor-pointer ${
                query.includes(ch.token)
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-800'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}>
              ${ch.label}
            </button>`,
          )}
        </div>

        ${
          batchMode &&
          jsx`<div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick=${toggleSelectAllVisible}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer">
                  ${selectedIds.length === cards.length && cards.length > 0 ? 'Desmarcar todos' : 'Marcar visíveis'}
                </button>
                <span className="font-bold text-indigo-700">${selectedIds.length} selecionados</span>
              </div>
              ${batchNotice && jsx`<span className="text-emerald-700 font-bold">${batchNotice}</span>`}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled=${selectedIds.length === 0}
                onClick=${() => executeBatch('release_today')}
                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                <${Play} className="w-3 h-3" />
                Trazer para hoje
              </button>

              <button
                type="button"
                disabled=${selectedIds.length === 0}
                onClick=${() => executeBatch('suspend')}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                <${PauseCircle} className="w-3.5 h-3.5" />
                Pausar
              </button>

              <button
                type="button"
                disabled=${selectedIds.length === 0}
                onClick=${() => executeBatch('unsuspend')}
                className="px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                <${Play} className="w-3 h-3" />
                Retomar
              </button>

              ${
                decks.length > 0 &&
                jsx`<div className="inline-flex items-center gap-1">
                  <select
                    value=${targetDeckId}
                    onChange=${(e) => setTargetDeckId(e.target.value)}
                    className="px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 max-w-[170px]">
                    ${decks.map(
                      (d) => jsx`<option key=${d.id} value=${d.id}>${formatFolderBreadcrumb(d.title)}</option>`,
                    )}
                  </select>
                  <button
                    type="button"
                    disabled=${selectedIds.length === 0 || !targetDeckId}
                    onClick=${() => executeBatch('move', { targetDeckId: Number(targetDeckId) })}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                    <${FolderInput} className="w-3.5 h-3.5" />
                    Mover
                  </button>
                </div>`
              }

              <div className="inline-flex items-center gap-1">
                <input
                  type="text"
                  value=${tagInput}
                  onChange=${(e) => setTagInput(e.target.value)}
                  placeholder="Nova tag..."
                  className="w-24 px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs" />
                <button
                  type="button"
                  disabled=${selectedIds.length === 0 || !tagInput.trim()}
                  onClick=${() => {
                    executeBatch('add_tag', { tag: tagInput.trim() });
                    setTagInput('');
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                  <${Tag} className="w-3 h-3" />
                  Tag
                </button>
              </div>

              <button
                type="button"
                disabled=${selectedIds.length === 0}
                onClick=${() => executeBatch('bury')}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                <${EyeOff} className="w-3.5 h-3.5" />
                Ocultar hoje
              </button>

              <button
                type="button"
                disabled=${selectedIds.length === 0}
                onClick=${() => executeBatch('unbury')}
                className="px-2.5 py-1.5 rounded-lg border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                <${Eye} className="w-3.5 h-3.5" />
                Desocultar
              </button>

              <button
                type="button"
                disabled=${selectedIds.length === 0}
                onClick=${() => executeBatch('create_reverse')}
                className="px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                <${RefreshCw} className="w-3.5 h-3.5" />
                Gerar reversos
              </button>

              <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-300 bg-white">
                ${ANKI_FLAGS.slice(0, 5).map(
                  (fm) => jsx`<button
                    key=${fm.id}
                    type="button"
                    disabled=${selectedIds.length === 0}
                    title=${fm.label}
                    onClick=${() => executeBatch('set_flag', { flag: fm.id })}
                    className="w-4 h-4 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-40">
                    <span className=${`w-3 h-3 rounded-full ${fm.dotBg}`} />
                  </button>`,
                )}
              </div>

              <button
                type="button"
                disabled=${selectedIds.length === 0}
                onClick=${() => executeBatch('delete')}
                className="ml-auto px-2.5 py-1.5 rounded-lg text-rose-600 hover:bg-rose-50 text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                <${Trash2} className="w-3.5 h-3.5" />
                Excluir
              </button>
            </div>
          </div>`
        }
      </div>

      <div className="max-h-[62vh] overflow-y-auto divide-y divide-slate-100">
        ${
          cards.length === 0 && !loading
            ? jsx`<div className="p-10 text-center text-sm text-slate-500">
                Nenhum cartão encontrado com este filtro.
              </div>`
            : cards.map((c) => {
                const checked = selectedIds.includes(c.id);
                return jsx`<div
                  key=${c.id}
                  onClick=${() => (batchMode ? toggleSelect(c.id) : setPreviewCard(c))}
                  className=${`px-4 sm:px-5 py-3.5 flex items-start justify-between gap-3 hover:bg-slate-50 cursor-pointer transition ${
                    checked ? 'bg-indigo-50/40' : ''
                  }`}>
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    ${
                      batchMode &&
                      jsx`<div
                        className=${`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                          checked ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 bg-white'
                        }`}>
                        ${checked && jsx`<${Check} className="w-3.5 h-3.5" />`}
                      </div>`
                    }
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                        ${
                          Number(c.flag || 0) > 0 &&
                          jsx`<span className=${`w-2.5 h-2.5 rounded-full inline-block ${getFlagMeta(c.flag).dotBg}`} title=${getFlagMeta(c.flag).label} />`
                        }
                        <span>${formatFolderBreadcrumb(c.deck_title)}</span>
                        ${c.is_reversed_sibling && jsx`<span className="text-indigo-600">· Reverso</span>`}
                        ${c.buried_today && jsx`<span className="text-slate-500">· Oculto hoje</span>`}
                        ${c.lapses >= 2 && jsx`<span className="text-rose-600">· ${c.lapses} erros</span>`}
                        ${c.suspended && jsx`<span className="text-amber-600">· Pausado</span>`}
                      </div>
                      <div className="text-sm font-bold text-slate-900 truncate">
                        <${RichMathText} text=${c.front} />
                      </div>
                      <div className="text-xs text-slate-500 line-clamp-1">
                        <${RichMathText} text=${c.back} />
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      title="Visualizar cartão completo"
                      onClick=${(e) => {
                        e.stopPropagation();
                        setPreviewCard(c);
                      }}
                      className="p-2 rounded-lg hover:bg-emerald-100 text-emerald-700 cursor-pointer">
                      <${Eye} className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      title="Editar cartão"
                      onClick=${(e) => {
                        e.stopPropagation();
                        setEditingCard(c);
                      }}
                      className="p-2 rounded-lg hover:bg-slate-200/60 text-slate-400 hover:text-slate-700 cursor-pointer">
                      <${Pencil} className="w-4 h-4" />
                    </button>
                  </div>
                </div>`;
              })
        }
      </div>
    </div>

    ${
      previewCard &&
      jsx`<${CardPreviewModal}
        card=${previewCard}
        cards=${cards}
        deckTitle=${previewCard.deck_title || ''}
        onClose=${() => setPreviewCard(null)}
        onEditCard=${(c) => {
          setPreviewCard(null);
          setEditingCard(c);
        }} />`
    }

    ${
      editingCard &&
      jsx`<${CardEditorModal}
        card=${editingCard}
        decks=${decks}
        onClose=${() => setEditingCard(null)}
        onSaved=${async () => {
          setEditingCard(null);
          await runSearch(query, filter);
          await onRefresh?.();
        }} />`
    }
  </${ModalPortal}>`;
}

registerOnAG({ GlobalSearchModal });
