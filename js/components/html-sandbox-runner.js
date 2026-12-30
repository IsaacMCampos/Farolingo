import { Icons, React, ReactDOM, jsx, registerOnAG } from '../env.js';
import { buildFallbackInteractiveHtml } from '../core/card-fields.js';
import { generateStableId } from '../core/identity.js';
import { themeService } from '../services/theme.js';
import { renderLatexInsideHtml } from '../utils/latex-render.js';
import { SANDBOX_CSP_META } from '../utils/html-sanitizer.js';
import { isTrustedSandboxMessage } from '../utils/sandbox-message.js';
import { speakText } from '../utils/speech.js';

const { useCallback, useEffect, useMemo, useRef, useState } = React;
const { ArrowLeft, CheckCircle2, Code2, Maximize2, RotateCcw, Sparkles } = Icons;
const katexCssRaw = window.KATEX_CSS;
/**
 * Se o HTML colado for um documento completo (<!DOCTYPE html><html><head>...</head><body style="...">...</body></html>),
 * extrai os estilos do <head> e preserva o style/class do <body> para evitar fundo branco sobre texto branco!
 */
function unwrapFullHtmlDocument(rawHtml = '') {
  const s = String(rawHtml ?? '').trim();
  if (!/<html\b|<body\b/i.test(s)) {
    return { bodyHtml: s, extractedCss: '', rootStyle: '', rootClass: '' };
  }

  const headStyles = [];
  const headMatch = s.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  if (headMatch) {
    const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
    let m;
    while ((m = styleRegex.exec(headMatch[1])) !== null) {
      headStyles.push(m[1]);
    }
  }

  let bodyHtml = s;
  let rootStyle = '';
  let rootClass = '';
  const bodyMatch = s.match(/<body\b([^>]*)>([\s\S]*?)<\/body>/i);
  if (bodyMatch) {
    const attrs = bodyMatch[1] || '';
    bodyHtml = bodyMatch[2] || '';
    const styleAttr = attrs.match(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i);
    if (styleAttr) rootStyle = styleAttr[2];
    const classAttr = attrs.match(/\bclass\s*=\s*(["'])([\s\S]*?)\1/i);
    if (classAttr) rootClass = classAttr[2];
  } else {
    bodyHtml = s.replace(/<!doctype[^>]*>/gi, '').replace(/<\/?(html|head)\b[^>]*>/gi, '');
  }

  return {
    bodyHtml,
    extractedCss: headStyles.join('\n'),
    rootStyle,
    rootClass,
  };
}

/**
 * Renderiza qualquer arquivo/cartão HTML + CSS + JS em um iframe isolado,
 * injetando:
 * 1) SDK moderno `window.Farolingo` (.complete, .hint, .speak) ANTES do <body>
 * 2) Bridge compatível com Anki Desktop (`window.pycmd('ans' | 'ease1..4')`, `onUpdateHook`)
 * 3) Auto-detecção inteligente para HTML puro (`[data-correct]`, `[data-answer]`, `.correct`)
 * 4) Síntese automática de exercício interativo caso `html` esteja vazio!
 */
function HtmlSandboxRunner({
  cardId,
  html = '',
  css = '',
  js = '',
  fallbackTitle = '',
  fallbackFront = '',
  fallbackBack = '',
  fallbackDistractors = [],
  fallbackExplanation = '',
  onComplete,
  onIframeComplete,
  onHint,
  previewMode = false,
  compact = false,
}) {
  const iframeRef = useRef(null);
  const fullscreenIframeRef = useRef(null);
  const [iframeHeight, setIframeHeight] = useState(compact ? 220 : 300);
  const [completedData, setCompletedData] = useState(null);
  const [runKey, setRunKey] = useState(0);
  const [showSource, setShowSource] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const pushedFsHistoryRef = useRef(false);

  const exitSandboxFullscreen = useCallback(() => {
    setIsFullscreen(false);
    try {
      window.FarolingoAndroidBridge?.setImmersiveFullscreen?.(false);
    } catch {}
    try {
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        document.exitFullscreen?.().catch?.(() => {});
      }
    } catch {}
    if (pushedFsHistoryRef.current) {
      pushedFsHistoryRef.current = false;
      try {
        if (window.history.state?.farolingoSandboxFullscreen) {
          window.history.back();
        }
      } catch {}
    }
  }, []);

  const enterSandboxFullscreen = useCallback(() => {
    setIsFullscreen(true);
    try {
      window.FarolingoAndroidBridge?.setImmersiveFullscreen?.(true);
    } catch {}
    try {
      if (typeof document !== 'undefined' && !document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch?.(() => {});
      }
    } catch {}
    try {
      if (typeof window !== 'undefined' && !pushedFsHistoryRef.current) {
        window.history.pushState({ farolingoSandboxFullscreen: true }, '');
        pushedFsHistoryRef.current = true;
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!isFullscreen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        exitSandboxFullscreen();
      }
    };
    const onPop = () => {
      if (pushedFsHistoryRef.current) {
        pushedFsHistoryRef.current = false;
        setIsFullscreen(false);
        try {
          window.FarolingoAndroidBridge?.setImmersiveFullscreen?.(false);
        } catch {}
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('popstate', onPop);
    };
  }, [isFullscreen, exitSandboxFullscreen]);
  const effectiveHtml = useMemo(() => {
    const trimmed = String(html ?? '').trim();
    if (trimmed) return trimmed;
    if (fallbackFront || fallbackBack || fallbackTitle) {
      return buildFallbackInteractiveHtml({
        title: fallbackTitle,
        front: fallbackFront,
        back: fallbackBack,
        distractors: fallbackDistractors,
        explanation: fallbackExplanation,
      });
    }
    return '<div style="padding:16px;border-radius:12px;background:#f8fafc;border:1px solid #cbd5e1;color:#334155;font-weight:600;">Conteúdo HTML pronto para visualização.</div>';
  }, [
    html,
    fallbackTitle,
    fallbackFront,
    fallbackBack,
    fallbackDistractors,
    fallbackExplanation,
  ]);
  useEffect(() => {
    setCompletedData(null);
  }, [cardId, effectiveHtml, css, js, runKey]);
  const channelId = useMemo(
    () => `farolingo-${generateStableId('sandbox')}-${runKey}`,
    [cardId, runKey, effectiveHtml, css, js],
  );
  useEffect(() => {
    function handleMessage(event) {
      const inlineWin = iframeRef.current?.contentWindow || null;
      const fsWin = fullscreenIframeRef.current?.contentWindow || null;
      // Uma origem opaca não é uma identidade: somente a janela exata e não
      // nula de um iframe registrado pode enviar mensagens para este canal.
      if (!isTrustedSandboxMessage(event, {
        channelId,
        inlineWindow: inlineWin,
        fullscreenWindow: fsWin,
      })) return;
      const data = event.data;
      if (data.type === 'FAROLINGO_RESIZE') {
        const rawHeight = Number(data.height);
        if (!Number.isFinite(rawHeight)) return;
        const minH = compact ? 140 : 200;
        const h = Math.min(760, Math.max(minH, rawHeight + 16));
        setIframeHeight(h);
      } else if (data.type === 'FAROLINGO_SPEAK') {
        if (typeof data.text !== 'string' || data.text.length > 2000) return;
        const lang = typeof data.lang === 'string' && /^[a-zA-Z0-9-]{1,32}$/.test(data.lang)
          ? data.lang
          : 'pt-BR';
        speakText(data.text, lang);
      } else if (data.type === 'FAROLINGO_HINT') {
        if (typeof data.message !== 'string' || data.message.length > 500) return;
        if (onHint) onHint(data.message);
      } else if (data.type === 'FAROLINGO_COMPLETE') {
        const raw = data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)
          ? data.payload
          : {};
        const accuracy = Number(raw.accuracy);
        const rating = Number(raw.manualRating);
        const payload = {
          correct: typeof raw.correct === 'boolean' ? raw.correct : false,
          accuracy: Number.isFinite(accuracy) ? Math.min(1, Math.max(0, accuracy)) : 0,
          details: typeof raw.details === 'string' ? raw.details.slice(0, 500) : '',
          manualRating: Number.isInteger(rating) && rating >= 1 && rating <= 4 ? rating : null,
          automatic: true,
        };
        setCompletedData(payload);
        // A autoavaliação nunca deve registrar XP/FSRS. `onComplete` é
        // reservado exclusivamente aos botões manuais abaixo; previews que
        // precisam apenas observar a conclusão usam `onIframeComplete`.
        if (onIframeComplete) onIframeComplete(payload);
      }
    }
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [channelId, onIframeComplete, onHint, compact]);
  const srcDoc = useMemo(() => {
    const { bodyHtml, extractedCss, rootStyle, rootClass } =
      unwrapFullHtmlDocument(effectiveHtml);
    const renderedHtml = renderLatexInsideHtml(bodyHtml, { allowSandboxScripts: true });
    const designCfg = themeService.getDesignConfig?.() || {};
    const isDark = themeService.resolve?.() === 'dark';
    const addonCss = String(designCfg.customCss || '');
    const addonScripts = Array.isArray(designCfg.ankiAddonScripts)
      ? designCfg.ankiAddonScripts.map((s) => s.code || '').join('\n;\n')
      : '';
    const safeCss = `${extractedCss}\n${css || ''}\n${addonCss}`.replace(/<\/style/gi, '<\\/style');
    const safeJs = `${addonScripts}\n${String(js || '')}`.replace(/<\/script/gi, '<\\/script');
    const safeKatexCss = String(katexCssRaw || '').replace(/<\/style/gi, '<\\/style');
    const pageOrigin = typeof window !== 'undefined' && window.location?.origin;
    const parentTargetOrigin = pageOrigin && pageOrigin !== 'null' ? pageOrigin : '*';
    const combinedClass = ['card', isDark ? 'nightMode night_mode' : '', rootClass]
      .filter(Boolean)
      .join(' ');
    const rootAttrs = [
      'id="farolingo-root"',
      `class="${combinedClass.replace(/"/g, '&quot;')}"`,
      rootStyle ? `style="${rootStyle.replace(/"/g, '&quot;')}"` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return `<!doctype html>
<html lang="pt-BR" class="${isDark ? 'dark nightMode' : ''}">
<head>
${SANDBOX_CSP_META}
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
${safeKatexCss}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 8px;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  background: transparent;
  color: ${isDark ? '#e2e8f0' : '#0f172a'};
}
#farolingo-root {
  min-height: 40px;
}
${safeCss}
</style>
<script>
(function() {
  var CHANNEL = ${JSON.stringify(channelId)};
  window.ankiPlatform = 'desktop';
  window.onUpdateHook = [];
  window.onShownHook = [];
  // Shim leve de AnkiPersistence para templates avançados da comunidade Anki
  var _memStore = {};
  window.Persistence = {
    isAvailable: function() { return true; },
    setItem: function(k, v) { _memStore[k] = v; },
    getItem: function(k) { return _memStore[k]; },
    removeItem: function(k) { delete _memStore[k]; },
    clear: function() { _memStore = {}; }
  };

  function post(type, extra) {
    parent.postMessage(
      Object.assign({ version: 1, channelId: CHANNEL, type: type }, extra || {}),
      ${JSON.stringify(parentTargetOrigin)}
    );
  }
  window.__farolingoPost = post;

  window.Farolingo = {
    complete: function(opts) {
      // Não presumir acerto quando o módulo não informa uma avaliação.
      var payload = Object.assign({ correct: false, accuracy: 0, details: 'Concluído no módulo HTML!' }, opts || {});
      post('FAROLINGO_COMPLETE', { payload: payload });
    },
    hint: function(message) {
      post('FAROLINGO_HINT', { message: String(message || '') });
    },
    speak: function(text, lang) {
      post('FAROLINGO_SPEAK', { text: String(text || ''), lang: lang || 'pt-BR' });
    }
  };

  // Compatibilidade com cartões JavaScript do Anki Desktop tradicional (pycmd)
  window.pycmd = function(cmd) {
    if (cmd === 'ans') {
      var detailsEl = document.querySelector('details');
      if (detailsEl) detailsEl.open = true;
    }
    if (cmd === 'ease1') window.Farolingo.complete({ correct: false, accuracy: 0.2, manualRating: 1 });
    if (cmd === 'ease2') window.Farolingo.complete({ correct: true, accuracy: 0.72, manualRating: 2 });
    if (cmd === 'ease3') window.Farolingo.complete({ correct: true, accuracy: 0.92, manualRating: 3 });
    if (cmd === 'ease4') window.Farolingo.complete({ correct: true, accuracy: 1.0, manualRating: 4 });
  };
})();
</script>
</head>
<body>
<div ${rootAttrs}>${renderedHtml}</div>
<script>
  (function() {
    var post = window.__farolingoPost;

    // 1. Auto-detecção para elementos com [data-correct] ou classes .correct / .wrong / .incorrect
    var interactiveCandidates = document.querySelectorAll('[data-correct], [data-is-correct], button.correct, button.wrong, button.incorrect, .option.correct, .option.wrong, .option.incorrect');
    interactiveCandidates.forEach(function(el) {
      el.style.cursor = 'pointer';
      el.addEventListener('click', function() {
        var attr = el.getAttribute('data-correct') || el.getAttribute('data-is-correct');
        var isOk = attr !== null
          ? (attr === 'true' || attr === '1' || attr === 'yes')
          : el.classList.contains('correct');
        el.style.outline = isOk ? '3px solid #22c55e' : '3px solid #ef4444';
        if (isOk) {
          el.style.backgroundColor = el.style.backgroundColor || '#ecfdf5';
          window.Farolingo.complete({ correct: true, accuracy: 1, details: 'Elemento correto selecionado!' });
        } else {
          window.Farolingo.hint('Tente outra opção neste exercício interativo!');
        }
        setTimeout(notifyHeight, 40);
      });
    });

    // 2. Auto-detecção para inputs com [data-answer]
    function checkInputAnswer(inp) {
      var expected = (inp.getAttribute('data-answer') || '').trim().toLowerCase();
      var got = (inp.value || '').trim().toLowerCase();
      if (expected && got === expected) {
        inp.style.borderColor = '#22c55e';
        window.Farolingo.complete({ correct: true, accuracy: 1, details: 'Resposta correta preenchida!' });
      } else {
        inp.style.borderColor = '#ef4444';
        window.Farolingo.hint('Verifique o valor digitado no campo!');
      }
    }

    document.querySelectorAll('input[data-answer], textarea[data-answer]').forEach(function(inp) {
      inp.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          checkInputAnswer(inp);
        }
      });
    });

    function notifyHeight() {
      var root = document.getElementById('farolingo-root');
      var h = Math.max(
        document.body ? document.body.scrollHeight : 0,
        root ? root.scrollHeight + 20 : 180
      );
      if (post) post('FAROLINGO_RESIZE', { height: h });
    }

    if (window.ResizeObserver && document.body) {
      new ResizeObserver(notifyHeight).observe(document.body);
    }
    document.addEventListener('click', function() { setTimeout(notifyHeight, 50); });
    window.addEventListener('load', function() {
      notifyHeight();
      (window.onUpdateHook || []).forEach(function(fn) { try { fn(); } catch(e) {} });
      (window.onShownHook || []).forEach(function(fn) { try { fn(); } catch(e) {} });
    });
    notifyHeight();
    setTimeout(notifyHeight, 100);
    setTimeout(notifyHeight, 350);
  })();
</script>
<script>
  try {
    ${safeJs}
  } catch (err) {
    console.error('Erro no JS do cartão HTML:', err);
  }
</script>
</body>
</html>`;
  }, [effectiveHtml, css, js, channelId]);
  return jsx`<div
className="rounded-2xl border-2 border-slate-200 bg-white shadow-sm overflow-hidden">
<div
  className="flex items-center justify-between px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
  <div
    className="flex items-center gap-2 font-semibold">
    <span
      className="h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
    Sandbox HTML/CSS Interativo Ativo
  </div>
  <div
    className="flex items-center gap-2">
    ${
      !previewMode &&
      jsx`<button
type="button"
onClick=${() => setShowSource((s) => !s)}
className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg hover:bg-slate-200/70 text-slate-700 font-medium cursor-pointer">
<${Code2}
  className="w-3.5 h-3.5" />
${showSource ? 'Ocultar código' : 'Ver HTML/CSS'}
</button>`
    }
    <button
      type="button"
      onClick=${() => setRunKey((k) => k + 1)}
      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg hover:bg-slate-200/70 text-slate-700 font-medium cursor-pointer">
      <${RotateCcw}
        className="w-3.5 h-3.5" />
      Reiniciar tela
    </button>
    <button
      type="button"
      onClick=${enterSandboxFullscreen}
      title="Abrir em tela cheia"
      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg hover:bg-slate-200/70 text-slate-700 font-medium cursor-pointer">
      <${Maximize2}
        className="w-3.5 h-3.5" />
      Tela cheia
    </button>
  </div>
</div>
<iframe
  key=${channelId}
  ref=${iframeRef}
  title="Cartão HTML Interativo"
  allow="fullscreen"
  allowFullScreen=${true}
  sandbox="allow-scripts"
  referrerpolicy="no-referrer"
  srcDoc=${srcDoc}
  style=${{
    height: `${iframeHeight}px`,
  }}
  className="w-full border-0 block bg-white transition-all duration-200" />
${
  isFullscreen &&
  typeof document !== 'undefined' &&
  document.body &&
  ReactDOM?.createPortal
    ? ReactDOM.createPortal(
        jsx`<div className="mat-viewer-overlay bg-slate-900 flex flex-col">
          <button
            type="button"
            onClick=${exitSandboxFullscreen}
            title="Voltar da tela cheia"
            className="mat-fullscreen-back-btn px-3 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
            <${ArrowLeft} className="w-4 h-4" />
            <span>Voltar</span>
          </button>
          <iframe
            key=${`${channelId}-fs`}
            ref=${fullscreenIframeRef}
            title="Visualização HTML em Tela Cheia"
            allow="fullscreen"
            allowFullScreen=${true}
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            srcDoc=${srcDoc}
            className="block flex-1 w-full h-full min-h-0 border-0 m-0 p-0 bg-white" />
        </div>`,
        document.body,
      )
    : null
}
${
  showSource &&
  jsx`<div
className="border-t border-slate-200 bg-slate-900 text-slate-100 p-4 text-xs font-mono space-y-2 max-h-60 overflow-auto">
<div
  className="text-sky-400 font-bold">
  /* HTML + CSS deste Cartão */
</div>
<pre
  className="whitespace-pre-wrap text-slate-300">
  ${effectiveHtml}
</pre>
${
  css &&
  jsx`<${React.Fragment}>
<div
  className="text-emerald-400 font-bold pt-2">
  /* CSS */
</div>
<pre
  className="whitespace-pre-wrap text-slate-300">
  ${css}
</pre>
<//>`
}
</div>`
}
${
  !previewMode &&
  jsx`<div
className="px-4 py-3 bg-indigo-50/70 border-t border-indigo-100 flex flex-wrap items-center justify-between gap-2 text-xs">
<span
  className="text-indigo-900 font-medium flex items-center gap-1.5">
  <${Sparkles}
    className="w-4 h-4 text-indigo-600 shrink-0" />
  Conclua o exercício dentro da tela acima — ou avalie manualmente se for um resumo visual:
</span>
<div
  className="flex items-center gap-2">
  <button
    type="button"
    onClick=${() =>
      onComplete?.({
        source: 'user',
        automatic: false,
        correct: false,
        accuracy: 0.4,
        details: 'Solicitou rever o arquivo HTML em breve.',
      })}
    className="px-3 py-1.5 rounded-xl bg-white border border-rose-200 text-rose-700 font-semibold hover:bg-rose-50 cursor-pointer">
    Rever logo
  </button>
  <button
    type="button"
    onClick=${() =>
      onComplete?.({
        source: 'user',
        automatic: false,
        correct: true,
        accuracy: 1,
        details: 'Concluiu revisão visual do arquivo HTML/CSS!',
      })}
    className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 inline-flex items-center gap-1 cursor-pointer">
    <${CheckCircle2}
      className="w-3.5 h-3.5" />
    Entendi e Concluí
  </button>
</div>
</div>`
}
</div>`;
}

registerOnAG({ HtmlSandboxRunner });
export { HtmlSandboxRunner };
