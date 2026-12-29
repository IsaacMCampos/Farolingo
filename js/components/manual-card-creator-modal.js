/**
 * ============================================================================
 * FAROLINGO — Criador Rápido de Cartão Manual ("+ Novo Cartão")
 * Arquivo: js/components/manual-card-creator-modal.js
 * ============================================================================
 *
 * Permite criar cartões manualmente em segundos direto de "Meus Baralhos" ou de
 * dentro de qualquer baralho aberto, com suporte completo a:
 *   - Modo Frente/Verso (com opção de gerar par Reverso automático `Verso → Frente`)
 *   - Modo Omissão Cloze (`{{c1::...}}`, `{{c2::...}}` gerando cartões irmãos estilo Anki)
 *   - Fórmulas LaTeX (`$...$` e `$$...$$`) com pré-visualização em tempo real
 *   - Upload ou colagem rápida de imagem (`Ctrl+V`) com recorte integrado
 *   - Criação contínua com `Ctrl+Enter` ("Salvar e criar outro") mantendo baralho e tags
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { formatFolderBreadcrumb } from '../utils/deck-tree.js';
import { fileToCompactImageDataUri } from '../utils/image.js';
import { formatSelectDeckIcon } from './deck-icon-picker-modal.js';
import { ImageCropperModal } from './image-cropper-modal.js';
import { ModalPortal } from './modal-portal.js';
import { RichMathText } from './rich-math-text.js';

const { useEffect, useRef, useState } = React;
const {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Crosshair,
  ImagePlus,
  Layers,
  PlusCircle,
  RefreshCw,
  Trash2,
  X,
} = Icons;

export function ManualCardCreatorModal({
  decks = [],
  initialDeckId = null,
  initialFolderPrefix = '',
  onClose,
  onCreated,
}) {
  const defaultDeckValue = initialDeckId
    ? String(initialDeckId)
    : decks[0]?.id
      ? String(decks[0].id)
      : '__new__';

  const [selectedDeckId, setSelectedDeckId] = useState(defaultDeckValue);
  const [newDeckTitle, setNewDeckTitle] = useState(
    initialFolderPrefix ? `${initialFolderPrefix}::Novo Baralho` : '',
  );
  const [cardMode, setCardMode] = useState('basic'); // 'basic' | 'cloze'
  const [createReverse, setCreateReverse] = useState(false);
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  const [explanation, setExplanation] = useState('');
  const [hint, setHint] = useState('');
  const [mnemonic, setMnemonic] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imageCaption, setImageCaption] = useState('');
  const [showExtraFields, setShowExtraFields] = useState(false);
  const [croppingImage, setCroppingImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [savedBanner, setSavedBanner] = useState('');

  const frontInputRef = useRef(null);
  const DRAFT_STORAGE_KEY = 'farolingo_manual_card_draft_v1';

  const isDirty = Boolean(
    front.trim() ||
      back.trim() ||
      explanation.trim() ||
      hint.trim() ||
      mnemonic.trim() ||
      imageUrl,
  );

  // Restaura rascunho não salvo caso o modal tenha sido fechado sem querer (G5)
  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
      if (raw) {
        const draft = JSON.parse(raw);
        if (draft && (draft.front || draft.back || draft.explanation)) {
          if (draft.cardMode) setCardMode(draft.cardMode);
          if (draft.front) setFront(String(draft.front));
          if (draft.back) setBack(String(draft.back));
          if (draft.explanation) setExplanation(String(draft.explanation));
          if (draft.hint) setHint(String(draft.hint));
          if (draft.mnemonic) setMnemonic(String(draft.mnemonic));
          if (draft.tagsText) setTagsText(String(draft.tagsText));
          if (draft.explanation || draft.hint || draft.mnemonic) setShowExtraFields(true);
          setSavedBanner('Rascunho anterior restaurado automaticamente.');
          setTimeout(() => setSavedBanner(''), 3200);
        }
      }
    } catch {}
    const t = setTimeout(() => frontInputRef.current?.focus(), 60);
    return () => clearTimeout(t);
  }, []);

  // Autosave leve do rascunho em digitação (sem salvar data URIs pesadas)
  useEffect(() => {
    try {
      if (!front.trim() && !back.trim() && !explanation.trim()) {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
        return;
      }
      localStorage.setItem(
        DRAFT_STORAGE_KEY,
        JSON.stringify({
          cardMode,
          front,
          back,
          explanation,
          hint,
          mnemonic,
          tagsText,
          updatedAt: Date.now(),
        }),
      );
    } catch {}
  }, [cardMode, front, back, explanation, hint, mnemonic, tagsText]);

  // Suporte direto a Ctrl+V de imagem na janela do criador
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
      setSavedBanner('Imagem da área de transferência anexada!');
      setTimeout(() => setSavedBanner(''), 2800);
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

  function wrapSelectionInCloze(incrementIndex = true) {
    const el = frontInputRef.current;
    const existingNums = [...front.matchAll(/\{\{c(\d+)::/gi)].map((m) => Number(m[1]));
    const maxNum = existingNums.length > 0 ? Math.max(...existingNums) : 0;
    const nextNum = incrementIndex ? maxNum + 1 : Math.max(1, maxNum);

    if (!el) {
      setFront((prev) => `${prev}${prev ? ' ' : ''}{{c${nextNum}::termo}}`);
      if (cardMode !== 'cloze') setCardMode('cloze');
      return;
    }

    const start = el.selectionStart ?? front.length;
    const end = el.selectionEnd ?? front.length;
    const selected = front.slice(start, end) || 'termo';
    const replacement = `{{c${nextNum}::${selected}}}`;
    const updated = `${front.slice(0, start)}${replacement}${front.slice(end)}`;
    setFront(updated);
    if (cardMode !== 'cloze') setCardMode('cloze');

    requestAnimationFrame(() => {
      el.focus();
      const selStart = start + `{{c${nextNum}::`.length;
      el.setSelectionRange(selStart, selStart + selected.length);
    });
  }

  async function submitCard(keepOpenForAnother = false) {
    setErrorMsg('');
    if (selectedDeckId === '__new__' && !newDeckTitle.trim()) {
      setErrorMsg('Informe o nome do novo baralho (use Pasta::Baralho se quiser subpasta).');
      return;
    }
    if (!front.trim()) {
      setErrorMsg(
        cardMode === 'cloze'
          ? 'Digite a frase com pelo menos uma lacuna {{c1::...}}.'
          : 'Preencha a frente (pergunta) do cartão.',
      );
      frontInputRef.current?.focus();
      return;
    }
    if (cardMode === 'basic' && !back.trim() && !/\{\{c\d+::/i.test(front)) {
      setErrorMsg('Preencha o verso (resposta) do cartão.');
      return;
    }

    setSaving(true);
    try {
      const tags = tagsText
        .split(/[,\s]+/)
        .map((t) => t.replace(/^#+/, '').trim().toLowerCase())
        .filter(Boolean);

      const res = await fetch('/api/cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deck_id: selectedDeckId === '__new__' ? '__new__' : Number(selectedDeckId),
          new_deck_title: selectedDeckId === '__new__' ? newDeckTitle.trim() : '',
          note_type: cardMode === 'cloze' ? 'cloze' : 'basic',
          front: front.trim(),
          back: back.trim(),
          explanation: explanation.trim(),
          hint: hint.trim(),
          mnemonic: mnemonic.trim(),
          tags,
          image_url: imageUrl,
          image_caption: imageCaption,
          createReverse: cardMode === 'basic' && createReverse,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Erro ao salvar cartão.');
        return;
      }

      if (data.deckId && selectedDeckId === '__new__') {
        setSelectedDeckId(String(data.deckId));
        setNewDeckTitle('');
      }

      try {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch {}
      scheduleBackgroundCloudPush('manual-card-create');
      await onCreated?.(data);

      if (keepOpenForAnother) {
        setFront('');
        setBack('');
        setExplanation('');
        setHint('');
        setMnemonic('');
        setImageUrl('');
        setImageCaption('');
        setSavedBanner(
          data.createdCount > 1
            ? `${data.createdCount} cartões irmãos salvos! Pronto para o próximo.`
            : 'Cartão salvo! Pronto para o próximo.',
        );
        setTimeout(() => setSavedBanner(''), 2800);
        requestAnimationFrame(() => frontInputRef.current?.focus());
      } else {
        onClose?.();
      }
    } catch (err) {
      setErrorMsg(err.message || 'Falha ao criar cartão.');
    } finally {
      setSaving(false);
    }
  }

  function handleFormKeyDown(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      submitCard(true);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      wrapSelectionInCloze(!e.altKey);
    }
  }

  function handleRequestClose() {
    if (saving) return;
    onClose?.();
  }

  return jsx`<${ModalPortal}
    onClose=${saving ? undefined : handleRequestClose}
    closeOnBackdrop=${!saving && !isDirty}
    closeOnEscape=${!saving}>
    <form
      onKeyDown=${handleFormKeyDown}
      onSubmit=${(e) => {
        e.preventDefault();
        submitCard(false);
      }}
      className="ag-modal ag-modal-dialog max-w-2xl p-5 sm:p-6 space-y-4 overflow-y-auto animate-pop">
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <span className="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[11px] font-extrabold uppercase">
            Novo Cartão Manual
          </span>
          <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 mt-1">
            Adicionar Cartão Rápido (Frente/Verso, Cloze ou LaTeX)
          </h2>
        </div>
        <button
          type="button"
          onClick=${handleRequestClose}
          aria-label="Fechar"
          className="p-2 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer">
          <${X} className="w-5 h-5" />
        </button>
      </div>

      ${
        savedBanner &&
        jsx`<div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center gap-2">
          <${CheckCircle2} className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>${savedBanner}</span>
        </div>`
      }

      ${
        errorMsg &&
        jsx`<div className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">
          ${errorMsg}
        </div>`
      }

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">Baralho de destino</label>
          <select
            value=${selectedDeckId}
            onChange=${(e) => setSelectedDeckId(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm font-semibold bg-white">
            ${decks.map(
              (d) => jsx`<option key=${d.id} value=${String(d.id)}>
                ${formatSelectDeckIcon(d.icon)} ${formatFolderBreadcrumb(d.title)}
              </option>`,
            )}
            <option value="__new__">+ Criar novo baralho...</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">Tipo de nota</label>
          <div className="grid grid-cols-2 gap-1 bg-slate-100 p-1 rounded-xl text-xs font-bold">
            <button
              type="button"
              onClick=${() => setCardMode('basic')}
              className=${`py-1.5 px-2 rounded-lg cursor-pointer transition ${
                cardMode === 'basic'
                  ? 'bg-white text-indigo-700 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}>
              Frente e Verso
            </button>
            <button
              type="button"
              onClick=${() => setCardMode('cloze')}
              className=${`py-1.5 px-2 rounded-lg cursor-pointer transition ${
                cardMode === 'cloze'
                  ? 'bg-white text-indigo-700 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}>
              Omissão Cloze
            </button>
          </div>
        </div>
      </div>

      ${
        selectedDeckId === '__new__' &&
        jsx`<div>
          <label className="block text-xs font-bold text-indigo-700 mb-1">
            Nome do novo baralho (use <code>Pasta::Subbaralho</code> se quiser hierarquia)
          </label>
          <input
            type="text"
            value=${newDeckTitle}
            onChange=${(e) => setNewDeckTitle(e.target.value)}
            placeholder="Ex.: Biologia::Citologia::Organelas"
            className="w-full px-3.5 py-2 rounded-xl border border-indigo-300 bg-indigo-50/30 text-sm font-semibold focus:border-indigo-500 focus:outline-none" />
        </div>`
      }

      ${
        cardMode === 'basic'
          ? jsx`<div className="space-y-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-bold text-slate-700">
                    Frente / Pergunta (suporta LaTeX <code>$x^2$</code>)
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-indigo-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked=${createReverse}
                      onChange=${(e) => setCreateReverse(e.target.checked)}
                      className="accent-indigo-600" />
                    <${RefreshCw} className="w-3 h-3" />
                    Criar par Reverso (Verso → Frente)
                  </label>
                </div>
                <textarea
                  ref=${frontInputRef}
                  rows=${3}
                  value=${front}
                  onChange=${(e) => setFront(e.target.value)}
                  placeholder="Ex.: Qual organela é responsável pela respiração celular aeróbica?"
                  className="w-full p-3 rounded-xl border border-slate-300 text-xs sm:text-sm font-medium focus:border-indigo-500 focus:outline-none" />
                ${
                  front.includes('$') &&
                  jsx`<div className="mt-1 p-2 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                    Preview: <${RichMathText} text=${front} />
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
                    className="px-2 py-0.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer">
                    <${Layers} className="w-3 h-3" />
                    + Etapa progressiva
                  </button>
                </div>
                <textarea
                  rows=${3}
                  value=${back}
                  onChange=${(e) => setBack(e.target.value)}
                  placeholder="Ex.: Mitocôndria (matriz mitocondrial e cristas mitocondriais)."
                  className="w-full p-3 rounded-xl border border-slate-300 text-xs sm:text-sm font-semibold text-emerald-900 focus:border-indigo-500 focus:outline-none" />
                ${
                  back.includes('$') &&
                  jsx`<div className="mt-1 p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs">
                    Preview: <${RichMathText} text=${back} />
                  </div>`
                }
              </div>
            </div>`
          : jsx`<div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="block text-xs font-bold text-slate-700">
                  Texto com Lacunas Cloze (<code>${'{{c1::resposta}}'}</code>, <code>${'{{c2::outra}}'}</code>)
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick=${() => wrapSelectionInCloze(true)}
                    title="Selecione uma palavra e clique (ou Ctrl+Shift+C) para criar nova lacuna {{c1}}, {{c2}}..."
                    className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer">
                    [+ Ocultar seleção]
                  </button>
                  <button
                    type="button"
                    onClick=${() => wrapSelectionInCloze(false)}
                    title="Ocultar na mesma lacuna do último número (Ctrl+Alt+Shift+C)"
                    className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold cursor-pointer">
                    Mesmo c#
                  </button>
                </div>
              </div>
              <textarea
                ref=${frontInputRef}
                rows=${4}
                value=${front}
                onChange=${(e) => setFront(e.target.value)}
                placeholder="Ex.: A {{c1::mitocôndria}} realiza a respiração celular e sintetiza {{c2::ATP}}."
                className="w-full p-3 rounded-xl border border-slate-300 text-xs sm:text-sm font-medium focus:border-indigo-500 focus:outline-none" />
              <p className="text-[11px] text-slate-500">
                Dica: Se usar <code>c1</code> e <code>c2</code> na mesma frase, o Farolingo cria automaticamente cartões irmãos separados (igual ao Anki)!
              </p>
              ${
                front.trim() &&
                jsx`<div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                  <span className="font-bold text-slate-500 mr-1">Preview:</span>
                  <${RichMathText} text=${front} />
                </div>`
              }
            </div>`
      }

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">
            Tags (separadas por vírgula)
          </label>
          <input
            type="text"
            value=${tagsText}
            onChange=${(e) => setTagsText(e.target.value)}
            placeholder="revisao, prova, importante"
            className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold" />
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:pt-5">
          ${
            imageUrl &&
            jsx`<img
              src=${imageUrl}
              alt="Anexo"
              className="w-10 h-10 rounded-xl object-cover border border-slate-200" />`
          }
          <label className="px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer">
            <${ImagePlus} className="w-4 h-4" />
            ${imageUrl ? 'Trocar imagem' : 'Imagem / Ctrl+V'}
            <input type="file" accept="image/*" onChange=${handleImagePick} className="hidden" />
          </label>
          ${
            imageUrl &&
            jsx`<button
              type="button"
              onClick=${() => setCroppingImage(true)}
              className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer">
              <${Crosshair} className="w-3.5 h-3.5" />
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
              <${Trash2} className="w-4 h-4" />
            </button>`
          }
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50/70">
        <button
          type="button"
          onClick=${() => setShowExtraFields((v) => !v)}
          className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-bold text-slate-700 cursor-pointer">
          <span>Explicação extra, Dica e Mnemônico (opcional)</span>
          ${showExtraFields ? jsx`<${ChevronDown} className="w-4 h-4" />` : jsx`<${ChevronRight} className="w-4 h-4" />`}
        </button>
        ${
          showExtraFields &&
          jsx`<div className="px-3.5 pb-3.5 pt-1 grid grid-cols-1 sm:grid-cols-3 gap-2.5 border-t border-slate-200/70">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Explicação</label>
              <textarea
                rows=${2}
                value=${explanation}
                onChange=${(e) => setExplanation(e.target.value)}
                placeholder="Contexto ou justificativa..."
                className="w-full p-2 rounded-lg border border-slate-300 bg-white text-xs" />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Dica rápida [H]</label>
              <textarea
                rows=${2}
                value=${hint}
                onChange=${(e) => setHint(e.target.value)}
                placeholder="Pista sem entregar a resposta..."
                className="w-full p-2 rounded-lg border border-slate-300 bg-white text-xs" />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Mnemônico</label>
              <textarea
                rows=${2}
                value=${mnemonic}
                onChange=${(e) => setMnemonic(e.target.value)}
                placeholder="Associação para lembrar..."
                className="w-full p-2 rounded-lg border border-slate-300 bg-white text-xs" />
            </div>
          </div>`
        }
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
        <span className="text-[11px] text-slate-400 font-medium">
          Atalho rápido: <kbd className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">Ctrl+Enter</kbd> salva e abre o próximo
        </span>

        <div className="flex flex-wrap items-center gap-2 ml-auto">
          <button
            type="button"
            disabled=${saving}
            onClick=${handleRequestClose}
            className="px-3.5 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer">
            Cancelar
          </button>
          <button
            type="button"
            disabled=${saving}
            onClick=${() => submitCard(true)}
            className="px-3.5 py-2.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
            <${PlusCircle} className="w-4 h-4" />
            Salvar e criar outro
          </button>
          <button
            type="submit"
            disabled=${saving}
            className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
            <${Check} className="w-4 h-4" />
            ${saving ? 'Salvando...' : 'Salvar cartão'}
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

registerOnAG({ ManualCardCreatorModal });
