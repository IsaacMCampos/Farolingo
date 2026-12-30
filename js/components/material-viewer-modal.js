/**
 * ============================================================================
 * FAROLINGO — Visualizador Universal de Materiais (Desktop + Celular)
 * Arquivo: js/components/material-viewer-modal.js
 * ============================================================================
 *
 * Renderiza com fidelidade total tanto no computador (.exe / Web / file://)
 * quanto no celular (.apk / navegador móvel):
 *   - HTML (.html / .htm): iframe completo com CSS/JS/SVG, zoom e ajuste automático à tela do celular
 *   - PDF (.pdf): leitor vetorial offline de alta definição (PDF.js embutido, sem depender de plugin externo)
 *   - Anotações (.md / .txt): tipografia limpa com suporte a fórmulas LaTeX ($...$, $$...$$)
 *   - Imagens (.png, .jpg, .webp, .svg): visualização nítida com controle de zoom
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import {
  buildResponsiveHtmlDocument,
  formatBytesHuman,
  getMaterialKindMeta,
} from '../core/materials-tree.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { formatFolderBreadcrumb } from '../utils/deck-tree.js';
import { saveFileCrossPlatform } from '../utils/download.js';
import { ModalPortal } from './modal-portal.js';
import { RichMathText } from './rich-math-text.js';

const { useCallback, useEffect, useMemo, useRef, useState } = React;
const {
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  Maximize2,
  Minimize2,
  Pencil,
  Pin,
  Smartphone,
  X,
  ZoomIn,
  ZoomOut,
} = Icons;

let pdfJsLoadPromise = null;

/**
 * Carrega sob demanda o motor local `PDF.js` (`js/vendor/pdfjs/`).
 * Carrega `pdf.worker.min.js` primeiro na janela principal (`window.pdfjsWorker`)
 * para funcionar 100% offline inclusive em `file://` e no WebView do Android (.apk).
 */
function ensurePdfJsLoaded() {
  if (typeof window !== 'undefined' && window.pdfjsLib) {
    return Promise.resolve(window.pdfjsLib);
  }
  if (pdfJsLoadPromise) return pdfJsLoadPromise;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`Falha ao carregar ${src}`));
      document.head.appendChild(s);
    });
  }

  pdfJsLoadPromise = (async () => {
    await loadScript('js/vendor/pdfjs/pdf.worker.min.js');
    await loadScript('js/vendor/pdfjs/pdf.min.js');
    if (!window.pdfjsLib) {
      throw new Error('Motor de leitura PDF indisponível.');
    }
    return window.pdfjsLib;
  })().catch((err) => {
    pdfJsLoadPromise = null;
    throw err;
  });

  return pdfJsLoadPromise;
}

function base64ToUint8Array(base64 = '') {
  const clean = String(base64 || '').replace(/^data:[^;]+;base64,/, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Renderiza uma página individual do PDF sob demanda (virtualizada via IntersectionObserver) com nitidez HiDPI e liberação automática de VRAM fora da tela. */
function PdfSinglePageCanvas({ pdfDoc, pageNumber, targetWidthPx, onVisible }) {
  const hostRef = useRef(null);
  const canvasRef = useRef(null);
  const [nearViewport, setNearViewport] = useState(pageNumber <= 2);
  const [pageRatio, setPageRatio] = useState(1.414); // Proporção padrão A4 até medir

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return undefined;
    }
    const renderObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setNearViewport(Boolean(entry.isIntersecting));
        }
      },
      { rootMargin: '1100px 0px', threshold: 0 },
    );
    const activePageObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.35) {
            onVisible?.(pageNumber);
          }
        }
      },
      { rootMargin: '0px', threshold: [0.35, 0.65] },
    );
    renderObserver.observe(el);
    activePageObserver.observe(el);
    return () => {
      renderObserver.disconnect();
      activePageObserver.disconnect();
    };
  }, [pageNumber, onVisible]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!nearViewport) {
      // Libera o bitmap HiDPI (~20 MB/página) das páginas distantes mantendo a altura exata do placeholder
      if (canvas && (canvas.width > 0 || canvas.height > 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return undefined;
    }
    if (!pdfDoc || !canvas || targetWidthPx < 120) return undefined;
    let cancelled = false;
    let renderTask = null;

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        setPageRatio(baseViewport.height / Math.max(1, baseViewport.width));

        const cssScale = targetWidthPx / Math.max(1, baseViewport.width);
        const dpr = Math.min(window.devicePixelRatio || 1, 2.25);
        const renderViewport = page.getViewport({ scale: cssScale * dpr });

        const targetCanvas = canvasRef.current;
        if (!targetCanvas || cancelled) return;
        targetCanvas.width = Math.floor(renderViewport.width);
        targetCanvas.height = Math.floor(renderViewport.height);
        targetCanvas.style.width = `${Math.floor(targetWidthPx)}px`;
        targetCanvas.style.height = `${Math.floor((targetWidthPx * baseViewport.height) / baseViewport.width)}px`;

        const ctx = targetCanvas.getContext('2d', { alpha: false });
        renderTask = page.render({ canvasContext: ctx, viewport: renderViewport });
        await renderTask.promise;
        page.cleanup?.();
      } catch {}
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel?.();
      } catch {}
    };
  }, [nearViewport, pdfDoc, pageNumber, targetWidthPx]);

  const estimatedHeight = Math.round(targetWidthPx * pageRatio);

  return jsx`<div
    ref=${hostRef}
    id=${`farolingo-pdf-page-${pageNumber}`}
    style=${{ minHeight: `${estimatedHeight}px` }}
    className="mx-auto bg-white rounded-lg shadow-md overflow-hidden flex items-center justify-center relative">
    <canvas ref=${canvasRef} className="block max-w-full" />
    <span className="absolute bottom-2 right-2.5 px-2 py-0.5 rounded bg-slate-900/60 text-white text-[10px] font-semibold">
      ${pageNumber}
    </span>
  </div>`;
}

const PDF_LAST_PAGE_PREFIX = 'farolingo_pdf_page_v1:';

function readSavedPdfPage(materialKey) {
  if (!materialKey) return 1;
  try {
    const raw = Number(localStorage.getItem(`${PDF_LAST_PAGE_PREFIX}${materialKey}`) || 1);
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
  } catch {
    return 1;
  }
}

function writeSavedPdfPage(materialKey, pageNo) {
  if (!materialKey || !Number.isFinite(pageNo) || pageNo < 1) return;
  try {
    localStorage.setItem(`${PDF_LAST_PAGE_PREFIX}${materialKey}`, String(Math.floor(pageNo)));
  } catch {}
}

/** Visualizador completo de documentos PDF com ajuste automático à largura da tela (celular e PC). */
function UniversalPdfViewer({ dataBase64, zoomPct, materialKey = '' }) {
  const scrollRef = useRef(null);
  const [pdfDoc, setPdfDoc] = useState(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(() => readSavedPdfPage(materialKey));
  const [pageInputText, setPageInputText] = useState(() => String(readSavedPdfPage(materialKey)));
  const [containerWidth, setContainerWidth] = useState(760);
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setPageInputText(String(currentPage));
    if (materialKey && numPages > 0) {
      writeSavedPdfPage(materialKey, currentPage);
    }
  }, [currentPage, materialKey, numPages]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 140) setContainerWidth(w);
    };
    updateWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateWidth);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loadedDoc = null;
    setLoading(true);
    setErrorMsg('');

    (async () => {
      try {
        const pdfjsLib = await ensurePdfJsLoaded();
        const bytes = base64ToUint8Array(dataBase64);
        const task = pdfjsLib.getDocument({ data: bytes });
        loadedDoc = await task.promise;
        if (cancelled) {
          loadedDoc.destroy?.();
          return;
        }
        const total = loadedDoc.numPages || 1;
        const saved = Math.max(1, Math.min(total, readSavedPdfPage(materialKey)));
        setPdfDoc(loadedDoc);
        setNumPages(total);
        setCurrentPage(saved);
        if (saved > 1) {
          setTimeout(() => {
            const target = scrollRef.current?.querySelector(`#farolingo-pdf-page-${saved}`);
            target?.scrollIntoView({ behavior: 'auto', block: 'start' });
          }, 90);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err?.message || 'Não foi possível renderizar este arquivo PDF.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      try {
        loadedDoc?.destroy?.();
      } catch {}
    };
  }, [dataBase64, materialKey]);

  const jumpToPage = useCallback(
    (pageNumber) => {
      const parsed = Math.floor(Number(pageNumber) || 1);
      const clamped = Math.max(1, Math.min(numPages || 1, parsed));
      setCurrentPage(clamped);
      setPageInputText(String(clamped));
      if (materialKey) writeSavedPdfPage(materialKey, clamped);
      const target = scrollRef.current?.querySelector(`#farolingo-pdf-page-${clamped}`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [numPages, materialKey],
  );

  // Navegação rápida de páginas com setas ← / →
  useEffect(() => {
    if (numPages <= 1) return undefined;
    function onPdfKeyDown(e) {
      const tag = document.activeElement?.tagName?.toLowerCase() || '';
      if (tag === 'input' || tag === 'textarea' || document.activeElement?.isContentEditable) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        jumpToPage(currentPage - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        jumpToPage(currentPage + 1);
      }
    }
    window.addEventListener('keydown', onPdfKeyDown);
    return () => window.removeEventListener('keydown', onPdfKeyDown);
  }, [numPages, currentPage, jumpToPage]);

  const baseAvailWidth = Math.max(220, Math.min(960, containerWidth - 28));
  const targetWidthPx = Math.round(baseAvailWidth * (zoomPct / 100));

  if (loading) {
    return jsx`<div className="flex-1 flex items-center justify-center p-10 text-sm font-semibold text-slate-500">
      Preparando leitura nítida do PDF...
    </div>`;
  }

  if (errorMsg) {
    return jsx`<div className="flex-1 flex items-center justify-center p-8 text-center">
      <div className="max-w-md space-y-2 rounded-2xl bg-rose-50 border border-rose-200 p-5">
        <div className="text-sm font-bold text-rose-900">Erro ao abrir o PDF</div>
        <p className="text-xs text-rose-700">${errorMsg}</p>
      </div>
    </div>`;
  }

  return jsx`<div className="flex-1 flex flex-col min-h-0 bg-slate-200/70">
    ${
      numPages > 1 &&
      jsx`<div className="px-4 py-1.5 bg-white/90 border-b border-slate-200 flex items-center justify-center gap-2.5 text-xs font-semibold text-slate-700 shrink-0">
        <button
          type="button"
          disabled=${currentPage <= 1}
          title="Página anterior (←)"
          onClick=${() => jumpToPage(currentPage - 1)}
          className="p-1 rounded hover:bg-slate-100 disabled:opacity-40 cursor-pointer">
          <${ArrowLeft} className="w-3.5 h-3.5" />
        </button>
        <div className="inline-flex items-center gap-1.5">
          <span>Página</span>
          <input
            type="number"
            min=${1}
            max=${numPages}
            value=${pageInputText}
            onChange=${(e) => setPageInputText(e.target.value)}
            onBlur=${() => jumpToPage(Number(pageInputText) || currentPage)}
            onKeyDown=${(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                jumpToPage(Number(pageInputText) || currentPage);
                e.currentTarget.blur();
              }
            }}
            aria-label="Ir para página"
            className="w-14 px-1.5 py-0.5 rounded-md border border-slate-300 bg-white text-center text-xs font-bold text-slate-900 focus:border-indigo-500 focus:outline-none" />
          <span>de ${numPages}</span>
        </div>
        <button
          type="button"
          disabled=${currentPage >= numPages}
          title="Próxima página (→)"
          onClick=${() => jumpToPage(currentPage + 1)}
          className="p-1 rounded hover:bg-slate-100 disabled:opacity-40 cursor-pointer">
          <${ArrowRight} className="w-3.5 h-3.5" />
        </button>
      </div>`
    }
    <div ref=${scrollRef} className="flex-1 overflow-auto p-3 sm:p-5 space-y-4">
      ${Array.from({ length: numPages }, (_, idx) => idx + 1).map(
        (pageNo) => jsx`<${PdfSinglePageCanvas}
          key=${pageNo}
          pdfDoc=${pdfDoc}
          pageNumber=${pageNo}
          targetWidthPx=${targetWidthPx}
          onVisible=${setCurrentPage} />`,
      )}
    </div>
  </div>`;
}

export function MaterialViewerModal({ materialId, onClose, onUpdated }) {
  const [material, setMaterial] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fitMobile, setFitMobile] = useState(true);
  const [zoomPct, setZoomPct] = useState(100);
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [contentDraft, setContentDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const pushedFullscreenHistoryRef = useRef(false);

  const restoreNativeChrome = useCallback(() => {
    try {
      window.FarolingoAndroidBridge?.setImmersiveFullscreen?.(false);
    } catch {}
    try {
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        document.exitFullscreen?.().catch?.(() => {});
      }
    } catch {}
  }, []);

  const enterFullscreen = useCallback(() => {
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
      if (typeof window !== 'undefined' && !pushedFullscreenHistoryRef.current) {
        window.history.pushState({ farolingoMaterialFullscreen: true }, '');
        pushedFullscreenHistoryRef.current = true;
      }
    } catch {}
  }, []);

  const exitFullscreen = useCallback(() => {
    setIsFullscreen(false);
    restoreNativeChrome();
    if (pushedFullscreenHistoryRef.current) {
      pushedFullscreenHistoryRef.current = false;
      try {
        if (window.history.state?.farolingoMaterialFullscreen) {
          window.history.back();
        }
      } catch {}
    }
  }, [restoreNativeChrome]);

  const handleCloseModal = useCallback(() => {
    restoreNativeChrome();
    if (pushedFullscreenHistoryRef.current) {
      pushedFullscreenHistoryRef.current = false;
      try {
        if (window.history.state?.farolingoMaterialFullscreen) {
          window.history.back();
        }
      } catch {}
    }
    onClose?.();
  }, [onClose, restoreNativeChrome]);

  const loadFullMaterial = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/materials/${materialId}`);
      if (res.ok) {
        const json = await res.json();
        setMaterial(json.material);
        setTitleDraft(json.material?.title || '');
        setContentDraft(json.material?.content || '');
      }
    } finally {
      setLoading(false);
    }
  }, [materialId]);

  useEffect(() => {
    loadFullMaterial();
  }, [loadFullMaterial]);

  useEffect(() => {
    return () => {
      restoreNativeChrome();
    };
  }, [restoreNativeChrome]);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape' && !editing) {
        if (isFullscreen) {
          e.preventDefault();
          exitFullscreen();
        } else {
          handleCloseModal();
        }
      }
    }
    function onPopState() {
      if (pushedFullscreenHistoryRef.current) {
        pushedFullscreenHistoryRef.current = false;
        setIsFullscreen(false);
        restoreNativeChrome();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onPopState);
    };
  }, [editing, isFullscreen, exitFullscreen, handleCloseModal, restoreNativeChrome]);

  const preparedHtmlDoc = useMemo(() => {
    if (!material || material.kind !== 'html') return '';
    return buildResponsiveHtmlDocument(material.content || '', { fitMobile, zoomPct });
  }, [material, fitMobile, zoomPct]);

  async function handleTogglePin() {
    if (!material) return;
    const res = await fetch(`/api/materials/${material.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: !material.pinned }),
    });
    if (res.ok) {
      const json = await res.json();
      setMaterial(json.material);
      scheduleBackgroundCloudPush();
      onUpdated?.();
    }
  }

  async function handleSaveEdits(e) {
    e?.preventDefault?.();
    if (!material) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/materials/${material.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: titleDraft.trim() || material.title,
          ...(material.kind === 'html' || material.kind === 'markdown'
            ? { content: contentDraft }
            : {}),
        }),
      });
      if (res.ok) {
        const json = await res.json();
        setMaterial(json.material);
        setEditing(false);
        scheduleBackgroundCloudPush();
        onUpdated?.();
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDownload() {
    if (!material) return;
    const ext =
      material.kind === 'pdf'
        ? '.pdf'
        : material.kind === 'html'
          ? '.html'
          : material.kind === 'image'
            ? '.png'
            : '.md';
    const safeBase = String(material.title || 'material')
      .replace(/[<>:"/\\|?*]+/g, '-')
      .trim();
    const outFileName = material.fileName || `${safeBase}${ext}`;
    const mime =
      material.mimeType ||
      (material.kind === 'pdf'
        ? 'application/pdf'
        : material.kind === 'html'
          ? 'text/html;charset=utf-8'
          : 'text/markdown;charset=utf-8');

    const payload = material.dataBase64
      ? base64ToUint8Array(material.dataBase64)
      : material.content || '';
    await saveFileCrossPlatform(outFileName, payload, mime);
  }

  const kindMeta = getMaterialKindMeta(material?.kind || 'html');
  const canEditText = material && (material.kind === 'html' || material.kind === 'markdown');
  const isDirty = Boolean(
    editing &&
      material &&
      (titleDraft !== (material.title || '') ||
        (canEditText && contentDraft !== (material.content || ''))),
  );

  const viewerNode = jsx`<div
    onMouseDown=${(e) => {
      if (e.target === e.currentTarget && !isFullscreen && !saving && !isDirty) {
        handleCloseModal();
      }
    }}
    className=${`mat-viewer-overlay bg-slate-900/75 backdrop-blur-sm flex items-center justify-center ${
      isFullscreen ? 'p-0' : 'p-0 sm:p-5'
    }`}>
    ${
      isFullscreen &&
      jsx`<button
        type="button"
        onClick=${exitFullscreen}
        title="Voltar da tela cheia"
        className="mat-fullscreen-back-btn px-3 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
        <${ArrowLeft} className="w-4 h-4" />
        <span>Voltar</span>
      </button>`
    }

    <div className=${`ag-modal bg-white border border-slate-200 shadow-2xl flex flex-col overflow-hidden w-full ${
      isFullscreen
        ? 'mat-viewer-fullscreen-shell'
        : 'max-w-6xl mat-viewer-modal-height'
    }`}>
      ${
        !isFullscreen &&
        jsx`<header className="px-3 sm:px-5 py-2.5 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick=${handleCloseModal}
              title="Voltar para Meus Materiais"
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer shrink-0">
              <${ArrowLeft} className="w-4 h-4" />
            </button>

            <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-[10px] font-bold shrink-0">
              ${kindMeta.badge}
            </span>

            <div className="min-w-0 flex-1">
              <h2 className="font-bold text-xs sm:text-sm text-slate-900 truncate">
                ${material?.title || 'Carregando...'}
              </h2>
              ${
                material &&
                jsx`<div className="text-[11px] text-slate-500 truncate">
                  ${material.folder ? `${formatFolderBreadcrumb(material.folder)} · ` : ''}${formatBytesHuman(material.sizeBytes)}
                </div>`
              }
            </div>
          </div>

          ${
            material &&
            jsx`<div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                <button
                  type="button"
                  onClick=${() => setZoomPct((z) => Math.max(60, z - 15))}
                  title="Reduzir zoom"
                  className="p-1 rounded hover:bg-white text-slate-600 cursor-pointer">
                  <${ZoomOut} className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick=${() => setZoomPct(100)}
                  title="Restaurar zoom 100%"
                  className="px-2 text-[11px] font-semibold text-slate-700 cursor-pointer">
                  ${zoomPct}%
                </button>
                <button
                  type="button"
                  onClick=${() => setZoomPct((z) => Math.min(200, z + 15))}
                  title="Aumentar zoom"
                  className="p-1 rounded hover:bg-white text-slate-600 cursor-pointer">
                  <${ZoomIn} className="w-3.5 h-3.5" />
                </button>
              </div>

              ${
                material.kind === 'html' &&
                jsx`<button
                  type="button"
                  onClick=${() => setFitMobile((v) => !v)}
                  title="Adapta automaticamente imagens, tabelas e largura para leitura confortável no celular"
                  className=${`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    fitMobile
                      ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}>
                  <${Smartphone} className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">${fitMobile ? 'Ajustado à tela' : 'Largura original'}</span>
                </button>`
              }

              <button
                type="button"
                onClick=${handleTogglePin}
                title=${material.pinned ? 'Desafixar do topo' : 'Fixar no topo'}
                className=${`p-1.5 rounded-lg border cursor-pointer ${
                  material.pinned
                    ? 'border-amber-300 bg-amber-50 text-amber-700'
                    : 'border-slate-200 text-slate-500 hover:bg-slate-100'
                }`}>
                <${Pin} className="w-3.5 h-3.5" />
              </button>

              ${
                canEditText &&
                jsx`<button
                  type="button"
                  onClick=${() => setEditing((v) => !v)}
                  title="Editar conteúdo ou título"
                  className=${`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    editing
                      ? 'border-indigo-600 bg-indigo-600 text-white'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}>
                  <${Pencil} className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Editar</span>
                </button>`
              }

              <button
                type="button"
                onClick=${handleDownload}
                title="Baixar arquivo"
                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer">
                <${Download} className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick=${enterFullscreen}
                title="Abrir em tela cheia"
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer">
                <${Maximize2} className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Tela cheia</span>
              </button>

              <button
                type="button"
                onClick=${handleCloseModal}
                aria-label="Fechar"
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">
                <${X} className="w-4 h-4" />
              </button>
            </div>`
          }
        </header>`
      }

      ${
        loading
          ? jsx`<div className="flex-1 flex items-center justify-center p-10 text-sm font-medium text-slate-500">
              Abrindo material...
            </div>`
          : !material
            ? jsx`<div className="flex-1 flex items-center justify-center p-10 text-sm text-slate-500">
                Material não encontrado.
              </div>`
            : editing
              ? jsx`<form onSubmit=${handleSaveEdits} className="flex-1 flex flex-col p-4 sm:p-6 gap-3 overflow-y-auto">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Título</label>
                    <input
                      type="text"
                      value=${titleDraft}
                      onChange=${(e) => setTitleDraft(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none" />
                  </div>
                  <div className="flex-1 flex flex-col min-h-0">
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      ${material.kind === 'html' ? 'Código HTML da anotação' : 'Texto / Markdown / Fórmulas LaTeX'}
                    </label>
                    <textarea
                      value=${contentDraft}
                      onChange=${(e) => setContentDraft(e.target.value)}
                      className="flex-1 w-full p-3.5 rounded-xl border border-slate-200 font-mono text-xs leading-relaxed text-slate-800 focus:border-indigo-500 focus:outline-none mat-editor-textarea" />
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick=${() => setEditing(false)}
                      className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled=${saving}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
                      <${Check} className="w-3.5 h-3.5" />
                      ${saving ? 'Salvando...' : 'Salvar alterações'}
                    </button>
                  </div>
                </form>`
              : material.kind === 'html'
                ? jsx`<iframe
                    title=${material.title}
                    allow="fullscreen"
                    allowFullScreen=${true}
                    sandbox="allow-scripts"
                    referrerpolicy="no-referrer"
                    srcDoc=${preparedHtmlDoc}
                    className="block flex-1 w-full h-full min-h-0 border-0 m-0 p-0 bg-white" />`
                : material.kind === 'pdf'
                  ? jsx`<${UniversalPdfViewer}
                      dataBase64=${material.dataBase64}
                      zoomPct=${zoomPct}
                      materialKey=${material.uid || String(material.id)} />`
                  : material.kind === 'image'
                    ? jsx`<div className="flex-1 overflow-auto bg-slate-100 p-4 sm:p-8 flex items-center justify-center">
                        <img
                          src=${
                            material.dataBase64?.startsWith('data:')
                              ? material.dataBase64
                              : `data:${material.mimeType || 'image/png'};base64,${material.dataBase64 || ''}`
                          }
                          alt=${material.title}
                          decoding="async"
                          style=${{ width: `${zoomPct}%`, maxWidth: zoomPct === 100 ? '100%' : 'none' }}
                          className="rounded-xl shadow-md object-contain" />
                      </div>`
                    : jsx`<div className="flex-1 overflow-y-auto bg-slate-50 p-4 sm:p-8">
                        <article
                          style=${{ fontSize: `${(zoomPct / 100).toFixed(2)}rem` }}
                          className="max-w-3xl mx-auto bg-white rounded-2xl border border-slate-200 p-6 sm:p-9 shadow-2xs leading-relaxed text-slate-800 whitespace-pre-wrap">
                          <${RichMathText} text=${material.content || ''} />
                        </article>
                      </div>`
      }
    </div>
  </div>`;

  return jsx`<${ModalPortal}
    raw=${true}
    closeOnBackdrop=${!saving && !isDirty}
    closeOnEscape=${false}
    onClose=${isFullscreen ? exitFullscreen : handleCloseModal}>
    ${viewerNode}
  </${ModalPortal}>`;
}

registerOnAG({ MaterialViewerModal });
