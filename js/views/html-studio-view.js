import { Icons, React, jsx, registerOnAG } from '../env.js';
import { HtmlSandboxRunner } from '../components/html-sandbox-runner.js';
import { ImageOcclusionBuilder } from '../components/image-occlusion-builder.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';

/**
 * ============================================================================
 * FAROLINGO — Tela "Estúdio Visual" (Oclusão de Imagem e Exercícios HTML/CSS)
 * Arquivo: js/views/html-studio-view.js
 * ============================================================================
 *
 * Reúne duas ferramentas visuais de criação de cartões:
 *   1) Ocultar partes de imagem (mapas, esquemas, slides, anatomia)
 *   2) Criar ou importar exercícios interativos em HTML, CSS e JS
 */
const { useState } = React;
const {
  CheckCircle2,
  Code2,
  EyeOff,
  FileCode2,
  Info,
  Play,
  PlusCircle,
  Sparkles,
  Upload,
} = Icons;
const QUICK_SNIPPETS = [
  {
    label: 'Exemplo: Alternativas',
    html: `<div class="mini-quiz">
<h3>Qual tag HTML define o conteúdo principal único da página?</h3>
<button data-correct="false" class="opt"> &lt;div id="top"&gt; </button>
<button data-correct="true" class="opt"> &lt;main&gt; </button>
<button data-correct="false" class="opt"> &lt;footer&gt; </button>
</div>`,
    css: `.mini-quiz { font-family: sans-serif; padding: 18px; background: #f8fafc; border-radius: 16px; }
.opt { display: block; width: 100%; margin-top: 8px; padding: 12px; border-radius: 10px; border: 2px solid #cbd5e1; background: white; font-weight: 700; text-align: left; }
.opt:hover { background: #eff6ff; border-color: #3b82f6; }`,
    js: '',
  },
  {
    label: 'Exemplo: Campo de resposta',
    html: `<div class="fill-box">
<h3>Digite a propriedade CSS que ativa o Grid Layout e aperte Enter:</h3>
<code>display: <input data-answer="grid" placeholder="digite aqui..." />;</code>
</div>`,
    css: `.fill-box { padding: 20px; background: #0f172a; color: #f8fafc; border-radius: 16px; }
.fill-box code { font-size: 18px; color: #38bdf8; }
.fill-box input { padding: 6px 10px; border-radius: 8px; border: 2px solid #475569; background: #1e293b; color: white; font-family: monospace; font-size: 16px; }`,
    js: '',
  },
];

function HtmlStudioView({ decks, templates = [], onSavedAndPractice, onRefresh }) {
  const [studioMode, setStudioMode] = useState('image_occlusion'); // 'image_occlusion' | 'html_editor'
  const initialTpl = templates[0] || QUICK_SNIPPETS[0];
  const [title, setTitle] = useState('Exercício interativo');
  const [deckId, setDeckId] = useState(decks[0]?.id ? String(decks[0].id) : '__new__');
  const [newDeckTitle, setNewDeckTitle] = useState('');
  const [activeCodeTab, setActiveCodeTab] = useState('html');
  const [htmlCode, setHtmlCode] = useState(initialTpl.html || '');
  const [cssCode, setCssCode] = useState(initialTpl.css || '');
  const [jsCode, setJsCode] = useState(initialTpl.js || '');
  const [testAlert, setTestAlert] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleFileUpload(e) {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    let newHtml = htmlCode;
    let newCss = cssCode;
    let newJs = jsCode;
    let detectedTitle = '';

    for (const file of files) {
      const text = await file.text();
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.css')) {
        newCss = text;
      } else if (lower.endsWith('.js')) {
        newJs = text;
      } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        detectedTitle = file.name.replace(/\.html?$/i, '').replace(/[-_]/g, ' ');
        const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        if (titleMatch && titleMatch[1].trim()) {
          detectedTitle = titleMatch[1].trim();
        }
        const styles = [];
        const scripts = [];
        let bodyContent = text;
        bodyContent = bodyContent.replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, (_, cssInner) => {
          styles.push(cssInner.trim());
          return '';
        });
        bodyContent = bodyContent.replace(/<script[^>]*>([\s\S]*?)<\/script>/gi, (_, jsInner) => {
          scripts.push(jsInner.trim());
          return '';
        });
        const bodyMatch = bodyContent.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
        newHtml = bodyMatch ? bodyMatch[1].trim() : bodyContent.trim();
        if (styles.length > 0) newCss = styles.join('\n\n');
        if (scripts.length > 0) newJs = scripts.join('\n\n');
      }
    }

    if (detectedTitle) {
      setTitle(detectedTitle.charAt(0).toUpperCase() + detectedTitle.slice(1));
    }
    setHtmlCode(newHtml);
    setCssCode(newCss);
    setJsCode(newJs);
    setTestAlert('Arquivo carregado. Confira o resultado na pré-visualização ao lado.');
  }

  function loadTemplate(tpl) {
    setTitle(tpl.title);
    setHtmlCode(tpl.html);
    setCssCode(tpl.css);
    setJsCode(tpl.js || '');
    setTestAlert('');
  }

  async function handleSaveCard(startImmediately = false) {
    if (!htmlCode.trim()) return;
    const creatingNewDeck = !deckId || deckId === '__new__';
    if (creatingNewDeck && !newDeckTitle.trim()) {
      setTestAlert('Informe o nome do novo baralho antes de salvar.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/html-cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deckId: creatingNewDeck ? '__new__' : Number(deckId),
          newDeckTitle: creatingNewDeck ? newDeckTitle.trim() : '',
          title: title || 'Exercício interativo',
          front: 'Complete a atividade interativa abaixo:',
          back: title,
          html_content: htmlCode,
          css_content: cssCode,
          js_content: jsCode,
        }),
      });
      const data = await res.json();
      if (data.deckId && creatingNewDeck) {
        setDeckId(String(data.deckId));
        setNewDeckTitle('');
      }
      scheduleBackgroundCloudPush();
      await onRefresh?.();
      setTestAlert('Cartão interativo salvo no baralho.');
      if (startImmediately && data.deckId) {
        onSavedAndPractice?.(data.deckId);
      }
    } finally {
      setSaving(false);
    }
  }

  return jsx`<div className="space-y-6 animate-pop">
    <header className="rounded-2xl bg-white border border-slate-200 p-6 space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold text-slate-900">Estúdio Visual</h1>
        <p className="text-sm text-slate-600">
          Crie cartões ocultando partes de uma imagem ou monte exercícios interativos em HTML.
        </p>
      </div>

      <div className="inline-flex flex-wrap gap-2 bg-slate-100 p-1 rounded-xl">
        <button
          type="button"
          onClick=${() => setStudioMode('image_occlusion')}
          className=${`px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-2 cursor-pointer transition ${
            studioMode === 'image_occlusion'
              ? 'bg-white text-indigo-700 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}>
          <${EyeOff} className="w-4 h-4" />
          Ocultar partes de imagem
        </button>
        <button
          type="button"
          onClick=${() => setStudioMode('html_editor')}
          className=${`px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-2 cursor-pointer transition ${
            studioMode === 'html_editor'
              ? 'bg-white text-indigo-700 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}>
          <${FileCode2} className="w-4 h-4" />
          Exercício em HTML/CSS
        </button>
      </div>
    </header>

    ${
      studioMode === 'image_occlusion'
        ? jsx`<${ImageOcclusionBuilder}
            decks=${decks}
            onRefresh=${onRefresh}
            onSavedAndPractice=${onSavedAndPractice} />`
        : jsx`<${React.Fragment}>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <label className="lg:col-span-1 rounded-2xl border border-dashed border-indigo-300 bg-indigo-50/40 hover:bg-indigo-50 p-5 flex flex-col items-center justify-center text-center cursor-pointer transition">
                <${Upload} className="w-7 h-7 text-indigo-600 mb-2" />
                <span className="font-bold text-sm text-slate-900">
                  Importar arquivo .html, .css ou .js
                </span>
                <span className="text-xs text-slate-600 mt-1">
                  Selecione um arquivo pronto do seu computador
                </span>
                <input
                  type="file"
                  multiple
                  accept=".html,.htm,.css,.js"
                  onChange=${handleFileUpload}
                  className="hidden" />
              </label>

              <div className="lg:col-span-2 rounded-2xl bg-white border border-slate-200 p-5 flex flex-col justify-between">
                <div className="text-xs font-semibold text-slate-500 mb-2 flex items-center gap-1.5">
                  <${Sparkles} className="w-4 h-4 text-indigo-600" />
                  Modelos prontos para testar ou adaptar:
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  ${templates.map(
                    (tpl) => jsx`<button
                      key=${tpl.slug}
                      type="button"
                      onClick=${() => loadTemplate(tpl)}
                      className="text-left px-3.5 py-2.5 rounded-xl border border-slate-200 hover:border-indigo-400 hover:bg-indigo-50/40 text-xs font-semibold text-slate-800 transition cursor-pointer truncate">
                      ${tpl.title}
                    </button>`,
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Título do cartão
                    </label>
                    <input
                      type="text"
                      value=${title}
                      onChange=${(e) => setTitle(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Salvar em qual baralho?
                    </label>
                    <select
                      value=${deckId}
                      onChange=${(e) => setDeckId(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white">
                      ${decks.map(
                        (d) => jsx`<option key=${d.id} value=${String(d.id)}>${d.title}</option>`,
                      )}
                      <option value="__new__">Criar novo baralho</option>
                    </select>
                  </div>
                </div>

                ${
                  (!deckId || deckId === '__new__') &&
                  jsx`<div>
                    <label className="block text-xs font-bold text-indigo-700 mb-1">
                      Nome do novo baralho (use <code>Pasta::Subbaralho</code> se quiser subpasta)
                    </label>
                    <input
                      type="text"
                      value=${newDeckTitle}
                      onChange=${(e) => setNewDeckTitle(e.target.value)}
                      placeholder="Ex.: Física::Óptica Interativa"
                      className="w-full px-3.5 py-2 rounded-xl border border-indigo-300 bg-indigo-50/30 text-sm font-semibold focus:border-indigo-500 focus:outline-none" />
                  </div>`
                }

                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                  <div className="flex gap-1.5">
                    ${[
                      { id: 'html', label: 'HTML' },
                      { id: 'css', label: 'CSS' },
                      { id: 'js', label: 'JS (opcional)' },
                    ].map(
                      (t) => jsx`<button
                        key=${t.id}
                        type="button"
                        onClick=${() => setActiveCodeTab(t.id)}
                        className=${`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                          activeCodeTab === t.id
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}>
                        ${t.label}
                      </button>`,
                    )}
                  </div>

                  <div className="flex gap-1.5">
                    ${QUICK_SNIPPETS.map(
                      (sn) => jsx`<button
                        key=${sn.label}
                        type="button"
                        onClick=${() => {
                          setHtmlCode(sn.html);
                          setCssCode(sn.css);
                          setJsCode(sn.js);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 text-[11px] font-semibold cursor-pointer">
                        ${sn.label}
                      </button>`,
                    )}
                  </div>
                </div>

                <textarea
                  rows=${12}
                  value=${
                    activeCodeTab === 'html'
                      ? htmlCode
                      : activeCodeTab === 'css'
                        ? cssCode
                        : jsCode
                  }
                  onChange=${(e) => {
                    if (activeCodeTab === 'html') setHtmlCode(e.target.value);
                    else if (activeCodeTab === 'css') setCssCode(e.target.value);
                    else setJsCode(e.target.value);
                  }}
                  spellCheck=${false}
                  className="w-full p-4 rounded-xl bg-slate-950 text-emerald-300 font-mono text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500" />

                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-xs text-slate-600 space-y-1">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <${Info} className="w-4 h-4 text-indigo-600" />
                    Como validar a resposta automaticamente:
                  </div>
                  <div>
                    1. <strong>Botão certo:</strong> adicione <code>data-correct="true"</code> no botão correto.
                  </div>
                  <div>
                    2. <strong>Campo de texto:</strong> use <code>${'<input data-answer="resposta">'}</code>.
                  </div>
                  <div>
                    3. <strong>Via código JS:</strong> chame <code>window.Farolingo.complete({ correct: true })</code>.
                  </div>
                </div>
              </div>

              <div className="space-y-4">
                <span className="text-sm font-bold text-slate-800 flex items-center gap-2">
                  <${Code2} className="w-4 h-4 text-indigo-600" />
                  Pré-visualização ao vivo
                </span>

                <${HtmlSandboxRunner}
                  cardId="studio-live"
                  html=${htmlCode}
                  css=${cssCode}
                  js=${jsCode}
                  previewMode=${true}
                  onHint=${(msg) => setTestAlert(`Dica exibida: ${msg}`)}
                  onIframeComplete=${(payload) =>
                    setTestAlert(
                      `Resposta validada (${Math.round((payload.accuracy ?? 0) * 100)}% de acerto).`,
                    )} />

                ${
                  testAlert &&
                  jsx`<div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-900 flex items-center gap-2 animate-pop">
                    <${CheckCircle2} className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>${testAlert}</span>
                  </div>`
                }

                <div className="flex flex-wrap gap-3 pt-1">
                  <button
                    type="button"
                    disabled=${saving}
                    onClick=${() => handleSaveCard(false)}
                    className="flex-1 py-3 px-4 rounded-xl btn-duo-neutral font-bold text-sm text-slate-800 inline-flex items-center justify-center gap-2 cursor-pointer">
                    <${PlusCircle} className="w-4 h-4 text-indigo-600" />
                    Salvar no baralho
                  </button>
                  <button
                    type="button"
                    disabled=${saving}
                    onClick=${() => handleSaveCard(true)}
                    className="flex-1 py-3 px-4 rounded-xl btn-duo-green font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer">
                    <${Play} className="w-4 h-4 fill-current" />
                    Salvar e praticar
                  </button>
                </div>
              </div>
            </div>
          <//>`
    }
  </div>`;
}

registerOnAG({ HtmlStudioView });
export { HtmlStudioView };
