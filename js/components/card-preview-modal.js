/**
 * ============================================================================
 * FAROLINGO — Visualizador Completo de Cartão no Estilo de Revisão ("Olhinho")
 * Arquivo: js/components/card-preview-modal.js
 * ============================================================================
 *
 * Exibe qualquer cartão do baralho por completo (sem truncar texto, provas
 * matemáticas em múltiplas linhas, imagens, HTML interativo, mapas mentais ou
 * moléculas 3D) exatamente com a mesma identidade visual limpa da tela de
 * revisão, porém somente para leitura — mostrando Pergunta (Frente) e
 * Resposta (Verso) visíveis ao mesmo tempo e permitindo folhear o baralho
 * inteiro com `← Anterior` / `Próximo →` (ou setas do teclado).
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { maskClozeAsBlank, parseClozeSegments, stripHtmlKeepMath, unwrapAllClozeText } from '../core/math-text.js';
import { formatFolderBreadcrumb } from '../utils/deck-tree.js';
import { hasInteractiveHtmlControls } from '../utils/latex-render.js';
import { speakText } from '../utils/speech.js';
import { HtmlSandboxRunner } from './html-sandbox-runner.js';
import { MindMapClozePlayer } from './mind-map-cloze-player.js';
import { ModalPortal } from './modal-portal.js';
import { Molecule3DViewer } from './molecule-3d-viewer.js';
import { RichMathText } from './rich-math-text.js';

const {
  ArrowLeft,
  ArrowRight,
  Eye,
  Folder,
  Maximize2,
  PauseCircle,
  Pencil,
  Tag,
  Volume2,
  X,
} = Icons;
const { useEffect, useState } = React;

const INTERNAL_TAG_PREFIX = /^(modo-|importado-json$|estudo$)/i;

/**
 * Evita exibir `Explicação Passo a Passo` quando ela apenas repete literalmente
 * a própria resposta do cartão (`title: back.`).
 */
function hasMeaningfulDistinctExplanation(card) {
  const rawExp = String(card?.explanation || '').trim();
  if (!rawExp) return false;
  const norm = (s) =>
    stripHtmlKeepMath(String(s || ''))
      .toLowerCase()
      .replace(/[.:;,\s]+/g, ' ')
      .trim();
  const expNorm = norm(rawExp);
  const backNorm = norm(card?.back || '');
  const titlePlusBack = norm(`${card?.title || ''} ${card?.back || ''}`);
  if (!expNorm) return false;
  if (expNorm === backNorm || expNorm === titlePlusBack) return false;
  return true;
}

function CardPreviewModal({
  card: initialCard,
  cards = [],
  deckTitle = '',
  decksById = null,
  onClose,
  onEditCard = null,
}) {
  const list = Array.isArray(cards) && cards.length > 0 ? cards : initialCard ? [initialCard] : [];
  const startIdx = Math.max(
    0,
    list.findIndex((c) => c && initialCard && c.id === initialCard.id),
  );
  const [currentIndex, setCurrentIndex] = useState(startIdx);
  const [zoomedImageUrl, setZoomedImageUrl] = useState(null);

  useEffect(() => {
    const idx = list.findIndex((c) => c && initialCard && c.id === initialCard.id);
    if (idx >= 0) setCurrentIndex(idx);
  }, [initialCard?.id, list.length]);

  const card = list[currentIndex] || initialCard;

  useEffect(() => {
    function handleKeyDown(e) {
      if (!card || zoomedImageUrl) return;
      if (e.key === 'ArrowLeft' && list.length > 1) {
        e.preventDefault();
        setCurrentIndex((i) => (i > 0 ? i - 1 : list.length - 1));
      } else if (e.key === 'ArrowRight' && list.length > 1) {
        e.preventDefault();
        setCurrentIndex((i) => (i < list.length - 1 ? i + 1 : 0));
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [card?.id, list.length, zoomedImageUrl]);

  if (!card) return null;

  const resolvedDeckTitle =
    deckTitle ||
    card.deck_title ||
    (decksById && card.deck_id ? decksById.get(card.deck_id)?.title : '') ||
    '';

  const interactiveHtmlSource =
    card.card_type === 'html_interactive'
      ? card.html_content || card.back || ''
      : hasInteractiveHtmlControls(card.back)
        ? card.back
        : '';

  const showPlainBackAlongsideHtml =
    Boolean(interactiveHtmlSource) &&
    Boolean(card.html_content) &&
    Boolean(card.back) &&
    card.back.trim() !== card.html_content.trim() &&
    !hasInteractiveHtmlControls(card.back);

  const visibleTags = Array.isArray(card.tags)
    ? card.tags.filter((t) => t && !INTERNAL_TAG_PREFIX.test(String(t)))
    : [];

  const showExplanation = hasMeaningfulDistinctExplanation(card);
  const backIsMultiLineOrLong =
    /<br\s*\/?>|\n|<\/?(?:p|div|ul|ol|li|table)\b/i.test(card.back || '') ||
    String(card.back || '').length > 95;

  return jsx`<${ModalPortal} onClose=${onClose}>
<div
  className="ag-modal-dialog max-w-3xl overflow-hidden flex flex-col animate-pop">

  <div
    className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
    <div
      className="flex items-center gap-2.5 min-w-0 flex-1">
      <div
        className="w-9 h-9 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
        <${Eye}
          className="w-5 h-5" />
      </div>
      <div
        className="min-w-0">
        <div
          className="flex items-center gap-2 flex-wrap">
          <span
            className="text-sm font-extrabold text-slate-900">
            Visualizar Cartão Completo
          </span>
          ${
            list.length > 1 &&
            jsx`<span
className="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-xs font-extrabold tabular-nums">
${currentIndex + 1} de ${list.length}
</span>`
          }
          ${
            card.suspended &&
            jsx`<span
className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-xs font-bold">
<${PauseCircle}
  className="w-3.5 h-3.5" />
Pausado
</span>`
          }
        </div>
        ${
          resolvedDeckTitle &&
          jsx`<div
className="text-xs font-semibold text-slate-500 truncate flex items-center gap-1 mt-0.5">
<${Folder}
  className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
<span
  className="truncate">
  ${formatFolderBreadcrumb(resolvedDeckTitle)}
</span>
</div>`
        }
      </div>
    </div>

    <div
      className="flex items-center gap-1.5 shrink-0">
      ${
        onEditCard &&
        jsx`<button
type="button"
onClick=${() => onEditCard(card)}
className="px-3 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-slate-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
title="Editar este cartão">
<${Pencil}
  className="w-3.5 h-3.5" />
Editar
</button>`
      }
      <button
        type="button"
        onClick=${onClose}
        className="p-2 rounded-xl bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 cursor-pointer"
        title="Fechar visualização (Esc)">
        <${X}
          className="w-5 h-5" />
      </button>
    </div>
  </div>

  <div
    className="p-5 sm:p-8 overflow-y-auto space-y-5 flex-1 bg-white">
    <div
      className="flex items-center justify-between gap-2 flex-wrap">
      <div
        className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-100 text-indigo-800 text-xs font-extrabold uppercase tracking-wide">
        Modo Leitura · Pergunta e Resposta
      </div>
      <span
        className="text-xs font-semibold text-slate-400">
        Somente visualização (não altera revisões)
      </span>
    </div>

    <div
      className="rounded-2xl bg-slate-50 border-2 border-slate-200 p-5 sm:p-6 space-y-4">
      <div
        className="flex items-center justify-between gap-2">
        <span
          className="text-xs font-extrabold uppercase tracking-wide text-indigo-700">
          Pergunta · Frente
        </span>
        ${
          card.front &&
          jsx`<button
type="button"
onClick=${() => speakText(card.front, card.audio_lang || 'auto')}
className="p-2 rounded-xl bg-indigo-50 text-indigo-600 hover:bg-indigo-100 shrink-0 cursor-pointer"
title="Ouvir pergunta">
<${Volume2}
  className="w-4 h-4" />
</button>`
        }
      </div>

      <div
        className="text-xl sm:text-2xl font-extrabold text-slate-900 leading-snug">
        <${RichMathText}
          text=${
            /\{\{c\d+::/i.test(card.front || '')
              ? maskClozeAsBlank(card.front)
              : card.front || card.title || ''
          } />
      </div>

      ${
        card.image_url &&
        jsx`<div
className="pt-1">
<div
  onClick=${() => setZoomedImageUrl(card.image_url)}
  className="relative rounded-2xl border border-slate-200 bg-white p-3 flex flex-col items-center cursor-pointer hover:border-indigo-300 transition">
  <img
    src=${card.image_url}
    alt=${card.image_caption || card.title || 'Ilustração do cartão'}
    className="max-h-60 w-auto object-contain rounded-xl" />
  ${
    card.image_caption &&
    jsx`<div
className="text-xs text-slate-500 font-medium mt-2 text-center">
<${RichMathText}
  text=${card.image_caption}
  inline />
</div>`
  }
  <span
    className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600">
    <${Maximize2}
      className="w-3 h-3" />
    Clique para ampliar imagem
  </span>
</div>
</div>`
      }

      ${
        card.molecule_3d &&
        jsx`<div
className="pt-1">
<${Molecule3DViewer}
  moleculeData=${card.molecule_3d}
  molecule=${card.molecule_3d}
  cardId=${`preview-mol-${card.id}`} />
</div>`
      }
    </div>

    <div
      className="rounded-2xl bg-emerald-50 border-2 border-emerald-200 p-5 sm:p-6 space-y-3">
      <div
        className="flex items-center justify-between gap-2">
        <span
          className="text-xs font-extrabold uppercase tracking-wide text-emerald-700">
          Resposta · Verso
        </span>
        ${
          (card.audio_text || card.back) &&
          !interactiveHtmlSource &&
          jsx`<button
type="button"
onClick=${() => speakText(card.audio_text || card.back, card.audio_lang || 'auto')}
className="p-2 rounded-xl bg-white/80 text-emerald-700 hover:bg-emerald-100 shrink-0 cursor-pointer"
title="Ouvir resposta">
<${Volume2}
  className="w-4 h-4" />
</button>`
        }
      </div>

      ${
        interactiveHtmlSource
          ? jsx`<div
className="space-y-3">
<${HtmlSandboxRunner}
  cardId=${`preview-card-${card.id}`}
  html=${interactiveHtmlSource}
  css=${card.css_content || ''}
  js=${card.js_content || ''}
  compact
  previewMode />
${
  showPlainBackAlongsideHtml &&
  jsx`<div
className="text-base font-semibold text-emerald-950 leading-relaxed pt-2 border-t border-emerald-200">
<${RichMathText}
  text=${card.back} />
</div>`
}
</div>`
          : jsx`<div className="space-y-3">
${
  (card.note_type === 'cloze' || (Array.isArray(card.tags) && card.tags.includes('modo-cloze'))) &&
  card.cloze_sentence &&
  /\{\{c\d+::/i.test(card.cloze_sentence) &&
  jsx`<div className="rounded-xl bg-white/85 border border-emerald-200 p-3.5 text-sm sm:text-base font-semibold text-slate-800 leading-relaxed">
    ${parseClozeSegments(card.cloze_sentence).map((seg, sIdx) =>
      seg.type === 'cloze'
        ? jsx`<span
            key=${sIdx}
            className="inline-block mx-1 px-2.5 py-0.5 rounded-lg bg-emerald-100 border border-emerald-400 text-emerald-950 font-extrabold">
            <${RichMathText} text=${seg.answer} inline />
          </span>`
        : jsx`<${RichMathText} key=${sIdx} text=${seg.value} inlineFlow />`,
    )}
  </div>`
}
<div
className=${backIsMultiLineOrLong ? 'text-base sm:text-lg font-semibold text-emerald-950 leading-relaxed' : 'text-lg sm:text-xl font-bold text-emerald-950 leading-relaxed'}>
<${RichMathText}
  text=${unwrapAllClozeText(card.back || '')} />
</div>
</div>`
      }
    </div>

    ${
      card.mindmap?.branches?.length > 0 &&
      jsx`<${MindMapClozePlayer}
card=${card}
previewMode />`
    }

    ${
      showExplanation &&
      jsx`<div
className="rounded-2xl bg-slate-50 border border-slate-200 p-4 text-sm text-slate-700 leading-relaxed">
<strong
  className="text-slate-900 block mb-1">
  Explicação Passo a Passo:
</strong>
<${RichMathText}
  text=${card.explanation} />
</div>`
    }

    ${
      card.mnemonic &&
      jsx`<div
className="rounded-2xl bg-amber-50/80 border border-amber-200 p-4 text-sm text-amber-950 leading-relaxed">
<strong
  className="block mb-0.5">
  Atalho de Memória:
</strong>
<${RichMathText}
  text=${card.mnemonic} />
</div>`
    }

    ${
      visibleTags.length > 0 &&
      jsx`<div
className="flex items-center gap-1.5 flex-wrap pt-1">
<${Tag}
  className="w-3.5 h-3.5 text-slate-400" />
${visibleTags.map(
  (t) => jsx`<span
key=${t}
className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">
#${t}
</span>`,
)}
</div>`
    }
  </div>

  <div
    className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
    ${
      list.length > 1
        ? jsx`<button
type="button"
onClick=${() => setCurrentIndex((i) => (i > 0 ? i - 1 : list.length - 1))}
className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 font-bold text-xs sm:text-sm flex items-center gap-1.5 cursor-pointer">
<${ArrowLeft}
  className="w-4 h-4" />
Anterior
</button>`
        : jsx`<div />`
    }

    <div
      className="text-xs font-bold text-slate-500 text-center">
      ${
        list.length > 1
          ? `Cartão ${currentIndex + 1} de ${list.length} · Use ← e → para navegar`
          : 'Visualização completa do cartão'
      }
    </div>

    ${
      list.length > 1
        ? jsx`<button
type="button"
onClick=${() => setCurrentIndex((i) => (i < list.length - 1 ? i + 1 : 0))}
className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs sm:text-sm flex items-center gap-1.5 cursor-pointer">
Próximo
<${ArrowRight}
  className="w-4 h-4" />
</button>`
        : jsx`<button
type="button"
onClick=${onClose}
className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs sm:text-sm cursor-pointer">
Fechar
</button>`
    }
  </div>
</div>

${
  zoomedImageUrl &&
  jsx`<${ModalPortal} onClose=${() => setZoomedImageUrl(null)}>
    <img
      src=${zoomedImageUrl}
      alt="Imagem ampliada"
      onClick=${() => setZoomedImageUrl(null)}
      className="max-h-[88vh] max-w-full object-contain rounded-2xl bg-white p-2 shadow-2xl cursor-zoom-out" />
  </${ModalPortal}>`
}
</${ModalPortal}>`;
}

registerOnAG({ CardPreviewModal, hasMeaningfulDistinctExplanation });
export { CardPreviewModal, hasMeaningfulDistinctExplanation };
