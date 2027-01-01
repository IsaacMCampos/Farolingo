import { registerOnAG } from '../env.js';
import { repairCorruptedLatexControlChars, unwrapAllClozeText } from '../core/math-text.js';
import { sanitizeRichHtml, sanitizeSvgMarkup, sanitizeThemeCss } from './html-sanitizer.js';

const NAKED_LATEX_CMDS =
  'Delta|Gamma|Lambda|Omega|Phi|Pi|Psi|Sigma|Theta|Upsilon|Xi|' +
  'alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|' +
  'frac|dfrac|tfrac|sqrt|sum|prod|int|oint|lim|infty|partial|nabla|' +
  'pm|mp|times|div|cdot|ast|star|circ|bullet|degree|' +
  'leq|le|geq|ge|neq|ne|approx|equiv|cong|sim|propto|' +
  'rightarrow|leftarrow|leftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|implies|iff|impliedby|to|mapsto|' +
  'overrightarrow|overleftarrow|vec|hat|widehat|bar|overline|underline|tilde|widetilde|dot|ddot|' +
  'text|mathrm|mathbf|mathit|mathsf|mathcal|mathbb|ce|' +
  'sin|cos|tan|cot|sec|csc|ln|log|exp|binom|' +
  'forall|exists|in|notin|subset|subseteq|cup|cap|emptyset|therefore|because|angle|perp|parallel|triangle';

const NAKED_CMD_REGEX = new RegExp(
  `(\\\\(?:${NAKED_LATEX_CMDS})(?![A-Za-z])(?:\\s*\\{(?:[^{}]|\\{[^{}]*\\})*\\})*(?:\\s*[_^]\\s*(?:\\{(?:[^{}]|\\{[^{}]*\\})*\\}|[A-Za-z0-9+\\-]+))*(?:\\s*(?:=|!=|<=|>=|<|>|\\\\(?:neq|leq|geq|approx|equiv|to|rightarrow))\\s*(?:\\\\(?:${NAKED_LATEX_CMDS})(?:\\s*\\{(?:[^{}]|\\{[^{}]*\\})*\\})*|[+\\-]?[A-Za-z0-9]+(?:[_^](?:\\{[^{}]+\\}|[A-Za-z0-9]+))?))*)`,
  'g',
);

/**
 * Detecta tags HTML ricas (exceto <br> simples, que é convertido para quebra estruturada `\n` quando isolado).
 */
const RICH_HTML_WITHOUT_BR_REGEX =
  /<\/?(?:b|strong|i|em|u|s|p|div|span|ul|ol|li|dl|dt|dd|table|thead|tbody|tfoot|tr|th|td|code|pre|blockquote|mark|small|sub|sup|hr|h[1-6]|details|summary|img|svg|ruby|rt|rp|kbd|section|article|header|footer|figure|figcaption)\b[^>]*>/i;

/**
 * Detecta se uma resposta contém controles HTML interativos que devem rodar no Sandbox Interativo.
 */
function hasInteractiveHtmlControls(str = '') {
  const s = String(str ?? '');
  return /<(?:button|input|select|textarea|canvas|script|iframe)\b|data-correct\s*=|data-answer\s*=/i.test(
    s,
  );
}

/**
 * Sanitiza HTML de respostas/perguntas preservando formatação rica (negrito, listas, tabelas, código, SVG, imagens, MathML)
 * e bloqueando vetores XSS/mXSS (<script>, <iframe>, <foreignObject>, <animate>, on* handlers, entidades em javascript:, CSS url()).
 */
function sanitizeSafeHtml(rawHtml = '') {
  return sanitizeRichHtml(rawHtml);
}

const katexRenderCache = new Map();
const MAX_KATEX_CACHE = 800;

function renderKatexCached(cleanedExpr, displayMode) {
  const key = `${displayMode ? 'D' : 'I'}:${cleanedExpr}`;
  const cached = katexRenderCache.get(key);
  if (cached !== undefined) return cached;
  const html = katex.renderToString(cleanedExpr, {
    displayMode,
    throwOnError: false,
    strict: 'ignore',
    output: 'htmlAndMathml',
  });
  if (katexRenderCache.size >= MAX_KATEX_CACHE) {
    const oldestKey = katexRenderCache.keys().next().value;
    if (oldestKey !== undefined) katexRenderCache.delete(oldestKey);
  }
  katexRenderCache.set(key, html);
  return html;
}

/**
 * Decodifica entidades HTML comuns que o Anki Desktop ou HTML escapado inserem dentro de fórmulas ($v &gt; 0$)
 * e protege `%` não-escapado após dígitos/espaços/chaves (`$10%$`, `$\text{Taxa de 10%}$`) para o KaTeX não engolir como comentário!
 */
function cleanLatexExpr(expr = '') {
  let out = String(expr || '')
    .replace(/&gt;/gi, '>')
    .replace(/&lt;/gi, '<')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\\\\([%$&#])/g, '\\$1')
    .trim();

  if (!out.includes('\n')) {
    out = out.replace(/(?<=[\d}\s])(?<!\\)%/g, '\\%');
  }
  return out;
}

/**
 * Converte escapes LaTeX textuais (`\$`, `\%`, `\&`, `\#`) fora de fórmulas em caracteres limpos
 * (ex: `R\$ 1.000,00` -> `R$ 1.000,00` e `10\%` fora de `$...$` -> `10%`).
 */
function unescapePlainTextLatex(str = '') {
  if (!str || !str.includes('\\')) return str;
  return String(str).replace(/\\([%$&#])/g, '$1');
}

/**
 * Protege símbolos monetários (`R$ 1.000,00`, `US$ 50,00`, etc.) escritos SEM barra invertida
 * quando aparecem FORA de blocos matemáticos abertos, evitando que pareiem dois `R$` como fórmula!
 */
function escapeBareCurrenciesOutsideMath(str = '') {
  if (!str || !str.includes('$')) return str;
  let out = '';
  let i = 0;
  let inInline = false;
  let inDisplay = false;

  while (i < str.length) {
    const ch = str[i];
    if (ch === '\\' && i + 1 < str.length) {
      const next = str[i + 1];
      if (next === '[' && !inInline && !inDisplay) inDisplay = true;
      else if (next === ']' && inDisplay) inDisplay = false;
      else if (next === '(' && !inInline && !inDisplay) inInline = true;
      else if (next === ')' && inInline) inInline = false;
      out += str.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (ch === '\n') {
      inInline = false;
      out += ch;
      i++;
      continue;
    }

    if (!inInline && !inDisplay) {
      const prevChar = i > 0 ? str[i - 1] : '';
      if (!/[A-Za-z0-9\\]/.test(prevChar)) {
        const currMatch = /^(R|US|U|C|A|Cr|Cz)\$(?=\s*\d)/.exec(str.slice(i));
        if (currMatch) {
          out += `${currMatch[1]}\\$`;
          i += currMatch[0].length;
          continue;
        }
      }
    }

    if (ch === '$' && str[i + 1] === '$') {
      inDisplay = !inDisplay;
      out += '$$';
      i += 2;
      continue;
    }

    if (ch === '$' && !inDisplay) {
      inInline = !inInline;
      out += '$';
      i++;
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

/**
 * Verifica se o conteúdo entre `$...$` é na verdade texto comum entre dois valores em dólar (ex: `$100 e $200`).
 */
function isFalsePositiveCurrencySpan(cleanedExpr = '') {
  if (!cleanedExpr) return true;
  if (/[\\^_=+\-*/<>{}]/.test(cleanedExpr)) return false;
  return /^\s*\d[\d.,]*\s+[A-Za-zÀ-ÿ]{1,20}(?:\s+[A-Za-zÀ-ÿ0-9ºª.,]+)*\s*$/.test(cleanedExpr);
}

/**
 * Normaliza subscritos/sobrescritos científicos, comandos LaTeX "soltos" (sem cifrão $),
 * marcações {{c1::...}} residuais, quebras `\n` literais e cifrões órfãos para blocos $...$ limpos.
 */
function normalizeAndWrapMath(input = '') {
  const unwrapped = unwrapAllClozeText(String(input ?? ''));
  if (!unwrapped) return '';
  const repaired = escapeBareCurrenciesOutsideMath(unwrapped);

  const placeholders = [];
  const maskToken = (match) => {
    const idx = placeholders.length;
    placeholders.push(match);
    return `\uE000MATH${idx}\uE001`;
  };

  let masked = repaired.replace(
    /((?<!\\)\$\$(?:\\.|[^$\\])+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\\\$\s*\d[\d.,]*|(?<!\\)\$(?!\$)(?:\\.|[^$\\\n])+?\$)/g,
    maskToken,
  );

  // Resgate automático de cifrão órfão (ex: "Fórmula: $\Delta S = S_f - S_0" sem fechar o $)
  if (/(?<!\\)\$/.test(masked)) {
    masked = masked.replace(
      /(?<!\\)\$\s*([^$\n.;!?]+?(?:\\[A-Za-z]+|[_^=])[A-Za-z0-9\\{}^_+\-*/=<> ]*)/g,
      (_, body) => maskToken(`$${body.trim()}$`),
    );
  }

  // 1. Envolve comandos LaTeX soltos fora de $...$ (suporta chaves aninhadas como \frac{\Delta S}{\Delta t} e \vec{v} = 0)
  masked = masked.replace(NAKED_CMD_REGEX, (m) => maskToken(`$${m.trim()}$`));

  // 2. Envolve variáveis científicas com subscrito/sobrescrito curtos fora de $...$
  masked = masked.replace(
    /(?<![A-Za-z0-9_\\])([A-Za-z]{1,2}(?:_(?:\{[^{}]+\}|[A-Za-z0-9]{1,3})|\^(?:\{[^{}]+\}|[A-Za-z0-9+\-]{1,3}))+|\d+\^(?:\{[^{}]+\}|[+\-]?\d+))(?![A-Za-z0-9_])/g,
    (m) => maskToken(`$${m}$`),
  );

  return masked.replace(/\uE000MATH(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)]);
}

const DELIMITED_MATH_REGEX =
  /((?<!\\)\$\$(?:\\.|[^$\\])+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$(?!\$)(?:\\.|[^$\\\n])+?\$)/g;

/**
 * Renderiza LaTeX num trecho de texto puro (sem tags HTML) retornando HTML com KaTeX.
 */
function renderLatexInTextChunk(textChunk = '', delimitedOnly = false) {
  if (!textChunk) return '';
  const normalized = delimitedOnly
    ? escapeBareCurrenciesOutsideMath(repairCorruptedLatexControlChars(textChunk))
    : normalizeAndWrapMath(textChunk);
  if (
    !normalized.includes('$') &&
    !normalized.includes('\\(') &&
    !normalized.includes('\\[') &&
    !normalized.includes('\\')
  ) {
    return normalized;
  }

  let out = '';
  let lastIdx = 0;
  for (const m of normalized.matchAll(DELIMITED_MATH_REGEX)) {
    const start = m.index ?? 0;
    if (start > lastIdx) {
      out += unescapePlainTextLatex(normalized.slice(lastIdx, start));
    }
    const token = m[0];
    let expr = token;
    let displayMode = false;
    if (token.startsWith('$$') && token.endsWith('$$')) {
      expr = token.slice(2, -2);
      displayMode = true;
    } else if (token.startsWith('\\[') && token.endsWith('\\]')) {
      expr = token.slice(2, -2);
      displayMode = true;
    } else if (token.startsWith('\\(') && token.endsWith('\\)')) {
      expr = token.slice(2, -2);
    } else if (token.startsWith('$') && token.endsWith('$')) {
      expr = token.slice(1, -1);
    }

    const cleaned = cleanLatexExpr(expr);
    if (!cleaned || isFalsePositiveCurrencySpan(cleaned)) {
      out += unescapePlainTextLatex(token);
    } else {
      try {
        out += renderKatexCached(cleaned, displayMode);
      } catch {
        out += unescapePlainTextLatex(token);
      }
    }
    lastIdx = start + token.length;
  }
  if (lastIdx < normalized.length) {
    out += unescapePlainTextLatex(normalized.slice(lastIdx));
  }
  return out;
}

/**
 * Pré-renderiza fórmulas LaTeX dentro de uma string HTML.
 * Por padrão (`allowSandboxScripts = false`), remove `<script>` e sanitiza `<svg>`, `<style>` e o HTML resultante.
 * Apenas dentro do `<iframe sandbox="allow-scripts">` isolado (`allowSandboxScripts = true`) preserva `<script>`.
 */
function renderLatexInsideHtml(htmlString = '', { allowSandboxScripts = false } = {}) {
  const raw = repairCorruptedLatexControlChars(String(htmlString ?? ''));
  if (!raw) return '';

  const strippedRaw = allowSandboxScripts
    ? raw
    : raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

  // 1. Protege blocos completos <script> (só se sandbox), <style>, <pre> e <svg>
  const savedBlocks = [];
  const blockMasked = strippedRaw.replace(/<(script|style|svg|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, (m, tagName) => {
    const lowerTag = String(tagName || '').toLowerCase();
    let blockContent = m;
    if (!allowSandboxScripts) {
      if (lowerTag === 'script') return '';
      if (lowerTag === 'svg') blockContent = sanitizeSvgMarkup(m);
      else if (lowerTag === 'style') {
        const innerCss = m.replace(/^<style\b[^>]*>/i, '').replace(/<\/style>\s*$/i, '');
        const cleanCss = sanitizeThemeCss(innerCss).trim();
        blockContent = cleanCss ? `<style>${cleanCss}</style>` : '';
      } else {
        blockContent = sanitizeRichHtml(m);
      }
    }
    const idx = savedBlocks.length;
    savedBlocks.push(blockContent);
    return `\uE002HTMLBLOCK${idx}\uE003`;
  });

  // 2. Evita duplicar quebra quando há `<br>\n`
  const brNormalized = blockMasked.replace(/<br\s*\/?>\s*\n/gi, '<br />');

  // 3. Divide pelos marcadores de tags HTML (<...> e comentários <!--...-->), processando SOMENTE nós de texto!
  const tagSplitRegex = /(<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>)/g;
  const parts = brNormalized.split(tagSplitRegex);

  let blockContainerDepth = 0;

  const processed = parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        if (/^<(?:table|thead|tbody|tr|ul|ol)\b/i.test(part)) blockContainerDepth++;
        else if (/^<\/(?:table|thead|tbody|tr|ul|ol)\b/i.test(part)) {
          blockContainerDepth = Math.max(0, blockContainerDepth - 1);
        }
        return part;
      }
      if (!part) return part;

      return part
        .split(/(\uE002HTMLBLOCK\d+\uE003)/g)
        .map((sub, sIdx) => {
          if (sIdx % 2 === 1) return sub;
          const withLatex =
            sub.includes('$') ||
            sub.includes('\\') ||
            sub.includes('_') ||
            sub.includes('^') ||
            sub.includes('{{c')
              ? renderLatexInTextChunk(sub)
              : sub;
          return blockContainerDepth === 0 ? withLatex.replace(/\n/g, '<br />') : withLatex;
        })
        .join('');
    })
    .join('');

  const restored = processed.replace(/\uE002HTMLBLOCK(\d+)\uE003/g, (_, idx) => savedBlocks[Number(idx)]);
  return allowSandboxScripts ? restored : sanitizeRichHtml(restored);
}

/** Renderiza somente delimitadores explícitos no texto visível de materiais.
 * Preserva o documento original (incluindo espaços, SVG, código e atributos) e
 * é usado exclusivamente antes de montar o iframe com CSP e origem opaca.
 */
export function renderMaterialHtmlMath(html = '') {
  const source = String(html || '');
  if (!/[\\$]/.test(source)) return source;
  const markup = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<(head|script|style|template|noscript|iframe|textarea|title|svg|math|pre|code)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>(?:[\s\S]*?(?:<\/\1\s*>|$))|<\/?[a-z][\w:-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
  let result = '';
  let offset = 0;
  for (const match of source.matchAll(markup)) {
    result += renderLatexInTextChunk(source.slice(offset, match.index), true) + match[0];
    offset = match.index + match[0].length;
  }
  return result + renderLatexInTextChunk(source.slice(offset), true);
}

registerOnAG({ DELIMITED_MATH_REGEX, RICH_HTML_WITHOUT_BR_REGEX, cleanLatexExpr, hasInteractiveHtmlControls, isFalsePositiveCurrencySpan, normalizeAndWrapMath, renderLatexInsideHtml, sanitizeSafeHtml, unescapePlainTextLatex });
export { DELIMITED_MATH_REGEX, RICH_HTML_WITHOUT_BR_REGEX, cleanLatexExpr, hasInteractiveHtmlControls, isFalsePositiveCurrencySpan, normalizeAndWrapMath, renderLatexInsideHtml, sanitizeSafeHtml, unescapePlainTextLatex };
