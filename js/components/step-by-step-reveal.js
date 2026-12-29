/**
 * ============================================================================
 * FAROLINGO — Cartões de Resolução em Etapas (`{{c1::Passo 1}}` → `{{c2::Passo 2}}`)
 * Arquivo: js/components/step-by-step-reveal.js
 * ============================================================================
 *
 * Permite revelar demonstrações, resoluções de exatas ou raciocínios longos
 * passo a passo dentro do mesmo cartão, evitando mostrar uma parede de texto
 * de uma só vez.
 *
 * Formatos aceitos automaticamente:
 *   1) Sintaxe Anki Multi-Cloze: `{{c1::...}}`, `{{c2::...}}`, `{{c3::...}}`
 *      (com dica opcional `{{c1::resposta::dica}}`)
 *   2) Separador explícito de blocos: `---passo---`
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { parseClozeSegments } from '../core/math-text.js';
import { RichMathText } from './rich-math-text.js';

const { ArrowRight, CheckCircle2, Eye, Layers } = Icons;

/**
 * Analisa se um texto possui múltiplas etapas progressivas (`{{c1}}` + `{{c2}}...` ou `---passo---`).
 * Retorna `{ isMultiStep: false }` para cartões comuns ou os metadados completos das etapas.
 */
export function parseProgressiveResolution(rawText = '') {
  const text = String(rawText || '');
  if (!text.trim()) return { isMultiStep: false, totalSteps: 0 };

  // Formato A: Múltiplas lacunas numeradas `{{c1::...}}`, `{{c2::...}}`...
  if (/\{\{c\d+::/i.test(text)) {
    const segments = parseClozeSegments(text);
    const clozeNums = Array.from(
      new Set(
        segments
          .filter((s) => s.type === 'cloze')
          .map((s) => Number(s.clozeNum || 1)),
      ),
    ).sort((a, b) => a - b);

    if (clozeNums.length >= 2) {
      return {
        isMultiStep: true,
        kind: 'cloze_steps',
        totalSteps: clozeNums.length,
        stepNumbers: clozeNums,
        segments,
      };
    }
  }

  // Formato B: Blocos separados por `---passo---`
  if (/---\s*passo\s*---/i.test(text)) {
    const blocks = text
      .split(/---\s*passo\s*---/i)
      .map((b) => b.trim())
      .filter(Boolean);
    if (blocks.length >= 2) {
      return {
        isMultiStep: true,
        kind: 'block_steps',
        totalSteps: blocks.length,
        blocks,
      };
    }
  }

  return { isMultiStep: false, totalSteps: 0 };
}

/**
 * Renderiza a resolução progressiva passo a passo no verso do cartão.
 */
export function StepByStepReveal({
  parsed,
  revealedCount,
  onRevealNext,
  onRevealUpTo,
  onRevealAll,
}) {
  if (!parsed?.isMultiStep) return null;

  const total = parsed.totalSteps;
  const allRevealed = revealedCount >= total;

  return jsx`<div className="space-y-3.5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-100/80 text-emerald-900 text-[11px] font-bold">
        <${Layers} className="w-3.5 h-3.5 text-emerald-700" />
        Resolução em etapas · ${Math.min(revealedCount, total)}/${total}
      </span>

      ${
        !allRevealed &&
        jsx`<button
          type="button"
          onClick=${onRevealAll}
          className="px-2.5 py-1 rounded-lg bg-white/80 hover:bg-white border border-emerald-200 text-[11px] font-semibold text-emerald-800 inline-flex items-center gap-1 cursor-pointer">
          <${Eye} className="w-3 h-3" />
          Mostrar tudo
        </button>`
      }
    </div>

    ${
      parsed.kind === 'cloze_steps' &&
      jsx`<div className="text-base sm:text-lg font-semibold text-emerald-950 leading-relaxed space-y-1">
        ${parsed.segments.map((seg, idx) => {
          if (seg.type !== 'cloze') {
            return jsx`<${RichMathText} key=${idx} text=${seg.value} inlineFlow />`;
          }
          const stepIdx = parsed.stepNumbers.indexOf(Number(seg.clozeNum || 1));
          const isShown = stepIdx !== -1 && stepIdx < revealedCount;
          const isNext = stepIdx === revealedCount;

          if (isShown) {
            return jsx`<span
              key=${idx}
              className="inline-block mx-1 my-0.5 px-2.5 py-0.5 rounded-lg bg-white border border-emerald-300 text-emerald-950 font-bold animate-pop">
              <${RichMathText} text=${seg.answer} inline />
            </span>`;
          }

          return jsx`<button
            key=${idx}
            type="button"
            onClick=${() => onRevealUpTo?.(stepIdx + 1)}
            title="Clique para revelar esta etapa"
            className=${`inline-flex items-center gap-1 mx-1 my-0.5 px-2.5 py-0.5 rounded-lg text-xs font-bold cursor-pointer transition ${
              isNext
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-emerald-200/70 text-emerald-900 hover:bg-emerald-200'
            }`}>
            <span>Etapa ${stepIdx + 1}${seg.hint ? ` · ${seg.hint}` : ''}</span>
          </button>`;
        })}
      </div>`
    }

    ${
      parsed.kind === 'block_steps' &&
      jsx`<div className="space-y-2.5">
        ${parsed.blocks.map((blockText, idx) => {
          const isShown = idx < revealedCount;
          if (!isShown) return null;
          const isFinal = idx === total - 1;
          return jsx`<div
            key=${idx}
            className="rounded-xl bg-white/90 border border-emerald-200 p-3.5 space-y-1 animate-pop">
            <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 flex items-center gap-1">
              ${isFinal ? jsx`<${CheckCircle2} className="w-3.5 h-3.5" />` : null}
              <span>${isFinal ? `Passo Final (${idx + 1}/${total})` : `Passo ${idx + 1} de ${total}`}</span>
            </div>
            <div className="text-sm sm:text-base font-semibold text-slate-900 leading-relaxed">
              <${RichMathText} text=${blockText} />
            </div>
          </div>`;
        })}
      </div>`
    }

    ${
      !allRevealed &&
      jsx`<button
        type="button"
        onClick=${onRevealNext}
        className="w-full py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer">
        <span>
          ${
            revealedCount + 1 >= total
              ? `Revelar passo final (${total}/${total}) · Espaço`
              : `Revelar próximo passo (${revealedCount + 1}/${total}) · Espaço`
          }
        </span>
        <${ArrowRight} className="w-4 h-4" />
      </button>`
    }
  </div>`;
}

registerOnAG({ StepByStepReveal, parseProgressiveResolution });
