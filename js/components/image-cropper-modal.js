/**
 * ============================================================================
 * FAROLINGO — Recorte Rápido de Imagem (Crop Interativo)
 * Arquivo: js/components/image-cropper-modal.js
 * ============================================================================
 *
 * Permite recortar a parte importante de um print colado (`Ctrl+V`) ou foto
 * em poucos segundos antes de salvar no cartão ou desenhar oclusões.
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { cropImageDataUri } from '../utils/image.js';
import { ModalPortal } from './modal-portal.js';

const { Check, Crosshair, RotateCcw, X } = Icons;
const { useRef, useState } = React;

export function ImageCropperModal({ imageUrl, onApply, onClose }) {
  const [rect, setRect] = useState({ x: 8, y: 8, w: 84, h: 84 });
  const [dragging, setDragging] = useState(false);
  const [processing, setProcessing] = useState(false);
  const stageRef = useRef(null);
  const startRef = useRef(null);

  function toPct(clientX, clientY) {
    const bounds = stageRef.current?.getBoundingClientRect();
    if (!bounds || !bounds.width || !bounds.height) return { x: 0, y: 0 };
    return {
      x: Math.min(100, Math.max(0, ((clientX - bounds.left) / bounds.width) * 100)),
      y: Math.min(100, Math.max(0, ((clientY - bounds.top) / bounds.height) * 100)),
    };
  }

  function handlePointerDown(e) {
    e.preventDefault();
    stageRef.current?.setPointerCapture?.(e.pointerId);
    const pt = toPct(e.clientX, e.clientY);
    startRef.current = pt;
    setDragging(true);
    setRect({ x: pt.x, y: pt.y, w: 1, h: 1 });
  }

  function handlePointerMove(e) {
    if (!dragging || !startRef.current) return;
    const pt = toPct(e.clientX, e.clientY);
    setRect({
      x: Math.min(startRef.current.x, pt.x),
      y: Math.min(startRef.current.y, pt.y),
      w: Math.abs(pt.x - startRef.current.x),
      h: Math.abs(pt.y - startRef.current.y),
    });
  }

  function handlePointerUp(e) {
    if (!dragging) return;
    stageRef.current?.releasePointerCapture?.(e.pointerId);
    setDragging(false);
    if (rect.w < 4 || rect.h < 4) {
      setRect({ x: 8, y: 8, w: 84, h: 84 });
    }
  }

  async function handleConfirmCrop() {
    setProcessing(true);
    try {
      const cropped = await cropImageDataUri(imageUrl, rect, 1150);
      onApply?.(cropped);
    } finally {
      setProcessing(false);
    }
  }

  return jsx`<${ModalPortal}
    onClose=${processing ? undefined : onClose}
    closeOnBackdrop=${!processing}
    closeOnEscape=${!processing}>
    <div className="ag-modal-dialog max-w-2xl p-5 sm:p-6 space-y-4 overflow-y-auto animate-pop">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <${Crosshair} className="w-5 h-5 text-indigo-600" />
          <h3 className="font-bold text-slate-900 text-base">Recortar área importante</h3>
        </div>
        <button
          type="button"
          onClick=${onClose}
          className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 cursor-pointer">
          <${X} className="w-5 h-5" />
        </button>
      </div>

      <p className="text-xs text-slate-500">
        Arraste sobre a imagem para selecionar apenas o trecho que deseja manter.
      </p>

      <div className="bg-slate-100 rounded-xl p-3 flex items-center justify-center overflow-hidden">
        <div
          ref=${stageRef}
          onPointerDown=${handlePointerDown}
          onPointerMove=${handlePointerMove}
          onPointerUp=${handlePointerUp}
          style=${{ touchAction: 'none' }}
          className="relative inline-block select-none cursor-crosshair max-h-[60vh]">
          <img
            src=${imageUrl}
            alt="Recorte"
            draggable=${false}
            className="max-h-[58vh] max-w-full block rounded-lg pointer-events-none" />
          <div
            style=${{
              left: `${rect.x}%`,
              top: `${rect.y}%`,
              width: `${rect.w}%`,
              height: `${rect.h}%`,
              boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.52)',
            }}
            className="absolute border-2 border-indigo-400 rounded-md pointer-events-none" />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <button
          type="button"
          onClick=${() => setRect({ x: 0, y: 0, w: 100, h: 100 })}
          className="px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-600 inline-flex items-center gap-1.5 cursor-pointer">
          <${RotateCcw} className="w-3.5 h-3.5" />
          Selecionar tudo
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick=${onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer">
            Manter original
          </button>
          <button
            type="button"
            disabled=${processing}
            onClick=${handleConfirmCrop}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
            <${Check} className="w-4 h-4" />
            ${processing ? 'Recortando...' : 'Aplicar recorte'}
          </button>
        </div>
      </div>
    </div>
  </${ModalPortal}>`;
}

registerOnAG({ ImageCropperModal });
