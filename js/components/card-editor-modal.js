import { Icons, React, jsx, registerOnAG } from '../env.js';
import { ANKI_FLAGS } from '../core/anki-power-features.js';
import { repairCorruptedLatexControlChars } from '../core/math-text.js';
import { MOLECULE_PRESETS } from '../data/molecules.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { formatFolderBreadcrumb } from '../utils/deck-tree.js';
import { fileToCompactImageDataUri } from '../utils/image.js';
import { formatSelectDeckIcon } from './deck-icon-picker-modal.js';
import { ImageCropperModal } from './image-cropper-modal.js';
import { ModalPortal } from './modal-portal.js';
import { RichMathText } from './rich-math-text.js';

const { useEffect, useState } = React;
const { CheckCircle2, Crosshair, GitBranch, ImagePlus, Layers, PauseCircle, RefreshCw, Rotate3d, Trash2, X } = Icons;
function CardEditorModal({ card, decks = [], onClose, onSaved }) {
  const [deckId, setDeckId] = useState(card.deck_id || decks[0]?.id || 1);
  const [title, setTitle] = useState(() => repairCorruptedLatexControlChars(card.title || ''));
  const [front, setFront] = useState(() => repairCorruptedLatexControlChars(card.front || ''));
  const [back, setBack] = useState(() => repairCorruptedLatexControlChars(card.back || ''));
  const [quizAnswer, setQuizAnswer] = useState(() =>
    repairCorruptedLatexControlChars(card.quiz_answer || ''),
  );
  const [explanation, setExplanation] = useState(() =>
    repairCorruptedLatexControlChars(card.explanation || ''),
  );
  const [mnemonic, setMnemonic] = useState(() =>
    repairCorruptedLatexControlChars(card.mnemonic || ''),
  );
  const [hint, setHint] = useState(() => repairCorruptedLatexControlChars(card.hint || ''));
  const [clozeSentence, setClozeSentence] = useState(() =>
    repairCorruptedLatexControlChars(card.cloze_sentence || ''),
  );
  const [clozeTarget, setClozeTarget] = useState(() =>
    repairCorruptedLatexControlChars(card.cloze_target || ''),
  );
  const [distractorsText, setDistractorsText] = useState(() =>
    (Array.isArray(card.distractors) ? card.distractors : [])
      .map((d) => repairCorruptedLatexControlChars(String(d || '')))
      .join('\n'),
  );
  const [tagsText, setTagsText] = useState(
    (Array.isArray(card.tags) ? card.tags : []).join(', '),
  );
  const [imageUrl, setImageUrl] = useState(card.image_url || '');
  const [imageCaption, setImageCaption] = useState(card.image_caption || '');
  const [suspended, setSuspended] = useState(Boolean(card.suspended));
  const [flag, setFlag] = useState(Number(card.flag || 0));
  const [createReverse, setCreateReverse] = useState(false);
  const [htmlContent, setHtmlContent] = useState(card.html_content || '');
  const [cssContent, setCssContent] = useState(card.css_content || '');
  const [jsContent, setJsContent] = useState(card.js_content || '');
  const [activeHtmlTab, setActiveHtmlTab] = useState('html');
  const [molecule3d, setMolecule3d] = useState(card.molecule_3d || null);
  const [pasteNotice, setPasteNotice] = useState('');
  const [croppingImage, setCroppingImage] = useState(false);
  const [saving, setSaving] = useState(false);

  const isDirty =
    Number(deckId) !== Number(card.deck_id || decks[0]?.id || 1) ||
    title !== repairCorruptedLatexControlChars(card.title || '') ||
    front !== repairCorruptedLatexControlChars(card.front || '') ||
    back !== repairCorruptedLatexControlChars(card.back || '') ||
    quizAnswer !== repairCorruptedLatexControlChars(card.quiz_answer || '') ||
    explanation !== repairCorruptedLatexControlChars(card.explanation || '') ||
    mnemonic !== repairCorruptedLatexControlChars(card.mnemonic || '') ||
    hint !== repairCorruptedLatexControlChars(card.hint || '') ||
    clozeSentence !== repairCorruptedLatexControlChars(card.cloze_sentence || '') ||
    clozeTarget !== repairCorruptedLatexControlChars(card.cloze_target || '') ||
    tagsText !== (Array.isArray(card.tags) ? card.tags : []).join(', ') ||
    imageUrl !== (card.image_url || '') ||
    imageCaption !== (card.image_caption || '') ||
    suspended !== Boolean(card.suspended) ||
    flag !== Number(card.flag || 0) ||
    htmlContent !== (card.html_content || '') ||
    cssContent !== (card.css_content || '') ||
    jsContent !== (card.js_content || '') ||
    createReverse;

  async function handleSplitCardInTwo() {
    setSaving(true);
    try {
      const res = await fetch(`/api/cards/${card.id}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (data?.firstCard) {
        scheduleBackgroundCloudPush();
        await onSaved?.(data.firstCard);
        onClose?.();
      }
    } finally {
      setSaving(false);
    }
  }

  // Suporte direto a Ctrl+V / Cmd+V de print/imagem da área de transferência!
  useEffect(() => {
    async function onWindowPaste(e) {
      const items = Array.from(e.clipboardData?.items || []);
      const imgItem = items.find((it) => it.type && it.type.startsWith('image/'));
      if (!imgItem) return;
      const file = imgItem.getAsFile();
      if (!file) return;
      e.preventDefault();
      const uri = await fileToCompactImageDataUri(file);
      setImageUrl(uri);
      if (!imageCaption) setImageCaption('Imagem colada (Ctrl+V)');
      setPasteNotice('Imagem da área de transferência colada com sucesso!');
      setTimeout(() => setPasteNotice(''), 3500);
    }
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [imageCaption]);
  async function handleImagePick(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const uri = await fileToCompactImageDataUri(file);
    setImageUrl(uri);
    if (!imageCaption) setImageCaption(file.name.replace(/\.[^.]+$/, ''));
    e.target.value = '';
  }
  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const distractors = distractorsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const tags = tagsText
        .split(/[,\s]+/)
        .map((t) => t.replace(/^#+/, '').trim().toLowerCase())
        .filter(Boolean);
      const putRes = await fetch(`/api/cards/${card.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          deck_id: Number(deckId),
          title,
          front,
          back,
          quiz_answer: quizAnswer,
          explanation,
          mnemonic,
          hint,
          cloze_sentence: clozeSentence,
          cloze_target: clozeTarget,
          distractors,
          tags,
          image_url: imageUrl,
          image_caption: imageCaption,
          molecule_3d: molecule3d,
          suspended,
          flag,
          createReverse,
          ...(card.card_type === 'html_interactive'
            ? {
                html_content: htmlContent,
                css_content: cssContent,
                js_content: jsContent,
              }
            : {}),
        }),
      });
      const putData = await putRes.json().catch(() => ({}));
      if (card.card_type === 'html_interactive') {
        await fetch(`/api/html-cards/${card.id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            title,
            front,
            back,
            explanation,
            hint,
            html_content: htmlContent,
            css_content: cssContent,
            js_content: jsContent,
          }),
        });
      }
      const mergedCard = putData?.card || {
        ...card,
        deck_id: Number(deckId),
        title,
        front,
        back,
        explanation,
        mnemonic,
        hint,
        cloze_sentence: clozeSentence,
        cloze_target: clozeTarget,
        distractors,
        tags,
        image_url: imageUrl,
        image_caption: imageCaption,
        suspended,
        html_content: htmlContent,
        css_content: cssContent,
        js_content: jsContent,
      };
      scheduleBackgroundCloudPush();
      await onSaved?.(mergedCard);
      onClose?.();
    } finally {
      setSaving(false);
    }
  }
  return jsx`<${ModalPortal}
    onClose=${saving ? undefined : onClose}
    closeOnBackdrop=${!saving && !isDirty}
    closeOnEscape=${!saving}>
<form
  onSubmit=${handleSave}
  className="ag-modal-dialog max-w-2xl p-5 sm:p-7 space-y-4 overflow-y-auto animate-pop">
  <div
    className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
    <div>
      <span
        className="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[11px] font-extrabold uppercase">
        Editor Completo · Cartão #
        ${card.id}
      </span>
      <h2
        className="text-xl font-extrabold text-slate-900 mt-1">
        Editar Conteúdo, Fórmulas LaTeX, Tags ou Imagem
      </h2>
    </div>
    <button
      type="button"
      onClick=${onClose}
      className="p-2 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer">
      <${X}
        className="w-5 h-5" />
    </button>
  </div>
  <div
    className="grid grid-cols-1 sm:grid-cols-2 gap-3">
    <div>
      <label
        className="block text-xs font-bold text-slate-700 mb-1">
        Baralho / Unidade
      </label>
      <select
        value=${deckId}
        onChange=${(e) => setDeckId(Number(e.target.value))}
        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm font-semibold bg-white">
        ${decks.map(
          (d) => jsx`<option
key=${d.id}
value=${d.id}>
${formatSelectDeckIcon(d.icon)}
${' '}
${formatFolderBreadcrumb(d.title)}
</option>`,
        )}
      </select>
    </div>
    <label
      className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 cursor-pointer self-end">
      <span
        className="text-xs font-extrabold text-amber-900 flex items-center gap-1.5">
        <${PauseCircle}
          className="w-4 h-4 text-amber-600" />
        Suspender (Pausar revisões)
      </span>
      <input
        type="checkbox"
        checked=${suspended}
        onChange=${(e) => setSuspended(e.target.checked)}
        className="w-4 h-4 accent-amber-600" />
    </label>
  </div>
  <div>
    <label
      className="block text-xs font-bold text-slate-700 mb-1">
      Título Curto
    </label>
    <input
      type="text"
      value=${title}
      onChange=${(e) => setTitle(e.target.value)}
      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm font-semibold" />
  </div>
  <div
    className="grid grid-cols-1 sm:grid-cols-2 gap-3">
    <div>
      <label
        className="block text-xs font-bold text-slate-700 mb-1">
        ${'Frente / Pergunta (aceita LaTeX '}
        <code>
          $E=mc^2$
        </code>
        )
      </label>
      <textarea
        rows=${3}
        value=${front}
        onChange=${(e) => setFront(e.target.value)}
        className="w-full p-3 rounded-xl border border-slate-300 text-xs sm:text-sm font-medium" />
      ${
        front.includes('$') &&
        jsx`<div
className="mt-1 p-2 rounded-lg bg-slate-50 text-xs">
${'Preview: '}
<${RichMathText}
  text=${front} />
</div>`
      }
    </div>
    <div>
      <div className="flex items-center justify-between gap-2 mb-1">
        <label className="block text-xs font-bold text-slate-700">
          Verso / Resposta Correta
        </label>
        <button
          type="button"
          onClick=${() => {
            const nums = [...back.matchAll(/\{\{c(\d+)::/gi)].map((m) => Number(m[1]));
            const nextNum = nums.length > 0 ? Math.max(...nums) + 1 : 1;
            const sep = back.trim() ? '\n' : '';
            setBack(`${back}${sep}{{c${nextNum}::Passo ${nextNum}}}`);
          }}
          title="Adiciona uma etapa progressiva ({{c1}}, {{c2}}...) revelada uma a uma na revisão"
          className="px-2 py-0.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer">
          <${Layers} className="w-3 h-3" />
          + Etapa
        </button>
      </div>
      <textarea
        rows=${3}
        value=${back}
        onChange=${(e) => setBack(e.target.value)}
        placeholder="Use {{c1::Passo 1}} e {{c2::Passo 2}} para revelar uma etapa por vez"
        className="w-full p-3 rounded-xl border border-slate-300 text-xs sm:text-sm font-semibold text-emerald-900" />
      ${
        back.includes('$') &&
        jsx`<div
className="mt-1 p-2 rounded-lg bg-emerald-50 text-xs">
${'Preview: '}
<${RichMathText}
  text=${back} />
</div>`
      }
    </div>
  </div>
  <div
    className="grid grid-cols-1 sm:grid-cols-2 gap-3">
    <div>
      <label
        className="block text-xs font-bold text-slate-700 mb-1">
        Explicação Guiada (Por quê / Como)
      </label>
      <textarea
        rows=${2}
        value=${explanation}
        onChange=${(e) => setExplanation(e.target.value)}
        className="w-full p-2.5 rounded-xl border border-slate-300 text-xs" />
    </div>
    <div>
      <label
        className="block text-xs font-bold text-slate-700 mb-1">
        Mnemônico / Macete
      </label>
      <textarea
        rows=${2}
        value=${mnemonic}
        onChange=${(e) => setMnemonic(e.target.value)}
        className="w-full p-2.5 rounded-xl border border-slate-300 text-xs" />
    </div>
  </div>
  ${
    card.card_type !== 'html_interactive'
      ? jsx`<div
className="grid grid-cols-1 sm:grid-cols-2 gap-3">
<div>
  <label
    className="block text-xs font-bold text-slate-700 mb-1">
    Síntese Curta p/ Botão do Quiz (mesmo tamanho dos distratores)
  </label>
  <input
    type="text"
    value=${quizAnswer}
    onChange=${(e) => setQuizAnswer(e.target.value)}
    placeholder="Opcional: 1 frase enxuta para Múltipla Escolha..."
    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs mb-2" />
  <label
    className="block text-xs font-bold text-slate-700 mb-1">
    Distratores / Alternativas Erradas (1 por linha, mesmo tamanho)
  </label>
  <textarea
    rows=${3}
    value=${distractorsText}
    onChange=${(e) => setDistractorsText(e.target.value)}
    className="w-full p-2.5 rounded-xl border border-slate-300 text-xs font-mono" />
</div>
<div
  className="space-y-2">
  <div>
    <label
      className="block text-xs font-bold text-slate-700 mb-1">
      Frase Cloze (
      <code>
        ${'{{c1::termo}}'}
      </code>
      )
    </label>
    <input
      type="text"
      value=${clozeSentence}
      onChange=${(e) => setClozeSentence(e.target.value)}
      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
  </div>
  <div>
    <label
      className="block text-xs font-bold text-slate-700 mb-1">
      Dica Rápida (Botão Pedir Dica)
    </label>
    <input
      type="text"
      value=${hint}
      onChange=${(e) => setHint(e.target.value)}
      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
  </div>
</div>
</div>`
      : jsx`<div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-xs font-bold text-pink-700">
              Código Interativo deste Cartão (HTML / CSS / JS)
            </label>
            <div className="inline-flex gap-1 bg-slate-100 p-0.5 rounded-lg">
              ${[
                { id: 'html', label: 'HTML' },
                { id: 'css', label: 'CSS' },
                { id: 'js', label: 'JS' },
              ].map(
                (t) => jsx`<button
                  key=${t.id}
                  type="button"
                  onClick=${() => setActiveHtmlTab(t.id)}
                  className=${`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                    activeHtmlTab === t.id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}>
                  ${t.label}
                </button>`,
              )}
            </div>
          </div>
          <textarea
            rows=${6}
            value=${
              activeHtmlTab === 'html'
                ? htmlContent
                : activeHtmlTab === 'css'
                  ? cssContent
                  : jsContent
            }
            onChange=${(e) => {
              if (activeHtmlTab === 'html') setHtmlContent(e.target.value);
              else if (activeHtmlTab === 'css') setCssContent(e.target.value);
              else setJsContent(e.target.value);
            }}
            spellCheck=${false}
            className="w-full p-3 rounded-xl bg-slate-950 text-emerald-300 font-mono text-xs" />
        </div>`
  }
  <div
    className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
    <div>
      <label
        className="block text-xs font-bold text-slate-700 mb-1">
        Tags separadas por vírgula
      </label>
      <input
        type="text"
        value=${tagsText}
        onChange=${(e) => setTagsText(e.target.value)}
        placeholder="anatomia, prova, importante"
        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold" />
    </div>
    <div
      className="flex items-center gap-2 pt-4">
      ${
        imageUrl &&
        jsx`<img
src=${imageUrl}
alt="Preview"
className="w-11 h-11 rounded-xl object-cover border border-slate-200" />`
      }
      <label
        className="px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer">
        <${ImagePlus}
          className="w-4 h-4" />
        ${imageUrl ? 'Trocar Imagem' : 'Anexar Imagem'}
        <input
          type="file"
          accept="image/*"
          onChange=${handleImagePick}
          className="hidden" />
      </label>
      ${
        imageUrl &&
        jsx`<button
type="button"
onClick=${() => setCroppingImage(true)}
className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
title="Recortar parte importante da imagem">
<${Crosshair}
  className="w-3.5 h-3.5" />
Recortar
</button>`
      }
      ${
        imageUrl &&
        jsx`<button
type="button"
onClick=${() => {
  setImageUrl('');
  setImageCaption('');
}}
className="p-2 rounded-xl bg-rose-50 text-rose-600 hover:bg-rose-100 cursor-pointer"
title="Remover imagem">
<${Trash2}
  className="w-4 h-4" />
</button>`
      }
      <span
        className="text-[11px] font-bold text-slate-400 hidden sm:inline">
        ${'ou cole com '}
        <kbd
          className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
          Ctrl+V
        </kbd>
      </span>
    </div>
  </div>
  ${
    pasteNotice &&
    jsx`<div
className="px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800">
${pasteNotice}
</div>`
  }
  <div
    className="rounded-2xl bg-slate-50 border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-2">
    <div
      className="flex items-center gap-2 text-xs font-extrabold text-slate-700">
      <${Rotate3d}
        className="w-4 h-4 text-indigo-600" />
      <span>
        Química 3D Espacial (Cadeia Carbônica / Geometria):
      </span>
    </div>
    <select
      value=${molecule3d ? Object.entries(MOLECULE_PRESETS).find(([, v]) => v.name === molecule3d.name)?.[0] || 'custom' : ''}
      onChange=${(e) => {
        const key = e.target.value;
        if (!key) setMolecule3d(null);
        else if (MOLECULE_PRESETS[key]) setMolecule3d(MOLECULE_PRESETS[key]);
      }}
      className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800">
      <option
        value="">
        Nenhuma molécula 3D
      </option>
      ${
        molecule3d &&
        !Object.values(MOLECULE_PRESETS).some((v) => v.name === molecule3d.name) &&
        jsx`<option
value="custom">
${''}
${molecule3d.name || 'Molécula 3D da IA'}
</option>`
      }
      ${Object.entries(MOLECULE_PRESETS).map(
        ([k, v]) => jsx`<option
key=${k}
value=${k}>
${''}
${v.name}
</option>`,
      )}
    </select>
  </div>
  <div
    className="rounded-2xl bg-slate-50 border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-extrabold text-slate-700">Bandeira (Anki Flag):</span>
      ${ANKI_FLAGS.slice(0, 5).map(
        (fm) => jsx`<button
          key=${fm.id}
          type="button"
          onClick=${() => setFlag(fm.id)}
          className=${`px-2.5 py-1 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
            flag === fm.id ? fm.badgeCls : 'bg-white border-slate-200 text-slate-600'
          }`}>
          <span className=${`w-2.5 h-2.5 rounded-full ${fm.dotBg}`} />
          ${fm.short}
        </button>`,
      )}
    </div>

    ${
      !card.is_reversed_sibling &&
      card.card_type !== 'html_interactive' &&
      jsx`<label className="inline-flex items-center gap-2 text-xs font-bold text-indigo-700 cursor-pointer">
        <input
          type="checkbox"
          checked=${createReverse}
          onChange=${(e) => setCreateReverse(e.target.checked)}
          className="rounded" />
        <${RefreshCw} className="w-3.5 h-3.5" />
        Gerar também cartão reverso (Verso → Frente)
      </label>`
    }
  </div>

  <div
    className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-slate-100">
    <button
      type="button"
      disabled=${saving}
      onClick=${handleSplitCardInTwo}
      title="Divide este cartão em 2 cartões menores para facilitar a memorização"
      className="px-3.5 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
      <${GitBranch}
        className="w-3.5 h-3.5 text-indigo-600" />
      Dividir em 2 cartões
    </button>
    <div className="flex items-center gap-2.5 ml-auto">
    <button
      type="button"
      onClick=${onClose}
      className="px-5 py-3 rounded-2xl btn-duo-neutral text-xs sm:text-sm font-bold cursor-pointer">
      Cancelar
    </button>
    <button
      type="submit"
      disabled=${saving}
      className="px-6 py-3 rounded-2xl btn-duo-green text-xs sm:text-sm font-extrabold inline-flex items-center gap-2 cursor-pointer">
      <${CheckCircle2}
        className="w-4 h-4" />
      Salvar Alterações
    </button>
    </div>
  </div>
</form>
${
  croppingImage &&
  imageUrl &&
  jsx`<${ImageCropperModal}
    imageUrl=${imageUrl}
    onClose=${() => setCroppingImage(false)}
    onApply=${(croppedUri) => {
      setImageUrl(croppedUri);
      setCroppingImage(false);
    }} />`
}
</${ModalPortal}>`;
}

registerOnAG({ CardEditorModal });
export { CardEditorModal };
