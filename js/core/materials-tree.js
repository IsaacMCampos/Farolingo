/**
 * ============================================================================
 * FAROLINGO — Árvore de Pastas e Preparação de Materiais de Estudo
 * Arquivo: js/core/materials-tree.js
 * ============================================================================
 *
 * Organiza HTMLs de anotação, PDFs, resumos em Markdown/LaTeX e imagens em
 * pastas e subpastas (`Matéria::Frente::Assunto`), exatamente como os baralhos,
 * garantindo leitura e renderização nítida tanto no celular quanto no desktop.
 */

import { registerOnAG } from '../env.js';
import { SANDBOX_CSP_META } from '../utils/html-sanitizer.js';
import { renderMaterialHtmlMath } from '../utils/latex-render.js';

/**
 * Normaliza caminhos de pastas aceitando tanto `::` (padrão Anki/Farolingo)
 * quanto barras `/` ou `\`, removendo espaços duplicados nas bordas.
 * Exemplo: `" Biologia / Citologia :: Membrana "` -> `"Biologia::Citologia::Membrana"`
 */
export function normalizeMaterialFolderPath(rawPath = '') {
  return String(rawPath || '')
    .replace(/[\\/]+/g, '::')
    .split('::')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('::');
}

/** Formata o tamanho de um arquivo de forma simples (B, KB, MB). */
export function formatBytesHuman(bytes = 0) {
  const n = Math.max(0, Number(bytes || 0));
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/**
 * Identifica o tipo de material pelo nome do arquivo ou MIME type.
 * Tipos principais persistidos: `'html' | 'pdf' | 'markdown' | 'image'`
 * (arquivos `.docx` e `.pptx` são convertidos na importação para HTML limpo de leitura).
 */
export function detectMaterialKind(fileName = '', mimeType = '') {
  const lower = String(fileName || '').trim().toLowerCase();
  const mime = String(mimeType || '').trim().toLowerCase();

  if (lower.endsWith('.html') || lower.endsWith('.htm') || mime === 'text/html') {
    return 'html';
  }
  if (lower.endsWith('.pdf') || mime === 'application/pdf') {
    return 'pdf';
  }
  if (
    /\.(png|jpe?g|webp|gif|svg|bmp)$/i.test(lower) ||
    mime.startsWith('image/')
  ) {
    return 'image';
  }
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.pptx')) return 'pptx';
  return 'markdown';
}

/** Retorna rótulo curto e amigável para cada formato de material. */
export function getMaterialKindMeta(kind = 'html') {
  if (kind === 'html') {
    return { badge: 'HTML', label: 'Página HTML', tone: 'indigo' };
  }
  if (kind === 'pdf') {
    return { badge: 'PDF', label: 'Documento PDF', tone: 'rose' };
  }
  if (kind === 'image') {
    return { badge: 'IMG', label: 'Imagem / Esquema', tone: 'amber' };
  }
  return { badge: 'NOTA', label: 'Anotação / Texto', tone: 'emerald' };
}

/** Extrai um trecho curto de texto limpo para busca e pré-visualização discreta. */
export function extractMaterialPreviewSnippet(kind, content = '') {
  if (kind === 'pdf' || kind === 'image') return '';
  const plain = String(content || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.slice(0, 180);
}

/**
 * Prepara o código HTML para renderização fiel em `<iframe>` tanto no Desktop
 * quanto em telas estreitas de celular, sem modificar o arquivo salvo pelo usuário:
 *   - Envolve fragmentos parciais em um documento HTML5 UTF-8 completo
 *   - Garante `<meta name="viewport">` para não ficar minúsculo no celular
 *   - Opcionalmente aplica adaptação responsiva suave para tabelas, imagens e blocos largos
 *   - Suporta escala de zoom contínua (`zoomPct`)
 */
export function buildResponsiveHtmlDocument(
  rawHtml = '',
  { fitMobile = true, zoomPct = 100 } = {},
) {
  const raw = String(rawHtml || '');
  const src = renderMaterialHtmlMath(raw);
  const mathStyles = src === raw ? '' : String(globalThis.KATEX_CSS || '').replace(/<\/style/gi, '<\\/style');
  const safeZoom = Math.max(50, Math.min(220, Number(zoomPct || 100)));
  const zoomStyle =
    safeZoom !== 100
      ? `html { zoom: ${(safeZoom / 100).toFixed(2)}; }`
      : '';

  const sandboxStorageShim = `<script id="farolingo-sandbox-storage-shim">
(function(){
  function memStore(){
    var m = Object.create(null);
    return {
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
      setItem: function(k, v){ m[String(k)] = String(v); },
      removeItem: function(k){ delete m[String(k)]; },
      clear: function(){ m = Object.create(null); },
      key: function(i){ return Object.keys(m)[i] || null; },
      get length(){ return Object.keys(m).length; }
    };
  }
  try { void window.localStorage.length; } catch (_) {
    try { Object.defineProperty(window, 'localStorage', { value: memStore(), configurable: true }); } catch (_) {}
  }
  try { void window.sessionStorage.length; } catch (_) {
    try { Object.defineProperty(window, 'sessionStorage', { value: memStore(), configurable: true }); } catch (_) {}
  }
})();
</script>`;

  const responsiveHelperCss = `
${sandboxStorageShim}
${mathStyles ? `<style id="farolingo-material-math">${mathStyles}</style>` : ''}
<style id="farolingo-material-helper">
  *, *::before, *::after { box-sizing: border-box; }
  html { min-height: 100%; -webkit-text-size-adjust: 100%; ${zoomStyle} }
  body { min-height: 100vh; margin-bottom: 0; }
  ${
    fitMobile
      ? `
  body { overflow-wrap: break-word; word-break: normal; max-width: 100%; }
  img, svg, video, canvas, iframe { max-width: 100% !important; height: auto; }
  pre, code { max-width: 100%; overflow-x: auto; }
  table { display: block; max-width: 100%; overflow-x: auto; }
  `
      : ''
  }
</style>`.trim();

  const viewportMeta =
    '<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0">';

  const hasHtmlTag = /<html[\s>]/i.test(src);
  if (!hasHtmlTag) {
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  ${SANDBOX_CSP_META}
  ${viewportMeta}
  <style>
    body {
      margin: 0;
      padding: 1.25rem clamp(1rem, 3vw, 2.25rem);
      font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
      line-height: 1.65;
      color: #0f172a;
      background: #ffffff;
    }
  </style>
  ${responsiveHelperCss}
</head>
<body>
${src}
</body>
</html>`;
  }

  let output = src;
  // A política precisa aparecer antes de qualquer script/recurso do documento
  // original; políticas posteriores apenas restringem ainda mais.
  if (/<head[\s>]/i.test(output)) {
    output = output.replace(/<head([^>]*)>/i, `<head$1>\n${SANDBOX_CSP_META}`);
  } else {
    output = output.replace(/<html([^>]*)>/i, `<html$1><head>${SANDBOX_CSP_META}</head>`);
  }
  if (!/<meta[^>]+name=["']viewport["']/i.test(output)) {
    if (/<head[\s>]/i.test(output)) {
      output = output.replace(/<head([^>]*)>/i, `<head$1>\n${viewportMeta}`);
    } else {
      output = output.replace(/<html([^>]*)>/i, `<html$1><head>${viewportMeta}</head>`);
    }
  }

  if (!/<meta[^>]+charset=/i.test(output)) {
    output = output.replace(/<head([^>]*)>/i, '<head$1>\n<meta charset="UTF-8">');
  }

  if (/<\/head>/i.test(output)) {
    output = output.replace(/<\/head>/i, () => `${responsiveHelperCss}\n</head>`);
  } else {
    output = `${responsiveHelperCss}\n${output}`;
  }

  return output;
}

/**
 * Monta a estrutura hierárquica completa de pastas e subpastas dos materiais,
 * contemplando tanto pastas que já têm arquivos quanto pastas vazias recém-criadas.
 */
export function buildMaterialsFolderTree(materials = [], explicitFolders = []) {
  const folderMap = new Map();

  function ensureFolderNode(rawFolderPath) {
    const clean = normalizeMaterialFolderPath(rawFolderPath);
    if (!clean) return null;
    const parts = clean.split('::');
    let parentNode = null;
    let acc = '';

    for (let i = 0; i < parts.length; i++) {
      acc = i === 0 ? parts[0] : `${acc}::${parts[i]}`;
      let node = folderMap.get(acc);
      if (!node) {
        node = {
          name: parts[i],
          fullPath: acc,
          depth: i,
          childrenMap: new Map(),
          children: [],
          directItems: [],
          totalItemsCount: 0,
        };
        folderMap.set(acc, node);
        if (parentNode) {
          parentNode.childrenMap.set(acc, node);
        }
      }
      parentNode = node;
    }
    return parentNode;
  }

  for (const folderPath of explicitFolders || []) {
    ensureFolderNode(folderPath);
  }

  const rootItems = [];
  for (const item of materials || []) {
    const folderPath = normalizeMaterialFolderPath(item.folder || '');
    if (!folderPath) {
      rootItems.push(item);
    } else {
      const node = ensureFolderNode(folderPath);
      if (node) node.directItems.push(item);
    }
  }

  function finalizeNode(node) {
    node.children = Array.from(node.childrenMap.values())
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
      .map(finalizeNode);

    node.directItems.sort((a, b) => {
      if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
      return String(a.title || '').localeCompare(String(b.title || ''), 'pt-BR');
    });

    const childTotal = node.children.reduce((acc, ch) => acc + ch.totalItemsCount, 0);
    node.totalItemsCount = node.directItems.length + childTotal;
    delete node.childrenMap;
    return node;
  }

  const rootFolders = Array.from(folderMap.values())
    .filter((n) => n.depth === 0)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
    .map(finalizeNode);

  rootItems.sort((a, b) => {
    if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
    return String(a.title || '').localeCompare(String(b.title || ''), 'pt-BR');
  });

  return {
    rootFolders,
    rootItems,
    allFolderPaths: Array.from(folderMap.keys()).sort((a, b) => a.localeCompare(b, 'pt-BR')),
    findFolder(targetPath) {
      const clean = normalizeMaterialFolderPath(targetPath);
      if (!clean) return null;
      let queue = [...rootFolders];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (cur.fullPath === clean) return cur;
        if (clean.startsWith(`${cur.fullPath}::`)) {
          queue = [...cur.children];
        }
      }
      return null;
    },
  };
}

registerOnAG({
  buildMaterialsFolderTree,
  buildResponsiveHtmlDocument,
  detectMaterialKind,
  extractMaterialPreviewSnippet,
  formatBytesHuman,
  getMaterialKindMeta,
  normalizeMaterialFolderPath,
});
