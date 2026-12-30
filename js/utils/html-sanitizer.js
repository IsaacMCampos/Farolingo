/**
 * ============================================================================
 * FAROLINGO — Sanitizador Estrutural Allowlist (HTML / SVG / MathML / CSS)
 * Arquivo: js/utils/html-sanitizer.js
 * ============================================================================
 *
 * Protege todos os pontos de renderização rica (`RichMathText`, `svgToDataUri`,
 * cartões de oclusão, temas importados e pré-visualizações) contra:
 *   - XSS clássico (`<script>`, `<iframe>`, `on*=`, `srcdoc=`, `formaction=`)
 *   - Ofuscação por entidades decimais/hexadecimais sem ponto-e-vírgula, tabs,
 *     quebras de linha, bytes nulos ou atributos sem aspas (`href=javascript:...`)
 *   - Vetores SVG/MathML (`<foreignObject>`, `<animate>`, `<set>`, `<animateTransform>`,
 *     `<use href="https://...">`, `xlink:href="javascript:..."`)
 *   - Injeção CSS (`expression()`, `url(...)`, `@import`, `-moz-binding`, `behavior:`)
 */

import { registerOnAG } from '../env.js';

export function escapeHtmlText(value = '') {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeHtmlAttr(value = '') {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const NAMED_ENTITIES = {
  colon: ':',
  tab: '\t',
  newline: '\n',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  sol: '/',
  bsol: '\\',
  lpar: '(',
  rpar: ')',
};

/**
 * Decodifica entidades HTML (nomeadas, decimais e hexadecimais, mesmo sem `;` final)
 * e remove caracteres de controle ASCII (<= 0x20) para inspecionar esquemas reais.
 */
export const SANDBOX_CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; worker-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">`;

export function decodeEntitiesAndStripControls(raw = '') {
  let s = String(raw ?? '');
  for (let pass = 0; pass < 3; pass++) {
    const next = s
      .replace(/&#x([0-9a-fA-F]{1,6});?/g, (_, hex) => {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#0*([0-9]{1,7});?/g, (_, dec) => {
        const cp = parseInt(dec, 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      })
      .replace(/&([a-zA-Z]{2,12});?/g, (full, name) => {
        const lower = name.toLowerCase();
        return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
          ? NAMED_ENTITIES[lower]
          : full;
      });
    if (next === s) break;
    s = next;
  }
  return s.replace(/[\u0000-\u0020\u007f-\u009f]+/g, '');
}

/**
 * Verifica se uma URL é segura para `href`, `src` ou `xlink:href`.
 */
export function isSafeUrlScheme(
  rawUrl = '',
  { allowDataImage = true, allowDataAudio = true, allowExternalHttp = true, allowBlob = false } = {},
) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return true;

  const normalized = decodeEntitiesAndStripControls(trimmed).toLowerCase();
  if (!normalized) return true;

  // Âncoras locais e caminhos relativos simples (sem protocolo nem // externo disfarçado).
  if (normalized.startsWith('#')) return true;
  if (
    !normalized.includes(':') &&
    !normalized.startsWith('//') &&
    !normalized.startsWith('\\\\')
  ) {
    return true;
  }

  if (normalized.startsWith('data:')) {
    if (
      allowDataImage &&
      /^data:image\/(?:png|jpeg|jpg|webp|gif|bmp|avif)(?:;charset=[a-z0-9-]+)?;base64,[a-z0-9+/=%]+$/i.test(
        normalized,
      )
    ) {
      return true;
    }
    if (allowDataImage && /^data:image\/svg\+xml(?:(?:;charset=[a-z0-9-]+)|(?:;utf8))?(?:;base64)?,/i.test(trimmed)) {
      // SVG em Data URI é um contexto especialmente perigoso: valida o
      // conteúdo decodificado e proíbe qualquer referência externa ou aktif.
      try {
        const commaIdx = trimmed.indexOf(',');
        const meta = trimmed.slice(0, commaIdx).toLowerCase();
        const rawPayload = trimmed.slice(commaIdx + 1);
        const payload = decodeURIComponent(rawPayload);
        const decodedSvg = meta.includes(';base64')
          ? typeof atob === 'function'
            ? atob(payload.replace(/\s/g, ''))
            : Buffer.from(payload.replace(/\s/g, ''), 'base64').toString('utf8')
          : payload;
        const rawCheck = decodeEntitiesAndStripControls(decodedSvg).toLowerCase();
        if (
          rawCheck.includes('<script') ||
          rawCheck.includes('<iframe') ||
          rawCheck.includes('<foreignobject') ||
          rawCheck.includes('<image') ||
          rawCheck.includes('javascript:') ||
          rawCheck.includes('data:text/html') ||
          rawCheck.includes('blob:') ||
          /<[a-z][^>]*\bon[a-z]+\s*=/i.test(decodedSvg) ||
          /(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/|data:|blob:)/i.test(decodedSvg) ||
          /(?:url|image-set)\s*\(/i.test(decodedSvg)
        ) {
          return false;
        }
        const cleanSvg = sanitizeSvgMarkup(decodedSvg);
        const check = decodeEntitiesAndStripControls(cleanSvg).toLowerCase();
        if (
          !check.includes('<svg') ||
          check.includes('<script') ||
          check.includes('<iframe') ||
          check.includes('<foreignobject') ||
          check.includes('<image') ||
          check.includes('javascript:') ||
          check.includes('data:text/html') ||
          check.includes('blob:') ||
          /<[a-z][^>]*\bon[a-z]+\s*=/i.test(cleanSvg) ||
          /(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/|data:|blob:)/i.test(cleanSvg) ||
          /(?:url|image-set)\s*\(/i.test(cleanSvg)
        ) {
          return false;
        }
        return true;
      } catch {
        return false;
      }
    }
    if (
      allowDataAudio &&
      /^data:audio\/(?:mpeg|mp3|ogg|wav|webm|aac|mp4);base64,[a-z0-9+/=%]+$/i.test(normalized)
    ) {
      return true;
    }
    return false;
  }

  // Blob URLs são origin-bound, mas não devem ser aceitos genericamente em
  // HTML importado. Chamadas que realmente precisam deles devem opt-in
  // explicitamente e validar a origem do objeto.
  if (normalized.startsWith('blob:')) return allowBlob;

  if (allowExternalHttp && (normalized.startsWith('https://') || normalized.startsWith('http://'))) {
    return true;
  }

  if (normalized.startsWith('mailto:')) return true;

  return false;
}

function sanitizeSrcset(rawValue = '') {
  const candidates = String(rawValue ?? '').split(',');
  const safe = [];
  for (const candidate of candidates) {
    const match = /^\s*(\S+)(?:\s+(\d+(?:\.\d+)?[wx]))?\s*$/.exec(candidate);
    if (!match) continue;
    const [, url, descriptor] = match;
    if (!isSafeUrlScheme(url, { allowExternalHttp: false, allowBlob: false })) continue;
    if (descriptor && !/^(?:\d+(?:\.\d+)?[wx])$/.test(descriptor)) continue;
    safe.push(`${url}${descriptor ? ` ${descriptor}` : ''}`);
  }
  return safe.join(', ');
}

/**
 * Sanitiza declarações CSS inline (`style="..."`), bloqueando `url(...)`,
 * `expression(...)`, `@import`, `-moz-binding` e `behavior:`.
 */
function splitCssDeclarations(input = '') {
  const declarations = [];
  let start = 0;
  let quote = '';
  let depth = 0;
  let comment = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1] || '';
    if (comment) {
      if (ch === '*' && next === '/') {
        comment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\' && next) i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '*') {
      comment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    else if (ch === ';' && depth === 0) {
      declarations.push(input.slice(start, i));
      start = i + 1;
    }
  }
  declarations.push(input.slice(start));
  return declarations;
}

function cssDeclIsDangerous(value = '') {
  const inspected = decodeEntitiesAndStripControls(value).toLowerCase();
  return (
    /(?:url|image-set|image|src|expression|binding|behavior)\s*\(/.test(inspected) ||
    /@import\b/.test(inspected) ||
    /(?:javascript|vbscript|data\s*:\s*text\/|data\s*:\s*image\/svg|blob\s*:|file\s*:|https?\s*:|\/\/)/.test(inspected) ||
    /<\/?(?:style|script)\b/i.test(inspected) ||
    /-moz-binding\s*:/.test(inspected) ||
    /behavior\s*:/.test(inspected)
  );
}

export function sanitizeInlineCss(rawStyle = '') {
  const s = String(rawStyle ?? '').trim();
  if (!s) return '';
  return splitCssDeclarations(s)
    .map((decl) => decl.trim())
    .filter((decl) => {
      if (!decl) return false;
      const colon = decl.indexOf(':');
      if (colon <= 0) return false;
      const property = decl.slice(0, colon).trim().toLowerCase();
      if (!/^-?[a-z][a-z0-9-]*$/.test(property) || property.startsWith('--')) return false;
      return !cssDeclIsDangerous(decl.slice(colon + 1));
    })
    .join('; ');
}

/**
 * Sanitiza folhas `<style>` de temas personalizados ou cartões estáticos,
 * bloqueando exfiltração externa (`@import`, `url(http...)`), `expression()` e fechamento `</style>`.
 */
export function sanitizeThemeCss(rawCss = '') {
  let s = String(rawCss ?? '')
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/style/gi, '')
    .replace(/@import\b[^;]*;?/gi, '');
  if (!s.trim()) return '';
  // Folha de tema é fail-closed: se qualquer declaração ou recurso
  // externo/suspeito estiver presente, descartamos a folha inteira em vez de
  // tentar reparar CSS malformado com regex incompleto.
  if (cssDeclIsDangerous(s)) return '';
  s = s.replace(/<[^>]*>/g, '');
  return s;
}

// Tags cujos blocos inteiros (inclusive conteúdo interno) devem ser descartados
const DROP_WITH_CONTENT_TAGS = new Set([
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'noscript',
  'template',
  'foreignobject',
  'animate',
  'animatetransform',
  'animatemotion',
  'set',
  'handler',
  'listener',
]);

// Allowlist ampla e segura: HTML rico + tabelas + KaTeX/MathML + SVG vetorial conceitual
const ALLOWED_TAGS = new Set([
  // Texto e estrutura HTML
  'a', 'abbr', 'article', 'aside', 'audio', 'b', 'bdi', 'bdo', 'blockquote', 'br',
  'caption', 'cite', 'code', 'col', 'colgroup', 'data', 'dd', 'del', 'details', 'dfn',
  'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'header', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'main', 'mark', 'nav',
  'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'section', 'small', 'source',
  'span', 'strong', 'style', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'time', 'tr', 'u', 'ul', 'var', 'wbr',
  // SVG estático/conceitual seguro
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath',
  'mask', 'pattern', 'marker', 'symbol', 'title', 'desc', 'use',
  // MathML (gerado pelo KaTeX para leitores de tela!)
  'math', 'semantics', 'mrow', 'mi', 'mn', 'mo', 'ms', 'mtext', 'mspace', 'msqrt',
  'mroot', 'mfrac', 'msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover',
  'mmultiscripts', 'mprescripts', 'mtable', 'mtr', 'mtd', 'menclose', 'mpadded',
  'mphantom', 'mstyle', 'merror', 'annotation',
]);

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'poster']);

const BLOCKED_ATTR_NAMES = new Set([
  'srcdoc',
  'formaction',
  'action',
  'ping',
  'dynsrc',
  'lowsrc',
  'background',
  'xlink:actuate',
  'contenteditable',
]);

// Case-fixing para elementos/atributos SVG sensíveis a maiúsculas quando serializados
const SVG_TAG_CASE = {
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  clippath: 'clipPath',
};

const SVG_ATTR_CASE = {
  viewbox: 'viewBox',
  preserveaspectratio: 'preserveAspectRatio',
  gradientunits: 'gradientUnits',
  gradienttransform: 'gradientTransform',
  spreadmethod: 'spreadMethod',
  clippathunits: 'clipPathUnits',
  markerwidth: 'markerWidth',
  markerheight: 'markerHeight',
  markerunits: 'markerUnits',
  refx: 'refX',
  refy: 'refY',
  textpath: 'textPath',
  startoffset: 'startOffset',
};

/**
 * Parser de atributos tolerante a HTML malformado (suporta aspas duplas, simples e valores sem aspas).
 */
function parseTagAttributes(attrSource = '') {
  const attrs = [];
  let i = 0;
  const n = attrSource.length;

  while (i < n) {
    while (i < n && /[\s/]/.test(attrSource[i])) i++;
    if (i >= n) break;

    const nameStart = i;
    while (i < n && !/[\s=/>"'`]/.test(attrSource[i])) i++;
    const rawName = attrSource.slice(nameStart, i);
    if (!rawName) {
      i++;
      continue;
    }

    while (i < n && /\s/.test(attrSource[i])) i++;
    let value = '';
    let hasValue = false;

    if (i < n && attrSource[i] === '=') {
      hasValue = true;
      i++;
      while (i < n && /\s/.test(attrSource[i])) i++;
      if (i < n && (attrSource[i] === '"' || attrSource[i] === "'")) {
        const quote = attrSource[i++];
        const valStart = i;
        while (i < n && attrSource[i] !== quote) i++;
        value = attrSource.slice(valStart, i);
        if (i < n && attrSource[i] === quote) i++;
      } else {
        const valStart = i;
        while (i < n && !/[\s>]/.test(attrSource[i])) i++;
        value = attrSource.slice(valStart, i);
      }
    }

    attrs.push({ name: rawName, value, hasValue });
  }
  return attrs;
}

function sanitizeSingleAttribute(tagLower, rawName, rawValue, hasValue) {
  const lower = rawName.toLowerCase().replace(/[\u0000-\u0020]+/g, '');
  if (!lower) return null;

  // Bloqueia qualquer handler de evento (onclick, onload, onerror, onbegin, ontoggle, etc.)
  if (lower.startsWith('on') || BLOCKED_ATTR_NAMES.has(lower)) {
    return null;
  }

  // Permite apenas atributos de nomes limpos
  if (!/^[a-z0-9_:\-]+$/.test(lower)) {
    return null;
  }

  // Em <use>, permite apenas referências internas #id (nunca SVG externo!)
  if (tagLower === 'use' && (lower === 'href' || lower === 'xlink:href')) {
    const cleanRef = decodeEntitiesAndStripControls(rawValue);
    if (!cleanRef.startsWith('#')) return null;
    return `${lower}="${escapeHtmlAttr(rawValue.trim())}"`;
  }

  if ((lower === 'srcset' || lower === 'imagesrcset') && (tagLower === 'img' || tagLower === 'source')) {
    const cleanSrcset = sanitizeSrcset(rawValue);
    return cleanSrcset ? `${lower}="${escapeHtmlAttr(cleanSrcset)}"` : null;
  }
  if (lower === 'srcset' || lower === 'imagesrcset') return null;

  if (URL_ATTRS.has(lower)) {
    const isResourceUrl =
      (tagLower === 'img' || tagLower === 'source' || tagLower === 'audio' || tagLower === 'video' || tagLower === 'track') &&
      (lower === 'src' || lower === 'poster');
    if (!isSafeUrlScheme(rawValue, { allowExternalHttp: !isResourceUrl, allowBlob: false })) {
      return `${lower}="#"`;
    }
    const extraTargetRel =
      tagLower === 'a' && lower === 'href' ? ' rel="noopener noreferrer"' : '';
    return `${lower}="${escapeHtmlAttr(rawValue.trim())}"${extraTargetRel}`;
  }

  if (lower === 'target' && tagLower === 'a') {
    const v = String(rawValue || '').trim().toLowerCase();
    return v === '_blank' ? 'target="_blank"' : null;
  }

  if (lower === 'style') {
    const safeCss = sanitizeInlineCss(rawValue);
    return safeCss ? `style="${escapeHtmlAttr(safeCss)}"` : null;
  }

  const outName = SVG_ATTR_CASE[lower] || lower;
  if (!hasValue) {
    return outName;
  }
  return `${outName}="${escapeHtmlAttr(rawValue)}"`;
}

/**
 * Sanitiza uma string HTML completa usando tokenização estrutural determinística + allowlist.
 * Funciona identicamente em todos os navegadores, WebViews e em Node.js (suíte de testes).
 */
export function sanitizeRichHtml(rawHtml = '') {
  const input = String(rawHtml ?? '');
  if (!input) return '';
  if (!input.includes('<')) return input;

  // Remove comentários HTML que possam esconder condicionais ou vetores mXSS
  const withoutComments = input.replace(/<!--[\s\S]*?(?:-->|$)/g, '');

  let out = '';
  let i = 0;
  const len = withoutComments.length;
  let dropTagName = null;
  let inStyleTag = false;
  let styleBuffer = '';

  while (i < len) {
    const lt = withoutComments.indexOf('<', i);
    if (lt === -1) {
      const tail = withoutComments.slice(i);
      if (!dropTagName) {
        if (inStyleTag) styleBuffer += tail;
        else out += tail;
      }
      break;
    }

    if (lt > i) {
      const textChunk = withoutComments.slice(i, lt);
      if (!dropTagName) {
        if (inStyleTag) styleBuffer += textChunk;
        else out += textChunk;
      }
    }

    // Procura o '>' correspondente respeitando aspas dentro da tag
    let gt = lt + 1;
    let quote = '';
    while (gt < len) {
      const ch = withoutComments[gt];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }

    if (gt >= len) {
      // '<' órfão no fim (ex.: desigualdade matemática não escapada `x < 5`): escapa como texto seguro!
      if (!dropTagName && !inStyleTag) {
        out += '&lt;' + escapeHtmlText(withoutComments.slice(lt + 1));
      }
      break;
    }

    const inner = withoutComments.slice(lt + 1, gt);
    i = gt + 1;

    // Verifica se parece uma tag HTML real (`<tag...` ou `</tag...`) ou apenas `< 5` matemático
    const tagMatch = /^(\/?)\s*([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*)$/.exec(inner);
    if (!tagMatch) {
      if (!dropTagName && !inStyleTag) {
        out += '&lt;' + escapeHtmlText(inner) + '&gt;';
      }
      continue;
    }

    const isClosing = tagMatch[1] === '/';
    const tagLower = tagMatch[2].toLowerCase();
    const rest = tagMatch[3] || '';

    // Se estamos descartando o conteúdo interno de <script>, <iframe>, <foreignObject>, etc.
    if (dropTagName) {
      if (isClosing && tagLower === dropTagName) {
        dropTagName = null;
      }
      continue;
    }

    // Se estamos dentro de <style>, acumula até </style> e sanitiza o CSS inteiro
    if (inStyleTag) {
      if (isClosing && tagLower === 'style') {
        inStyleTag = false;
        const cleanCss = sanitizeThemeCss(styleBuffer).trim();
        styleBuffer = '';
        if (cleanCss) {
          out += `<style>${cleanCss}</style>`;
        }
      } else {
        styleBuffer += `<${inner}>`;
      }
      continue;
    }

    const selfClosing = /\/\s*$/.test(rest) || VOID_TAGS.has(tagLower);

    if (DROP_WITH_CONTENT_TAGS.has(tagLower)) {
      if (!isClosing && !selfClosing) {
        dropTagName = tagLower;
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tagLower)) {
      // Tag desconhecida/não permitida (ex.: <form>, <input>, <marquee>): remove a tag preservando texto interno seguro
      continue;
    }

    if (tagLower === 'style') {
      if (!isClosing && !selfClosing) {
        inStyleTag = true;
        styleBuffer = '';
      }
      continue;
    }

    const outTag = SVG_TAG_CASE[tagLower] || tagLower;
    if (isClosing) {
      if (!VOID_TAGS.has(tagLower)) {
        out += `</${outTag}>`;
      }
      continue;
    }

    const parsedAttrs = parseTagAttributes(rest);
    const safeAttrs = [];
    let hasLoading = false;
    let hasDecoding = false;
    for (const a of parsedAttrs) {
      const lower = a.name.toLowerCase();
      if (lower === 'loading') hasLoading = true;
      if (lower === 'decoding') hasDecoding = true;
      const cleaned = sanitizeSingleAttribute(tagLower, a.name, a.value, a.hasValue);
      if (cleaned) safeAttrs.push(cleaned);
    }

    if (tagLower === 'img') {
      if (!hasDecoding) safeAttrs.push('decoding="async"');
      if (!hasLoading) safeAttrs.push('loading="lazy"');
    }

    const attrStr = safeAttrs.length > 0 ? ' ' + safeAttrs.join(' ') : '';
    out += VOID_TAGS.has(tagLower)
      ? `<${outTag}${attrStr} />`
      : selfClosing && SVG_TAG_CASE[tagLower] !== undefined
        ? `<${outTag}${attrStr} />`
        : selfClosing && tagLower !== 'div' && tagLower !== 'span' && tagLower !== 'p'
          ? `<${outTag}${attrStr} />`
          : `<${outTag}${attrStr}>`;
  }

  return out;
}

/**
 * Sanitiza um bloco `<svg>...</svg>` antes de uso inline ou conversão para Data URI.
 */
export function sanitizeSvgMarkup(rawSvg = '') {
  const clean = sanitizeRichHtml(String(rawSvg ?? '').trim());
  const idx = clean.toLowerCase().indexOf('<svg');
  return idx >= 0 ? clean.slice(idx) : '';
}

export const sanitizeStudyHtml = sanitizeRichHtml;

registerOnAG({
  decodeEntitiesAndStripControls,
  escapeHtmlAttr,
  escapeHtmlText,
  isSafeUrlScheme,
  sanitizeInlineCss,
  sanitizeRichHtml,
  sanitizeStudyHtml,
  sanitizeSvgMarkup,
  sanitizeThemeCss,
});
