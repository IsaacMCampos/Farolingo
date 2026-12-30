/**
 * ============================================================================
 * FAROLINGO — Rotas de "Meus Materiais" (HTMLs, PDFs, Notas e Imagens em Pastas)
 * Arquivo: js/api/routes/16-materials.js
 * ============================================================================
 */

import {
  extractMaterialPreviewSnippet,
  normalizeMaterialFolderPath,
} from '../../core/materials-tree.js';
import { generateUniqueStableId } from '../../core/identity.js';
import { getTrashSummary, moveMaterialsToTrash } from '../../core/trash-bin.js';
import { addRoute } from '../router.js';
import { jsonResponse, saveStateAsync } from '../storage.js';

function ensureMaterialsState(state) {
  if (!Array.isArray(state.materials)) state.materials = [];
  if (!Array.isArray(state.materialFolders)) state.materialFolders = [];
  state.nextMaterialId = Math.max(
    Number(state.nextMaterialId || 1),
    ...state.materials.map((m) => Number(m.id || 0) + 1),
    1,
  );
}

function summarizeMaterial(m) {
  return {
    id: m.id,
    uid: m.uid || '',
    title: m.title || 'Sem título',
    folder: normalizeMaterialFolderPath(m.folder || ''),
    kind: m.kind || 'html',
    mimeType: m.mimeType || 'text/html',
    fileName: m.fileName || '',
    sizeBytes: Number(m.sizeBytes || 0),
    pinned: Boolean(m.pinned),
    previewSnippet: m.previewSnippet || '',
    created_at_ms: Number(m.created_at_ms || 0),
    updated_at_ms: Number(m.updated_at_ms || 0),
  };
}

// Listar metadados de todos os materiais e pastas (rápido, sem trafegar binários grandes)
addRoute(
  ({ pathname, method }) => pathname === '/api/materials' && method === 'GET',
  async ({ nowMs, state }) => {
    ensureMaterialsState(state);
    return jsonResponse({
      materials: state.materials.map(summarizeMaterial),
      folders: state.materialFolders.map(normalizeMaterialFolderPath).filter(Boolean),
      trashSummary: getTrashSummary(state, nowMs),
    });
  },
);

// Obter o conteúdo completo de um material específico para abrir no visualizador
addRoute(
  ({ pathname, method }) =>
    /^\/api\/materials\/\d+$/.test(pathname) && method === 'GET',
  async ({ pathname, state }) => {
    ensureMaterialsState(state);
    const id = Number(pathname.split('/')[3]);
    const found = state.materials.find((m) => m.id === id);
    if (!found) return jsonResponse({ error: 'Material não encontrado.' }, 404);
    return jsonResponse({ material: found });
  },
);

// Criar 1 ou vários materiais (upload de .html, .pdf, .md, imagens ou nota escrita)
addRoute(
  ({ pathname, method }) => pathname === '/api/materials' && method === 'POST',
  async ({ body, nowMs, state }) => {
    ensureMaterialsState(state);
    const incomingList = Array.isArray(body?.items) ? body.items : [body];
    const created = [];

    for (let idx = 0; idx < incomingList.length; idx++) {
      const raw = incomingList[idx] || {};
      const title = String(raw.title || raw.fileName || 'Novo Material')
        .replace(/\.(html?|pdf|md|txt|docx|pptx)$/i, '')
        .trim() || 'Novo Material';
      const folder = normalizeMaterialFolderPath(raw.folder || '');
      const kind = ['html', 'pdf', 'markdown', 'image'].includes(raw.kind)
        ? raw.kind
        : 'html';
      const content = typeof raw.content === 'string' ? raw.content : '';
      const dataBase64 = typeof raw.dataBase64 === 'string' ? raw.dataBase64 : '';
      const computedSize =
        Number(raw.sizeBytes || 0) ||
        (dataBase64 ? Math.round((dataBase64.length * 3) / 4) : content.length);

      const id = state.nextMaterialId++;
      const record = {
        id,
        uid: generateUniqueStableId('mat', state.materials, 'uid'),
        title,
        folder,
        kind,
        mimeType:
          raw.mimeType ||
          (kind === 'pdf'
            ? 'application/pdf'
            : kind === 'html'
              ? 'text/html'
              : kind === 'image'
                ? 'image/png'
                : 'text/markdown'),
        fileName: String(raw.fileName || ''),
        sizeBytes: computedSize,
        pinned: Boolean(raw.pinned),
        content,
        dataBase64,
        previewSnippet: extractMaterialPreviewSnippet(kind, content),
        created_at_ms: nowMs,
        updated_at_ms: nowMs,
      };

      state.materials.push(record);
      if (folder && !state.materialFolders.includes(folder)) {
        state.materialFolders.push(folder);
      }
      created.push(summarizeMaterial(record));
    }

    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      created,
      material: created[0] || null,
    });
  },
);

// Editar título, pasta, fixação ou conteúdo de um material
addRoute(
  ({ pathname, method }) =>
    /^\/api\/materials\/\d+$/.test(pathname) && method === 'PUT',
  async ({ pathname, body, nowMs, state }) => {
    ensureMaterialsState(state);
    const id = Number(pathname.split('/')[3]);
    const target = state.materials.find((m) => m.id === id);
    if (!target) return jsonResponse({ error: 'Material não encontrado.' }, 404);

    if (body.title !== undefined) {
      const nextTitle = String(body.title).trim();
      if (nextTitle) target.title = nextTitle;
    }
    if (body.folder !== undefined) {
      const nextFolder = normalizeMaterialFolderPath(body.folder);
      target.folder = nextFolder;
      if (nextFolder && !state.materialFolders.includes(nextFolder)) {
        state.materialFolders.push(nextFolder);
      }
    }
    if (body.pinned !== undefined) {
      target.pinned = Boolean(body.pinned);
    }
    if (body.content !== undefined) {
      target.content = String(body.content);
      target.sizeBytes = target.content.length;
      target.previewSnippet = extractMaterialPreviewSnippet(target.kind, target.content);
    }

    target.updated_at_ms = nowMs;
    await saveStateAsync(state);
    return jsonResponse({ ok: true, material: target });
  },
);

// Mover material individual para a Lixeira
addRoute(
  ({ pathname, method }) =>
    /^\/api\/materials\/\d+$/.test(pathname) && method === 'DELETE',
  async ({ pathname, nowMs, state }) => {
    ensureMaterialsState(state);
    const id = Number(pathname.split('/')[3]);
    const removed = moveMaterialsToTrash(state, [id], nowMs);
    if (!removed) return jsonResponse({ error: 'Material não encontrado.' }, 404);
    await saveStateAsync(state);
    return jsonResponse({ ok: true, movedToTrash: true });
  },
);

// Criar nova pasta ou subpasta vazia (`Biologia::Citologia`)
addRoute(
  ({ pathname, method }) => pathname === '/api/materials/folders/create' && method === 'POST',
  async ({ body, nowMs, state }) => {
    ensureMaterialsState(state);
    const folder = normalizeMaterialFolderPath(body?.folder || '');
    if (!folder) return jsonResponse({ error: 'Informe o nome da pasta.' }, 400);
    if (!state.materialFolderCreatedAt || typeof state.materialFolderCreatedAt !== 'object') {
      state.materialFolderCreatedAt = {};
    }
    state.materialFolderCreatedAt[folder] = nowMs;
    if (state.deletedMaterialFolders && state.deletedMaterialFolders[folder]) {
      delete state.deletedMaterialFolders[folder];
    }
    if (!state.materialFolders.includes(folder)) {
      state.materialFolders.push(folder);
    }
    await saveStateAsync(state);
    return jsonResponse({ ok: true, folder });
  },
);

// Renomear ou mover pasta inteira (atualiza subpastas e materiais internos)
addRoute(
  ({ pathname, method }) => pathname === '/api/materials/folders/move' && method === 'POST',
  async ({ body, nowMs, state }) => {
    ensureMaterialsState(state);
    const fromPrefix = normalizeMaterialFolderPath(body?.fromPrefix || '');
    const toPrefix = normalizeMaterialFolderPath(body?.toPrefix || '');
    if (!fromPrefix) return jsonResponse({ error: 'Pasta de origem inválida.' }, 400);

    if (!state.deletedMaterialFolders || typeof state.deletedMaterialFolders !== 'object') {
      state.deletedMaterialFolders = {};
    }
    if (!state.materialFolderCreatedAt || typeof state.materialFolderCreatedAt !== 'object') {
      state.materialFolderCreatedAt = {};
    }

    let updatedItems = 0;
    for (const mat of state.materials) {
      const cur = normalizeMaterialFolderPath(mat.folder || '');
      if (cur === fromPrefix) {
        mat.folder = toPrefix;
        mat.updated_at_ms = nowMs;
        updatedItems += 1;
      } else if (cur.startsWith(`${fromPrefix}::`)) {
        const suffix = cur.slice(fromPrefix.length + 2);
        mat.folder = toPrefix ? `${toPrefix}::${suffix}` : suffix;
        mat.updated_at_ms = nowMs;
        updatedItems += 1;
      }
    }

    if (fromPrefix !== toPrefix) {
      state.deletedMaterialFolders[fromPrefix] = nowMs;
    }

    const nextFolders = new Set();
    for (const rawF of state.materialFolders) {
      const cur = normalizeMaterialFolderPath(rawF);
      if (!cur) continue;
      if (cur === fromPrefix) {
        if (fromPrefix !== toPrefix) state.deletedMaterialFolders[cur] = nowMs;
        if (toPrefix) {
          nextFolders.add(toPrefix);
          state.materialFolderCreatedAt[toPrefix] = nowMs;
          delete state.deletedMaterialFolders[toPrefix];
        }
      } else if (cur.startsWith(`${fromPrefix}::`)) {
        if (fromPrefix !== toPrefix) state.deletedMaterialFolders[cur] = nowMs;
        const suffix = cur.slice(fromPrefix.length + 2);
        const mapped = toPrefix ? `${toPrefix}::${suffix}` : suffix;
        if (mapped) {
          nextFolders.add(mapped);
          state.materialFolderCreatedAt[mapped] = nowMs;
          delete state.deletedMaterialFolders[mapped];
        }
      } else {
        nextFolders.add(cur);
      }
    }
    if (toPrefix) {
      nextFolders.add(toPrefix);
      state.materialFolderCreatedAt[toPrefix] = nowMs;
      delete state.deletedMaterialFolders[toPrefix];
    }
    state.materialFolders = Array.from(nextFolders);

    await saveStateAsync(state);
    return jsonResponse({ ok: true, updatedItems });
  },
);

// Excluir pasta inteira (envia materiais internos para a Lixeira com segurança)
addRoute(
  ({ pathname, method }) => pathname === '/api/materials/folders/delete' && method === 'POST',
  async ({ body, nowMs, state }) => {
    ensureMaterialsState(state);
    const prefix = normalizeMaterialFolderPath(body?.prefix || '');
    if (!prefix) return jsonResponse({ error: 'Pasta inválida.' }, 400);

    const idsToTrash = state.materials
      .filter((m) => {
        const cur = normalizeMaterialFolderPath(m.folder || '');
        return cur === prefix || cur.startsWith(`${prefix}::`);
      })
      .map((m) => m.id);

    const knownFolders = [
      ...state.materialFolders,
      ...Object.keys(state.materialFolderCreatedAt || {}),
      ...state.materials.map((m) => m.folder || ''),
    ].map(normalizeMaterialFolderPath).filter(Boolean);
    const folderExists = knownFolders.some(
      (folder) => folder === prefix || folder.startsWith(`${prefix}::`),
    );
    if (!folderExists && idsToTrash.length === 0) {
      return jsonResponse({ error: 'Pasta não encontrada.' }, 404);
    }

    moveMaterialsToTrash(state, idsToTrash, nowMs);
    if (!state.deletedMaterialFolders || typeof state.deletedMaterialFolders !== 'object') {
      state.deletedMaterialFolders = {};
    }
    state.deletedMaterialFolders[prefix] = nowMs;
    for (const f of state.materialFolders) {
      const clean = normalizeMaterialFolderPath(f);
      if (clean.startsWith(`${prefix}::`)) {
        state.deletedMaterialFolders[clean] = nowMs;
      }
    }
    state.materialFolders = state.materialFolders
      .map(normalizeMaterialFolderPath)
      .filter((f) => f && f !== prefix && !f.startsWith(`${prefix}::`));

    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      movedToTrash: true,
      deletedMaterialsCount: idsToTrash.length,
    });
  },
);
