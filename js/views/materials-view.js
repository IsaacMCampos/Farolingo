/**
 * ============================================================================
 * FAROLINGO — Aba "Meus Materiais" (Pastas, Subpastas, HTMLs, PDFs e Anotações)
 * Arquivo: js/views/materials-view.js
 * ============================================================================
 *
 * Espaço dedicado e organizado em pastas/subpastas (`Matéria::Assunto`) para
 * guardar, abrir e ler com nitidez tanto no celular (.apk) quanto no PC (.exe):
 *   - Páginas e cadernos em HTML (.html / .htm)
 *   - Apostilas, provas e livros em PDF (.pdf)
 *   - Anotações com fórmulas LaTeX (.md / .txt)
 *   - Documentos Word/Slides (.docx / .pptx convertidos para leitura limpa)
 *   - Esquemas e imagens (.png, .jpg, .webp, .svg)
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { MaterialViewerModal } from '../components/material-viewer-modal.js';
import { ModalPortal } from '../components/modal-portal.js';
import { extractDocxSections, extractPptxSections } from '../core/document-extractor.js';
import {
  buildMaterialsFolderTree,
  detectMaterialKind,
  formatBytesHuman,
  getMaterialKindMeta,
  normalizeMaterialFolderPath,
} from '../core/materials-tree.js';
import { CLOUD_PULLED_EVENT, scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { getMaterialDeleteAction } from '../core/trash-bin.js';
import { formatFolderBreadcrumb, usePersistedUiState } from '../utils/deck-tree.js';

const { useCallback, useEffect, useMemo, useRef, useState } = React;
const {
  Check,
  CheckCircle2,
  ChevronRight,
  Eye,
  FileCode2,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  ImagePlus,
  Pencil,
  Pin,
  PlusCircle,
  Search,
  Trash2,
  Upload,
  X,
} = Icons;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function escapeHtmlBasic(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Converte seções extraídas de `.docx` ou `.pptx` em um documento HTML limpo de leitura. */
function sectionsToReadableHtml(title, sections = []) {
  const blocks = sections
    .map(
      (sec) => `<section style="margin-bottom:1.75rem;">
  <h2 style="font-size:1.15rem;color:#1e293b;margin:0 0 0.6rem;">${escapeHtmlBasic(sec.title)}</h2>
  <div style="white-space:pre-wrap;color:#334155;line-height:1.7;">${escapeHtmlBasic(sec.text || '')}</div>
</section>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtmlBasic(title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 52rem; margin: 0 auto; padding: 1.5rem 1.25rem 3rem; background: #ffffff; color: #0f172a; }
    h1 { font-size: 1.5rem; margin-bottom: 1.5rem; padding-bottom: 0.75rem; border-bottom: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <h1>${escapeHtmlBasic(title)}</h1>
  ${blocks}
</body>
</html>`;
}

export function MaterialsView({
  initialMaterialId = null,
  onClearInitialMaterial,
  trashCount = 0,
  onOpenTrash,
  onRefreshBootstrap,
}) {
  const fileInputRef = useRef(null);
  const [materials, setMaterials] = useState([]);
  const [explicitFolders, setExplicitFolders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const [currentFolder, setCurrentFolder] = usePersistedUiState(
    'materials_current_folder',
    '',
  );
  const [foldersSectionCollapsed, setFoldersSectionCollapsed] = usePersistedUiState(
    'materials_folders_collapsed',
    false,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState('all'); // 'all' | 'html' | 'pdf' | 'markdown' | 'image'
  const [activeViewerId, setActiveViewerId] = useState(initialMaterialId || null);
  const [notice, setNotice] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // Modais leves de criação / movimentação
  const [showNewFolderModal, setShowNewFolderModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [showCreateNoteModal, setShowCreateNoteModal] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteFolder, setNoteFolder] = useState('');
  const [noteKind, setNoteKind] = useState('html');
  const [noteContent, setNoteContent] = useState('');

  const [movingItem, setMovingItem] = useState(null); // { type: 'item' | 'folder', id?, title, folder }
  const [moveTargetFolder, setMoveTargetFolder] = useState('');
  const [moveTargetTitle, setMoveTargetTitle] = useState('');

  // Pastas e arquivos têm confirmações independentes. Compartilhar o mesmo
  // estado fazia o clique no lixo de um arquivo abrir o modal de pasta.
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState('');
  const [confirmDeleteItem, setConfirmDeleteItem] = useState('');

  const loadMaterials = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/materials');
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        setErrorMessage(payload.error || 'Não foi possível carregar os materiais.');
        return false;
      }
      const json = await res.json();
      setMaterials(Array.isArray(json.materials) ? json.materials : []);
      setExplicitFolders(Array.isArray(json.folders) ? json.folders : []);
      setErrorMessage('');
      return true;
    } catch {
      setErrorMessage('Falha de conexão ou resposta inválida ao carregar os materiais.');
      return false;
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMaterials();
  }, [loadMaterials]);

  useEffect(() => {
    const onRemoteUpdate = () => loadMaterials({ silent: true });
    window.addEventListener(CLOUD_PULLED_EVENT, onRemoteUpdate);
    return () => window.removeEventListener(CLOUD_PULLED_EVENT, onRemoteUpdate);
  }, [loadMaterials]);

  useEffect(() => {
    if (initialMaterialId) {
      setActiveViewerId(initialMaterialId);
      onClearInitialMaterial?.();
    }
  }, [initialMaterialId, onClearInitialMaterial]);

  const tree = useMemo(
    () => buildMaterialsFolderTree(materials, explicitFolders),
    [materials, explicitFolders],
  );

  const activeFolderNode = useMemo(
    () => (currentFolder ? tree.findFolder(currentFolder) : null),
    [tree, currentFolder],
  );

  // Se a pasta persistida foi excluída em outra sessão, volta suavemente para a raiz
  useEffect(() => {
    if (!loading && currentFolder && !activeFolderNode) {
      setCurrentFolder('');
    }
  }, [loading, currentFolder, activeFolderNode, setCurrentFolder]);

  const visibleFolders = currentFolder ? activeFolderNode?.children || [] : tree.rootFolders;
  const baseItemsInLevel = currentFolder ? activeFolderNode?.directItems || [] : tree.rootItems;

  const isSearchingOrFiltering = Boolean(searchQuery.trim() || kindFilter !== 'all');

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const pool = isSearchingOrFiltering
      ? currentFolder
        ? materials.filter((m) => {
            const f = normalizeMaterialFolderPath(m.folder || '');
            return f === currentFolder || f.startsWith(`${currentFolder}::`);
          })
        : materials
      : baseItemsInLevel;

    return pool
      .filter((m) => (kindFilter === 'all' ? true : m.kind === kindFilter))
      .filter((m) => {
        if (!q) return true;
        return [m.title, m.folder, m.fileName, m.previewSnippet]
          .join(' ')
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => {
        if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
        return Number(b.updated_at_ms || 0) - Number(a.updated_at_ms || 0);
      });
  }, [materials, baseItemsInLevel, currentFolder, isSearchingOrFiltering, kindFilter, searchQuery]);

  async function processAndUploadFiles(fileList, targetFolder = currentFolder) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    setImporting(true);
    try {
      const payloadItems = [];
      for (const file of files) {
        const rawKind = detectMaterialKind(file.name, file.type);
        const baseName = file.name.replace(/\.[^.]+$/, '').trim() || file.name;

        if (rawKind === 'html' || rawKind === 'markdown') {
          const text = await file.text();
          payloadItems.push({
            title: baseName,
            folder: targetFolder,
            kind: rawKind,
            mimeType: rawKind === 'html' ? 'text/html' : 'text/markdown',
            fileName: file.name,
            sizeBytes: file.size,
            content: text,
          });
        } else if (rawKind === 'pdf' || rawKind === 'image') {
          const buf = await file.arrayBuffer();
          payloadItems.push({
            title: baseName,
            folder: targetFolder,
            kind: rawKind,
            mimeType: file.type || (rawKind === 'pdf' ? 'application/pdf' : 'image/png'),
            fileName: file.name,
            sizeBytes: file.size,
            dataBase64: arrayBufferToBase64(buf),
          });
        } else if (rawKind === 'docx' || rawKind === 'pptx') {
          const buf = await file.arrayBuffer();
          const sections =
            rawKind === 'docx'
              ? await extractDocxSections(buf, baseName)
              : await extractPptxSections(buf, baseName);
          const htmlConverted = sectionsToReadableHtml(baseName, sections);
          payloadItems.push({
            title: baseName,
            folder: targetFolder,
            kind: 'html',
            mimeType: 'text/html',
            fileName: `${baseName}.html`,
            sizeBytes: htmlConverted.length,
            content: htmlConverted,
          });
        }
      }

      if (payloadItems.length > 0) {
        const res = await fetch('/api/materials', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: payloadItems }),
        });
        if (res.ok) {
          const json = await res.json();
          setNotice(
            payloadItems.length === 1
              ? `"${payloadItems[0].title}" salvo em ${targetFolder ? formatFolderBreadcrumb(targetFolder) : 'Meus Materiais'}!`
              : `${payloadItems.length} arquivos salvos com sucesso!`,
          );
          scheduleBackgroundCloudPush();
          await loadMaterials();
          await onRefreshBootstrap?.();
          if (payloadItems.length === 1 && json.material?.id) {
            setActiveViewerId(json.material.id);
          }
        }
      }
    } finally {
      setImporting(false);
    }
  }

  async function handleCreateFolder(e) {
    e.preventDefault();
    const typed = normalizeMaterialFolderPath(newFolderName);
    if (!typed) return;
    const fullPath =
      currentFolder && !newFolderName.includes('::') && !newFolderName.includes('/')
        ? `${currentFolder}::${typed}`
        : typed;

    const res = await fetch('/api/materials/folders/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: fullPath }),
    });
    if (res.ok) {
      setNewFolderName('');
      setShowNewFolderModal(false);
      setCurrentFolder(fullPath);
      scheduleBackgroundCloudPush();
      await loadMaterials();
      await onRefreshBootstrap?.();
    }
  }

  async function handleCreateManualNote(e) {
    e.preventDefault();
    if (!noteContent.trim() && !noteTitle.trim()) return;
    const res = await fetch('/api/materials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: noteTitle.trim() || 'Nova Anotação',
        folder: normalizeMaterialFolderPath(noteFolder),
        kind: noteKind,
        content: noteContent,
      }),
    });
    if (res.ok) {
      const json = await res.json();
      setShowCreateNoteModal(false);
      setNoteTitle('');
      setNoteContent('');
      scheduleBackgroundCloudPush();
      await loadMaterials();
      await onRefreshBootstrap?.();
      if (json.material?.id) setActiveViewerId(json.material.id);
    }
  }

  async function handleSaveMoveOrRename(e) {
    e.preventDefault();
    if (!movingItem) return;
    if (movingItem.type === 'item') {
      await fetch(`/api/materials/${movingItem.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: moveTargetTitle.trim() || movingItem.title,
          folder: normalizeMaterialFolderPath(moveTargetFolder),
        }),
      });
    } else if (movingItem.type === 'folder') {
      const targetPath = normalizeMaterialFolderPath(moveTargetFolder);
      await fetch('/api/materials/folders/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fromPrefix: movingItem.folder,
          toPrefix: targetPath,
        }),
      });
      if (currentFolder === movingItem.folder) {
        setCurrentFolder(targetPath);
      }
    }
    setMovingItem(null);
    scheduleBackgroundCloudPush();
    await loadMaterials();
    await onRefreshBootstrap?.();
  }

  async function handleTogglePinItem(item, e) {
    e.stopPropagation();
    await fetch(`/api/materials/${item.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: !item.pinned }),
    });
    scheduleBackgroundCloudPush();
    await loadMaterials();
    await onRefreshBootstrap?.();
  }

  async function handleDeleteMaterial(item, e) {
    e?.stopPropagation?.();
    setErrorMessage('');
    const deleteAction = getMaterialDeleteAction(confirmDeleteItem, item);
    if (deleteAction.type === 'confirm') {
      setConfirmDeleteItem(deleteAction.itemId);
      setConfirmDeleteFolder('');
      return;
    }
    if (deleteAction.type === 'invalid') {
      setErrorMessage('Material inválido. Recarregue a lista e tente novamente.');
      return;
    }
    setConfirmDeleteItem('');
    let res;
    try {
      res = await fetch(deleteAction.url, { method: 'DELETE' });
    } catch {
      setErrorMessage('Falha de conexão. O arquivo não foi excluído; tente novamente.');
      return;
    }
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      setErrorMessage(payload.error || 'Não foi possível mover o arquivo para a Lixeira.');
      return;
    }
    setNotice(`"${item.title}" movido para a Lixeira. Você pode restaurá-lo quando quiser.`);
    scheduleBackgroundCloudPush();
    try {
      const reloaded = await loadMaterials();
      if (!reloaded) throw new Error('reload_failed');
      await onRefreshBootstrap?.();
    } catch {
      setErrorMessage('O arquivo foi movido para a Lixeira, mas a lista não pôde ser atualizada. Recarregue a aba.');
    }
  }

  async function handleConfirmDeleteFolder(prefix) {
    setErrorMessage('');
    // Nunca use este handler com uma confirmação de arquivo (`item:<id>`).
    if (!prefix || String(prefix).startsWith('item:')) {
      setErrorMessage('Selecione a pasta que deseja excluir.');
      return;
    }
    let res;
    try {
      res = await fetch('/api/materials/folders/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix }),
      });
    } catch {
      setErrorMessage('Falha de conexão. A pasta não foi excluída; tente novamente.');
      return;
    }
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      setErrorMessage(payload.error || 'Não foi possível excluir a pasta.');
      return;
    }
    if (currentFolder === prefix || currentFolder.startsWith(`${prefix}::`)) {
      const parts = prefix.split('::');
      parts.pop();
      setCurrentFolder(parts.join('::'));
    }
    setConfirmDeleteFolder('');
    setNotice(`Pasta "${formatFolderBreadcrumb(prefix)}" movida para a Lixeira.`);
    scheduleBackgroundCloudPush();
    try {
      const reloaded = await loadMaterials();
      if (!reloaded) throw new Error('reload_failed');
      await onRefreshBootstrap?.();
    } catch {
      setErrorMessage('A pasta foi movida para a Lixeira, mas a lista não pôde ser atualizada. Recarregue a aba.');
    }
  }

  const breadcrumbSegments = useMemo(() => {
    if (!currentFolder) return [];
    const parts = currentFolder.split('::');
    return parts.map((name, idx) => ({
      name,
      fullPath: parts.slice(0, idx + 1).join('::'),
    }));
  }, [currentFolder]);

  return jsx`<div
    onDragOver=${(e) => {
      e.preventDefault();
      setIsDragOver(true);
    }}
    onDragLeave=${() => setIsDragOver(false)}
    onDrop=${(e) => {
      e.preventDefault();
      setIsDragOver(false);
      if (e.dataTransfer?.files?.length) {
        processAndUploadFiles(e.dataTransfer.files, currentFolder);
      }
    }}
    className="space-y-6 animate-pop">
    <input
      ref=${fileInputRef}
      type="file"
      multiple
      accept=".html,.htm,.pdf,.md,.txt,.docx,.pptx,.png,.jpg,.jpeg,.webp,.svg"
      onChange=${(e) => {
        if (e.target.files?.length) {
          processAndUploadFiles(e.target.files, currentFolder);
        }
        e.target.value = '';
      }}
      className="hidden" />

    <header className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Meus Materiais</h1>
          <span className="px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-xs font-bold">
            ${materials.length} ${materials.length === 1 ? 'arquivo' : 'arquivos'}
          </span>
        </div>
        <p className="text-xs sm:text-sm text-slate-600">
          Guarde seus HTMLs de anotação, PDFs, resumos e imagens em pastas e subpastas para abrir no celular ou no computador.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled=${importing}
          onClick=${() => fileInputRef.current?.click()}
          className="px-4 py-2.5 rounded-xl btn-duo-primary text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50">
          <${Upload} className="w-4 h-4" />
          ${importing ? 'Importando...' : 'Importar arquivos'}
        </button>

        <button
          type="button"
          onClick=${() => {
            setNoteFolder(currentFolder);
            setNoteKind('html');
            setShowCreateNoteModal(true);
          }}
          className="px-3.5 py-2.5 rounded-xl btn-duo-neutral text-slate-800 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer">
          <${PlusCircle} className="w-4 h-4 text-indigo-600" />
          Nova nota / HTML
        </button>

        <button
          type="button"
          onClick=${() => {
            setNewFolderName('');
            setShowNewFolderModal(true);
          }}
          className="px-3.5 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer">
          <${FolderPlus} className="w-4 h-4 text-amber-600" />
          Nova pasta
        </button>

        ${
          onOpenTrash &&
          jsx`<button
            type="button"
            onClick=${onOpenTrash}
            title="Abrir Lixeira para restaurar itens apagados"
            className="px-3 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            <${Trash2} className="w-4 h-4" />
            <span>Lixeira</span>
            ${
              trashCount > 0 &&
              jsx`<span className="px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-bold">
                ${trashCount}
              </span>`
            }
          </button>`
        }
      </div>
    </header>

    ${
      notice &&
      jsx`<div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <${CheckCircle2} className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>${notice}</span>
        </div>
        <button
          type="button"
          onClick=${() => setNotice('')}
          className="text-emerald-700 hover:text-emerald-950 cursor-pointer">
          <${X} className="w-4 h-4" />
        </button>
      </div>`
    }

    ${
      errorMessage &&
      jsx`<div role="alert" className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-semibold flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <${X} className="w-4 h-4 text-rose-600 shrink-0" />
          <span>${errorMessage}</span>
        </div>
        <button
          type="button"
          onClick=${() => setErrorMessage('')}
          className="text-rose-700 cursor-pointer"
          aria-label="Fechar aviso de erro">
          <${X} className="w-4 h-4" />
        </button>
      </div>`
    }

    ${
      isDragOver &&
      jsx`<div className="rounded-2xl border-2 border-dashed border-indigo-500 bg-indigo-50/70 p-6 text-center text-sm font-bold text-indigo-800">
        Solte seus arquivos (.html, .pdf, .md, .docx, .pptx ou imagens) para salvar em ${
          currentFolder ? `"${formatFolderBreadcrumb(currentFolder)}"` : 'Meus Materiais'
        }
      </div>`
    }

    <div className="space-y-2.5">
      <div className="ag-input-shell">
        <${Search} className="w-4 h-4 text-slate-400 shrink-0" />
        <input
          type="text"
          value=${searchQuery}
          onChange=${(e) => setSearchQuery(e.target.value)}
          placeholder="Buscar por nome, pasta ou conteúdo do HTML/nota..."
          className="text-xs sm:text-sm text-slate-800" />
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
        ${[
          { id: 'all', label: 'Todos' },
          { id: 'html', label: 'HTML' },
          { id: 'pdf', label: 'PDF' },
          { id: 'markdown', label: 'Notas' },
          { id: 'image', label: 'Imagens' },
        ].map(
          (f) => jsx`<button
            key=${f.id}
            type="button"
            onClick=${() => setKindFilter(f.id)}
            className=${`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
              kindFilter === f.id
                ? 'bg-indigo-600 text-white'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}>
            ${f.label}
          </button>`,
        )}
      </div>
    </div>

    <nav className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-600 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5">
      <button
        type="button"
        onClick=${() => setCurrentFolder('')}
        className=${`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg cursor-pointer ${
          !currentFolder ? 'bg-indigo-50 text-indigo-700 font-bold' : 'hover:bg-slate-100'
        }`}>
        <${FolderOpen} className="w-3.5 h-3.5 text-indigo-600" />
        <span>Todas as pastas</span>
      </button>

      ${breadcrumbSegments.map(
        (seg, idx) => jsx`<${React.Fragment} key=${seg.fullPath}>
          <${ChevronRight} className="w-3.5 h-3.5 text-slate-400" />
          <button
            type="button"
            onClick=${() => setCurrentFolder(seg.fullPath)}
            className=${`px-2 py-1 rounded-lg cursor-pointer ${
              idx === breadcrumbSegments.length - 1
                ? 'bg-indigo-50 text-indigo-700 font-bold'
                : 'hover:bg-slate-100'
            }`}>
            ${seg.name}
          </button>
        <//>`,
      )}
    </nav>

    ${
      !isSearchingOrFiltering &&
      visibleFolders.length > 0 &&
      jsx`<section className="space-y-2.5">
        <div className="px-1 flex items-center justify-between gap-2">
          <div className="text-xs font-bold text-slate-500 uppercase tracking-wider">
            ${currentFolder ? 'Subpastas' : 'Pastas'} (${visibleFolders.length})
          </div>
          <button
            type="button"
            onClick=${() => setFoldersSectionCollapsed((prev) => !prev)}
            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer">
            ${foldersSectionCollapsed ? 'Expandir pastas' : 'Recolher pastas'}
          </button>
        </div>
        ${
          !foldersSectionCollapsed &&
          jsx`<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          ${visibleFolders.map(
            (folderNode) => jsx`<div
              key=${folderNode.fullPath}
              onClick=${() => setCurrentFolder(folderNode.fullPath)}
              className="rounded-2xl bg-white border border-slate-200 hover:border-indigo-400 p-4 flex items-center justify-between gap-3 cursor-pointer transition">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
                  <${Folder} className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm text-slate-900 truncate" title=${folderNode.fullPath}>
                    ${folderNode.name}
                  </div>
                  ${
                    folderNode.fullPath.includes('::') &&
                    jsx`<div className="text-[11px] text-slate-400 truncate" title=${formatFolderBreadcrumb(folderNode.fullPath)}>
                      ${formatFolderBreadcrumb(folderNode.fullPath)}
                    </div>`
                  }
                  <div className="text-[11px] text-slate-500">
                    ${folderNode.totalItemsCount} ${folderNode.totalItemsCount === 1 ? 'arquivo' : 'arquivos'}
                    ${folderNode.children.length > 0 ? ` · ${folderNode.children.length} ${folderNode.children.length === 1 ? 'subpasta' : 'subpastas'}` : ''}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0" onClick=${(e) => e.stopPropagation()}>
                <button
                  type="button"
                  title="Renomear ou mover pasta"
                  onClick=${() => {
                    setMovingItem({
                      type: 'folder',
                      title: folderNode.name,
                      folder: folderNode.fullPath,
                    });
                    setMoveTargetFolder(folderNode.fullPath);
                  }}
                  className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">
                  <${Pencil} className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Excluir pasta"
                  onClick=${() => {
                    setConfirmDeleteItem('');
                    setConfirmDeleteFolder(folderNode.fullPath);
                  }}
                  className="p-1.5 rounded-lg hover:bg-rose-50 text-slate-400 hover:text-rose-600 cursor-pointer">
                  <${Trash2} className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>`,
          )}
        </div>`
        }
      </section>`
    }

    <section className="space-y-2.5">
      ${
        (visibleFolders.length > 0 || isSearchingOrFiltering) &&
        jsx`<div className="px-1 text-xs font-bold text-slate-500 uppercase tracking-wider">
          ${isSearchingOrFiltering ? `Resultados encontrados (${filteredItems.length})` : `Arquivos nesta pasta (${filteredItems.length})`}
        </div>`
      }

      ${
        loading
          ? jsx`<div className="py-10 text-center text-xs font-medium text-slate-500">Carregando seus materiais...</div>`
          : filteredItems.length === 0 && visibleFolders.length === 0
            ? jsx`<div className="rounded-2xl bg-white border border-slate-200 p-8 text-center space-y-3">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <${FileCode2} className="w-6 h-6" />
                </div>
                <div className="space-y-1 max-w-md mx-auto">
                  <h3 className="text-base font-bold text-slate-900">
                    ${currentFolder ? 'Esta pasta ainda está vazia' : 'Seu acervo de materiais está pronto'}
                  </h3>
                  <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                    Importe seus arquivos <strong>.html</strong>, <strong>.pdf</strong>, resumos ou imagens — ou crie pastas e subpastas para manter cada matéria organizada.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick=${() => fileInputRef.current?.click()}
                    className="px-4 py-2.5 rounded-xl btn-duo-primary text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                    <${Upload} className="w-4 h-4" />
                    Escolher HTML ou PDF
                  </button>
                  <button
                    type="button"
                    onClick=${() => {
                      setNoteFolder(currentFolder);
                      setNoteKind('html');
                      setShowCreateNoteModal(true);
                    }}
                    className="px-4 py-2.5 rounded-xl btn-duo-neutral text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                    <${PlusCircle} className="w-4 h-4 text-indigo-600" />
                    Colar código HTML / Nota
                  </button>
                </div>
              </div>`
            : filteredItems.length > 0 &&
              jsx`<div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                ${filteredItems.map((item) => {
                  const meta = getMaterialKindMeta(item.kind);
                  const KindIcon =
                    item.kind === 'html'
                      ? FileCode2
                      : item.kind === 'image'
                        ? ImagePlus
                        : FileText;
                  const badgeStyle =
                    item.kind === 'pdf'
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : item.kind === 'html'
                        ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                        : item.kind === 'image'
                          ? 'bg-amber-50 text-amber-700 border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200';

                  return jsx`<div
                    key=${item.id}
                    onClick=${() => setActiveViewerId(item.id)}
                    className="rounded-2xl bg-white border border-slate-200 hover:border-indigo-400 p-4 flex items-start justify-between gap-3 cursor-pointer transition">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className=${`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${badgeStyle}`}>
                        <${KindIcon} className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className=${`px-1.5 py-0.5 rounded text-[10px] font-bold border ${badgeStyle}`}>
                            ${meta.badge}
                          </span>
                          ${item.pinned && jsx`<span className="text-[10px] font-bold text-amber-600">★ Fixado</span>`}
                          <h3 className="font-bold text-sm text-slate-900 truncate">${item.title}</h3>
                        </div>

                        ${
                          item.previewSnippet &&
                          jsx`<p className="text-xs text-slate-500 truncate">${item.previewSnippet}</p>`
                        }

                        <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-2">
                          ${
                            item.folder &&
                            jsx`<span className="text-slate-600 font-medium" title=${formatFolderBreadcrumb(item.folder)}>
                              📁 ${formatFolderBreadcrumb(item.folder)}
                            </span>`
                          }
                          <span>${formatBytesHuman(item.sizeBytes)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0" onClick=${(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick=${() => setActiveViewerId(item.id)}
                        title="Abrir e visualizar"
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer">
                        <${Eye} className="w-3.5 h-3.5" />
                        Abrir
                      </button>

                      <button
                        type="button"
                        onClick=${(e) => handleTogglePinItem(item, e)}
                        title=${item.pinned ? 'Desafixar' : 'Fixar no topo'}
                        className=${`p-1.5 rounded-lg cursor-pointer ${
                          item.pinned ? 'text-amber-600 bg-amber-50' : 'text-slate-400 hover:bg-slate-100'
                        }`}>
                        <${Pin} className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick=${() => {
                          setMovingItem({
                            type: 'item',
                            id: item.id,
                            title: item.title,
                            folder: item.folder || '',
                          });
                          setMoveTargetTitle(item.title);
                          setMoveTargetFolder(item.folder || '');
                        }}
                        title="Renomear ou mover de pasta"
                        className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer">
                        <${FolderInput} className="w-3.5 h-3.5" />
                      </button>

                      ${
                        confirmDeleteItem === String(item.id)
                          ? jsx`<div className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded-lg px-1.5 py-1">
                              <button
                                type="button"
                                onClick=${(e) => handleDeleteMaterial(item, e)}
                                className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer">
                                Excluir
                              </button>
                              <button
                                type="button"
                                onClick=${(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteItem('');
                                }}
                                className="px-1.5 py-0.5 rounded text-[11px] font-semibold text-slate-600 hover:bg-white cursor-pointer">
                                Não
                              </button>
                            </div>`
                          : jsx`<button
                              type="button"
                              onClick=${(e) => handleDeleteMaterial(item, e)}
                              title="Mover para a Lixeira"
                              className="p-1.5 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer">
                              <${Trash2} className="w-3.5 h-3.5" />
                            </button>`
                      }
                    </div>
                  </div>`;
                })}
              </div>`
      }
    </section>

    ${
      showNewFolderModal &&
      jsx`<${ModalPortal} onClose=${() => setShowNewFolderModal(false)}>
        <form
          onSubmit=${handleCreateFolder}
          className="ag-modal ag-modal-dialog max-w-md p-5 sm:p-6 space-y-4 overflow-y-auto animate-pop">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-slate-900">
              ${currentFolder ? `Nova subpasta em "${formatFolderBreadcrumb(currentFolder)}"` : 'Criar nova pasta'}
            </h3>
            <button
              type="button"
              onClick=${() => setShowNewFolderModal(false)}
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">
              <${X} className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700">Nome da pasta</label>
            <input
              type="text"
              autoFocus
              required
              value=${newFolderName}
              onChange=${(e) => setNewFolderName(e.target.value)}
              placeholder=${currentFolder ? 'Ex.: Resumos HTML' : 'Ex.: Biologia::Genética ou Matemática/Cálculo'}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none" />
            <p className="text-[11px] text-slate-500">
              Dica: use <strong>::</strong> ou <strong>/</strong> para criar subpastas de uma vez (ex.: <em>Física::Óptica</em>).
            </p>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick=${() => setShowNewFolderModal(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer">
              Criar pasta
            </button>
          </div>
        </form>
      </${ModalPortal}>`
    }

    ${
      showCreateNoteModal &&
      jsx`<${ModalPortal} onClose=${() => setShowCreateNoteModal(false)}>
        <form
          onSubmit=${handleCreateManualNote}
          className="ag-modal ag-modal-dialog max-w-2xl p-5 sm:p-6 space-y-4 overflow-y-auto animate-pop">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-slate-900">Guardar novo HTML ou Anotação</h3>
            <button
              type="button"
              onClick=${() => setShowCreateNoteModal(false)}
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">
              <${X} className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Título</label>
              <input
                type="text"
                required
                value=${noteTitle}
                onChange=${(e) => setNoteTitle(e.target.value)}
                placeholder="Ex.: Resumo Ciclo de Krebs"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none" />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Pasta / Subpasta (opcional)</label>
              <input
                type="text"
                list="farolingo-material-folders-list"
                value=${noteFolder}
                onChange=${(e) => setNoteFolder(e.target.value)}
                placeholder="Ex.: Biologia::Bioquímica"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none" />
              <datalist id="farolingo-material-folders-list">
                ${tree.allFolderPaths.map((fp) => jsx`<option key=${fp} value=${fp} />`)}
              </datalist>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick=${() => setNoteKind('html')}
              className=${`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                noteKind === 'html'
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-200 text-slate-600'
              }`}>
              Página HTML completa
            </button>
            <button
              type="button"
              onClick=${() => setNoteKind('markdown')}
              className=${`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                noteKind === 'markdown'
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-200 text-slate-600'
              }`}>
              Texto / Fórmulas LaTeX
            </button>
          </div>

          <div>
            <textarea
              rows=${10}
              required
              value=${noteContent}
              onChange=${(e) => setNoteContent(e.target.value)}
              placeholder=${
                noteKind === 'html'
                  ? 'Cole aqui seu código <!DOCTYPE html>... ou bloco HTML estilizado...'
                  : 'Escreva seu resumo... Fórmulas entre $...$ ou $$...$$ são renderizadas automaticamente.'
              }
              className="w-full p-3.5 rounded-xl border border-slate-200 font-mono text-xs leading-relaxed text-slate-800 focus:border-indigo-500 focus:outline-none" />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick=${() => setShowCreateNoteModal(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
              <${Check} className="w-3.5 h-3.5" />
              Salvar e abrir
            </button>
          </div>
        </form>
      </${ModalPortal}>`
    }

    ${
      movingItem &&
      jsx`<${ModalPortal} onClose=${() => setMovingItem(null)}>
        <form
          onSubmit=${handleSaveMoveOrRename}
          className="ag-modal ag-modal-dialog max-w-md p-5 sm:p-6 space-y-4 overflow-y-auto animate-pop">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-slate-900">
              ${movingItem.type === 'folder' ? 'Renomear ou mover pasta' : 'Organizar material'}
            </h3>
            <button
              type="button"
              onClick=${() => setMovingItem(null)}
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">
              <${X} className="w-4 h-4" />
            </button>
          </div>

          ${
            movingItem.type === 'item' &&
            jsx`<div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Título</label>
              <input
                type="text"
                required
                value=${moveTargetTitle}
                onChange=${(e) => setMoveTargetTitle(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none" />
            </div>`
          }

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              ${movingItem.type === 'folder' ? 'Novo caminho da pasta' : 'Pasta de destino (deixe vazio para a raiz)'}
            </label>
            <input
              type="text"
              list="farolingo-move-folders-list"
              value=${moveTargetFolder}
              onChange=${(e) => setMoveTargetFolder(e.target.value)}
              placeholder="Ex.: Química::Orgânica"
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none" />
            <datalist id="farolingo-move-folders-list">
              ${tree.allFolderPaths.map((fp) => jsx`<option key=${fp} value=${fp} />`)}
            </datalist>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick=${() => setMovingItem(null)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer">
              Salvar
            </button>
          </div>
        </form>
      </${ModalPortal}>`
    }

    ${
      confirmDeleteFolder &&
      jsx`<${ModalPortal} onClose=${() => setConfirmDeleteFolder('')}>
        <div className="ag-modal ag-modal-dialog max-w-md p-5 sm:p-6 space-y-4 overflow-y-auto animate-pop">
          <h3 className="text-base font-bold text-slate-900">Mover pasta para a Lixeira?</h3>
          <p className="text-xs sm:text-sm text-slate-600">
            Todos os arquivos dentro de <strong>${formatFolderBreadcrumb(confirmDeleteFolder)}</strong> irão para a Lixeira e poderão ser restaurados quando quiser.
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick=${() => setConfirmDeleteFolder('')}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">
              Cancelar
            </button>
            <button
              type="button"
              onClick=${() => handleConfirmDeleteFolder(confirmDeleteFolder)}
              className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer">
              Mover para Lixeira
            </button>
          </div>
        </div>
      </${ModalPortal}>`
    }

    ${
      activeViewerId &&
      jsx`<${MaterialViewerModal}
        materialId=${activeViewerId}
        onClose=${() => setActiveViewerId(null)}
        onUpdated=${async () => {
          await loadMaterials();
          await onRefreshBootstrap?.();
        }} />`
    }
  </div>`;
}

registerOnAG({ MaterialsView });
