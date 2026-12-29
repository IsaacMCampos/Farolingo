/**
 * ============================================================================
 * FAROLINGO — Explorador Visual de Pastas para Mover / Criar por Cliques
 * Arquivo: js/components/deck-folder-move-modal.js
 * ============================================================================
 *
 * Substitui a digitação manual de caminhos `Pasta::Subpasta` por uma árvore
 * visual clicável de pastas e subpastas:
 *   - Clique em qualquer pasta para selecioná-la (ou clique em "Mover p/ cá"
 *     para transferir em 1 único clique).
 *   - Clique em "+ Nova subpasta aqui" para criar uma nova pasta dentro da
 *     pasta selecionada sem nunca precisar digitar `::`.
 *   - Também exporta `executeQuickMoveToFolder` para suporte a Arrastar e Soltar.
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import {
  buildDeckHierarchyTree,
  formatFolderBreadcrumb,
  getDeckLeafName,
  getDeckParentFolder,
  normalizeFolderPath,
} from '../utils/deck-tree.js';
import { DeckIconBadge, DeckIconPickerModal } from './deck-icon-picker-modal.js';
import { ModalPortal } from './modal-portal.js';

const { useMemo, useState } = React;
const {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Search,
  X,
} = Icons;

/**
 * Executa a movimentação de um baralho (`scope: 'deck'`) ou pasta inteira (`scope: 'folder'`)
 * para dentro de `targetParentPath` (`''` = nível principal / raiz).
 */
export async function executeQuickMoveToFolder({
  scope,
  deck,
  oldPrefix,
  leafName,
  targetParentPath = '',
  icon,
  iconFit,
  color,
}) {
  const cleanParent = normalizeFolderPath(targetParentPath);
  const cleanLeaf = normalizeFolderPath(
    leafName || (scope === 'folder' ? getDeckLeafName(oldPrefix) : getDeckLeafName(deck?.title)),
  );
  if (!cleanLeaf) {
    return { ok: false, error: 'Nome inválido.' };
  }
  const fullDestination = cleanParent ? `${cleanParent}::${cleanLeaf}` : cleanLeaf;

  if (scope === 'folder' && oldPrefix) {
    const cleanOld = normalizeFolderPath(oldPrefix);
    if (cleanParent === cleanOld || cleanParent.startsWith(`${cleanOld}::`)) {
      return { ok: false, noop: true };
    }
    if (fullDestination === cleanOld) {
      if (icon !== undefined || color !== undefined) {
        const res = await fetch('/api/decks/icon', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scope: 'folder',
            folderPath: cleanOld,
            icon,
            icon_fit: iconFit || 'cover',
            color,
          }),
        });
        const data = await res.json();
        if (!res.ok) return { ok: false, error: data?.error || 'Falha ao atualizar pasta.' };
        scheduleBackgroundCloudPush();
        return { ok: true, destination: fullDestination };
      }
      return { ok: false, noop: true };
    }
    const res = await fetch('/api/decks/move-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        oldPrefix: cleanOld,
        newPrefix: fullDestination,
        icon,
        icon_fit: iconFit || 'cover',
        color,
      }),
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data?.error || 'Falha ao mover pasta.' };
    scheduleBackgroundCloudPush();
    return { ok: true, destination: fullDestination };
  }

  if (deck && deck.id) {
    if (normalizeFolderPath(deck.title) === fullDestination && !icon && !color) {
      return { ok: false, noop: true };
    }
    const res = await fetch(`/api/decks/${deck.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: fullDestination,
        icon: icon !== undefined ? icon : deck.icon || '📚',
        icon_fit: iconFit || deck.icon_fit || 'cover',
        color: color || deck.color || '#6366f1',
      }),
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data?.error || 'Falha ao mover baralho.' };
    scheduleBackgroundCloudPush();
    return { ok: true, destination: fullDestination };
  }

  return { ok: false, error: 'Alvo não encontrado.' };
}

/**
 * Retorna os prefixos ancestrais (`['Matemática', 'Matemática::Matemática I']`)
 * para já abrir a árvore expandida até a pasta atual do item.
 */
function getAncestorPaths(folderPath = '') {
  const parts = normalizeFolderPath(folderPath).split('::').filter(Boolean);
  const out = {};
  for (let i = 1; i <= parts.length; i++) {
    out[parts.slice(0, i).join('::')] = true;
  }
  return out;
}

export function DeckFolderMoveModal({
  modalState,
  decks = [],
  folderMeta = {},
  onClose,
  onCompleted,
}) {
  const mode = modalState?.mode || 'edit_deck'; // 'create' | 'edit_deck' | 'move_folder'
  const isFolderMode = mode === 'move_folder';
  const isCreateMode = mode === 'create';

  const initialParent = normalizeFolderPath(
    modalState?.parentPath !== undefined
      ? modalState.parentPath
      : mode === 'edit_deck' && modalState?.deck
        ? getDeckParentFolder(modalState.deck.title)
        : mode === 'move_folder' && modalState?.oldPrefix
          ? getDeckParentFolder(modalState.oldPrefix)
          : '',
  );

  const [selectedParent, setSelectedParent] = useState(initialParent);
  const [leafName, setLeafName] = useState(
    modalState?.leafName !== undefined
      ? modalState.leafName
      : mode === 'edit_deck' && modalState?.deck
        ? getDeckLeafName(modalState.deck.title)
        : mode === 'move_folder' && modalState?.oldPrefix
          ? getDeckLeafName(modalState.oldPrefix)
          : '',
  );
  const [icon, setIcon] = useState(
    modalState?.icon ||
      (mode === 'edit_deck' ? modalState?.deck?.icon || '📚' : isFolderMode ? '📁' : '📁'),
  );
  const [iconFit, setIconFit] = useState(
    modalState?.icon_fit || modalState?.deck?.icon_fit || 'cover',
  );
  const [color, setColor] = useState(
    modalState?.color || modalState?.deck?.color || (isFolderMode ? '#4f46e5' : '#6366f1'),
  );

  const [expandedMap, setExpandedMap] = useState(() => getAncestorPaths(initialParent));
  const [virtualFolders, setVirtualFolders] = useState([]);
  const [creatingSubfolder, setCreatingSubfolder] = useState(false);
  const [newSubfolderName, setNewSubfolderName] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [inlineIconPickerOpen, setInlineIconPickerOpen] = useState(false);

  const forbiddenPrefix = useMemo(() => {
    if (mode === 'move_folder' && modalState?.oldPrefix) {
      return normalizeFolderPath(modalState.oldPrefix);
    }
    if (mode === 'edit_deck' && modalState?.deck?.title) {
      return normalizeFolderPath(modalState.deck.title);
    }
    return '';
  }, [mode, modalState]);

  // Constrói árvore combinando pastas reais + subpastas recém-adicionadas no modal
  const folderTree = useMemo(() => {
    const syntheticDecks = [
      ...(decks || []),
      ...virtualFolders.map((vf, idx) => ({
        id: -1000 - idx,
        title: vf,
        icon: '📁',
        color: '#4f46e5',
      })),
    ];
    return buildDeckHierarchyTree(syntheticDecks, folderMeta);
  }, [decks, folderMeta, virtualFolders]);

  const cleanSearch = searchTerm.trim().toLowerCase();

  function isForbiddenTarget(pathStr) {
    if (!forbiddenPrefix) return false;
    return pathStr === forbiddenPrefix || pathStr.startsWith(`${forbiddenPrefix}::`);
  }

  function nodeMatchesFilter(node) {
    if (isForbiddenTarget(node.fullPath)) return false;
    if (!cleanSearch) return true;
    if (
      node.name.toLowerCase().includes(cleanSearch) ||
      node.fullPath.toLowerCase().includes(cleanSearch)
    ) {
      return true;
    }
    return node.children.some(nodeMatchesFilter);
  }

  function handleAddVirtualSubfolder(e) {
    e?.preventDefault?.();
    const cleanSub = normalizeFolderPath(newSubfolderName.replace(/::+/g, ' ').trim());
    if (!cleanSub) return;
    const nextPath = selectedParent ? `${selectedParent}::${cleanSub}` : cleanSub;
    if (!virtualFolders.includes(nextPath)) {
      setVirtualFolders((prev) => [...prev, nextPath]);
    }
    setExpandedMap((prev) => ({
      ...prev,
      ...getAncestorPaths(nextPath),
    }));
    setSelectedParent(nextPath);
    setNewSubfolderName('');
    setCreatingSubfolder(false);
  }

  async function commitSave(overrideParentPath = undefined) {
    const targetParent =
      overrideParentPath !== undefined ? normalizeFolderPath(overrideParentPath) : selectedParent;
    const cleanLeaf = normalizeFolderPath(leafName);
    if (!cleanLeaf) {
      setErrorMsg('Digite o nome antes de salvar.');
      return;
    }
    const fullTitle = targetParent ? `${targetParent}::${cleanLeaf}` : cleanLeaf;
    setSaving(true);
    setErrorMsg('');

    try {
      if (isCreateMode) {
        const res = await fetch('/api/decks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: fullTitle,
            icon: icon || '📁',
            icon_fit: iconFit || 'cover',
            color: color || '#6366f1',
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || 'Não foi possível criar.');
        scheduleBackgroundCloudPush();
        await onCompleted?.({
          message: `"${formatFolderBreadcrumb(fullTitle)}" criado com sucesso!`,
          destination: fullTitle,
        });
        onClose?.();
        return;
      }

      const moved = await executeQuickMoveToFolder({
        scope: isFolderMode ? 'folder' : 'deck',
        deck: modalState?.deck,
        oldPrefix: modalState?.oldPrefix,
        leafName: cleanLeaf,
        targetParentPath: targetParent,
        icon,
        iconFit,
        color,
      });

      if (!moved.ok && !moved.noop) {
        throw new Error(moved.error || 'Não foi possível mover.');
      }

      await onCompleted?.({
        message: `Movido para "${formatFolderBreadcrumb(fullTitle)}"!`,
        destination: fullTitle,
      });
      onClose?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Erro inesperado ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  function renderFolderOptionNode(node) {
    if (!nodeMatchesFilter(node)) return null;
    const validChildren = node.children.filter(nodeMatchesFilter);
    const hasChildren = validChildren.length > 0;
    const isExpanded = Boolean(cleanSearch || expandedMap[node.fullPath]);
    const isSelected = selectedParent === node.fullPath;

    return jsx`<div key=${node.fullPath} className="space-y-1">
      <div
        onClick=${() => setSelectedParent(node.fullPath)}
        className=${`rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 border transition cursor-pointer ${
          isSelected
            ? 'bg-indigo-50 border-indigo-500 text-indigo-950 ring-2 ring-indigo-200'
            : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-800'
        }`}>
        <div className="flex items-center gap-2 min-w-0 flex-1">
          ${
            hasChildren
              ? jsx`<button
                  type="button"
                  onClick=${(e) => {
                    e.stopPropagation();
                    setExpandedMap((prev) => ({
                      ...prev,
                      [node.fullPath]: !prev[node.fullPath],
                    }));
                  }}
                  className="p-1 rounded-lg hover:bg-slate-200/60 text-slate-500 shrink-0 cursor-pointer">
                  ${
                    isExpanded
                      ? jsx`<${ChevronDown} className="w-4 h-4" />`
                      : jsx`<${ChevronRight} className="w-4 h-4" />`
                  }
                </button>`
              : jsx`<span className="w-6 shrink-0" />`
          }

          <${DeckIconBadge}
            icon=${node.customIcon}
            color=${node.customColor}
            iconFit=${node.customIconFit}
            isFolder=${true}
            isCollapsed=${!isExpanded}
            size="sm" />

          <div className="min-w-0 flex-1">
            <div className="text-xs sm:text-sm font-semibold truncate">${node.name}</div>
            ${
              node.isFolder &&
              jsx`<div className="text-[10px] text-slate-500">
                ${node.children.length} ${node.children.length === 1 ? 'item' : 'itens'}
              </div>`
            }
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          ${
            isSelected &&
            jsx`<span className="px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-bold inline-flex items-center gap-1">
              <${Check} className="w-3 h-3" />
              Selecionada
            </span>`
          }
          ${
            !isCreateMode &&
            cleanLeafReady &&
            initialParent !== node.fullPath &&
            jsx`<button
              type="button"
              disabled=${saving}
              onClick=${(e) => {
                e.stopPropagation();
                commitSave(node.fullPath);
              }}
              title="Transferir imediatamente para esta pasta em 1 clique"
              className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-[11px] font-bold cursor-pointer">
              Mover p/ cá
            </button>`
          }
        </div>
      </div>

      ${
        hasChildren &&
        isExpanded &&
        jsx`<div className="pl-4 sm:pl-5 border-l-2 border-indigo-100 space-y-1">
          ${validChildren.map((ch) => renderFolderOptionNode(ch))}
        </div>`
      }
    </div>`;
  }

  const cleanLeafReady = Boolean(normalizeFolderPath(leafName));
  const previewPath = selectedParent
    ? `${selectedParent}::${leafName.trim() || '...'}`
    : leafName.trim() || '...';

  return jsx`<${ModalPortal} onClose=${onClose}>
    <form
      onSubmit=${(e) => {
        e.preventDefault();
        commitSave();
      }}
      className="ag-modal ag-modal-dialog max-w-lg w-full p-5 sm:p-6 space-y-4 overflow-y-auto animate-pop">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <${DeckIconBadge}
            icon=${icon}
            color=${color}
            iconFit=${iconFit}
            isFolder=${isFolderMode}
            size="md"
            title="Clique para trocar emoji ou enviar imagem própria"
            onClick=${() => setInlineIconPickerOpen(true)} />
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-slate-900">
              ${
                isCreateMode
                  ? 'Criar pasta ou baralho'
                  : isFolderMode
                    ? 'Mover ou renomear pasta'
                    : 'Mover baralho de pasta'
              }
            </h2>
            <button
              type="button"
              onClick=${() => setInlineIconPickerOpen(true)}
              className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer">
              Trocar emoji ou imagem
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick=${onClose}
          className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 cursor-pointer">
          <${X} className="w-5 h-5" />
        </button>
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          ${isFolderMode ? 'Nome da pasta' : 'Nome do baralho'}
        </label>
        <input
          type="text"
          required
          autoFocus=${isCreateMode}
          value=${leafName}
          onChange=${(e) => setLeafName(e.target.value)}
          placeholder=${isCreateMode ? 'Ex.: Geometria Plana' : 'Nome'}
          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900" />
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-bold text-slate-800 inline-flex items-center gap-1.5">
            <${FolderInput} className="w-4 h-4 text-indigo-600" />
            Clique na pasta onde deseja colocar:
          </label>
          <button
            type="button"
            onClick=${() => setCreatingSubfolder((v) => !v)}
            className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer">
            <${FolderPlus} className="w-3.5 h-3.5" />
            Nova subpasta aqui
          </button>
        </div>

        ${
          creatingSubfolder &&
          jsx`<div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-2">
            <div className="text-[11px] font-semibold text-indigo-900">
              Criar nova pasta dentro de:{' '}
              <strong>
                ${selectedParent ? formatFolderBreadcrumb(selectedParent) : 'Tela Principal (raiz)'}
              </strong>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                autoFocus
                value=${newSubfolderName}
                onChange=${(e) => setNewSubfolderName(e.target.value)}
                onKeyDown=${(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddVirtualSubfolder(e);
                  }
                }}
                placeholder="Ex.: Módulo 1"
                className="flex-1 px-3 py-2 rounded-xl border border-indigo-300 bg-white text-xs sm:text-sm text-slate-900" />
              <button
                type="button"
                onClick=${handleAddVirtualSubfolder}
                className="px-3 py-2 rounded-xl btn-duo-primary text-xs font-bold cursor-pointer">
                Adicionar
              </button>
              <button
                type="button"
                onClick=${() => {
                  setCreatingSubfolder(false);
                  setNewSubfolderName('');
                }}
                className="px-2.5 py-2 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-semibold cursor-pointer">
                Cancelar
              </button>
            </div>
          </div>`
        }

        ${
          decks.length > 5 &&
          jsx`<div className="ag-input-shell rounded-xl border border-slate-200 bg-slate-50 px-3">
            <${Search} className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              type="text"
              value=${searchTerm}
              onChange=${(e) => setSearchTerm(e.target.value)}
              placeholder="Filtrar pasta pelo nome..."
              className="w-full py-2 text-xs text-slate-800" />
            ${
              searchTerm &&
              jsx`<button
                type="button"
                onClick=${() => setSearchTerm('')}
                className="text-slate-400 hover:text-slate-600 cursor-pointer">
                <${X} className="w-3.5 h-3.5" />
              </button>`
            }
          </div>`
        }

        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-2.5 max-h-64 overflow-y-auto space-y-1.5">
          <div
            onClick=${() => setSelectedParent('')}
            className=${`rounded-xl px-3 py-2.5 flex items-center justify-between gap-2 border transition cursor-pointer ${
              selectedParent === ''
                ? 'bg-indigo-50 border-indigo-500 text-indigo-950 ring-2 ring-indigo-200'
                : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-800'
            }`}>
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-6 h-6 rounded-md bg-slate-700 text-white flex items-center justify-center shrink-0">
                <${Folder} className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-bold">Tela Principal (fora de pastas)</div>
                <div className="text-[10px] text-slate-500">Nível raiz da sua coleção</div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              ${
                selectedParent === '' &&
                jsx`<span className="px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-bold inline-flex items-center gap-1">
                  <${Check} className="w-3 h-3" />
                  Selecionada
                </span>`
              }
              ${
                !isCreateMode &&
                cleanLeafReady &&
                initialParent !== '' &&
                jsx`<button
                  type="button"
                  disabled=${saving}
                  onClick=${(e) => {
                    e.stopPropagation();
                    commitSave('');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-[11px] font-bold cursor-pointer">
                  Mover p/ cá
                </button>`
              }
            </div>
          </div>

          ${folderTree.map((node) => renderFolderOptionNode(node))}
        </div>
      </div>

      <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs text-slate-700">
        <span className="truncate">
          <strong>Destino:</strong> ${formatFolderBreadcrumb(previewPath)}
        </span>
        <${CheckCircle2} className="w-4 h-4 text-emerald-600 shrink-0" />
      </div>

      ${
        errorMsg &&
        jsx`<div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
          ${errorMsg}
        </div>`
      }

      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick=${onClose}
          className="px-4 py-2 rounded-xl btn-duo-neutral text-xs font-semibold cursor-pointer">
          Cancelar
        </button>
        <button
          type="submit"
          disabled=${saving || !cleanLeafReady}
          className="px-5 py-2 rounded-xl btn-duo-green text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
          <${Check} className="w-4 h-4" />
          ${saving ? 'Salvando...' : isCreateMode ? 'Criar aqui' : 'Salvar aqui'}
        </button>
      </div>
    </form>

    ${
      inlineIconPickerOpen &&
      jsx`<${DeckIconPickerModal}
        target=${{
          scope: isFolderMode ? 'folder' : 'deck',
          title: leafName || 'Item',
          icon,
          color,
          iconFit,
        }}
        onClose=${() => setInlineIconPickerOpen(false)}
        onSelectInline=${({ icon: nextIcon, color: nextColor, icon_fit: nextFit }) => {
          setIcon(nextIcon);
          setColor(nextColor);
          setIconFit(nextFit);
        }} />`
    }
  </${ModalPortal}>`;
}

registerOnAG({ DeckFolderMoveModal, executeQuickMoveToFolder });
