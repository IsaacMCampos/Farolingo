/**
 * ============================================================================
 * FAROLINGO — Sistema Unificado de Modais em Portal (`ModalPortal`)
 * Arquivo: js/components/modal-portal.js
 * ============================================================================
 *
 * Centraliza a renderização e o ciclo de vida de todos os modais da aplicação:
 *   1. Renderiza diretamente em `document.body` via `ReactDOM.createPortal`,
 *      isolando o modal de qualquer contêiner pai com `transform`, `overflow`
 *      ou altura reduzida (WebView2 Desktop, Android WebView e navegadores).
 *   2. Mantém uma pilha LIFO (`openModalStack`) com `z-index` incremental
 *      automático (`9020`, `9040`, `9060`...) para modais empilhados
 *      (ex.: Busca Global -> Visualizar Cartão -> Editar Cartão -> Recortar Imagem).
 *   3. Trata `Escape` e o botão Voltar físico do Android (`farolingo:hardware-back`)
 *      fechando apenas o modal do topo da pilha.
 *   4. Bloqueia a rolagem dupla do `document.body` enquanto houver modal aberto.
 */

import { React, ReactDOM, jsx, registerOnAG } from '../env.js';

const { useEffect, useRef, useState } = React;

const openModalStack = [];
let nextModalSeq = 1;
let savedBodyOverflow = null;
let globalListenersAttached = false;

function getFocusableElements(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');
  return Array.from(root.querySelectorAll(selector)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}

function handleGlobalKeyDown(e) {
  if (openModalStack.length === 0) return;
  const top = openModalStack[openModalStack.length - 1];

  if (e.key === 'Tab') {
    const container = top?.getContainerEl?.();
    if (container) {
      const focusable = getFocusableElements(container);
      if (focusable.length > 0) {
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !container.contains(active)) {
            e.preventDefault();
            last.focus?.();
          }
        } else if (active === last || !container.contains(active)) {
          e.preventDefault();
          first.focus?.();
        }
      }
    }
    return;
  }

  if (e.key !== 'Escape') return;
  const onClose = top?.getOnClose?.();
  const allowEscape = top?.getCloseOnEscape?.() !== false;
  if (allowEscape && typeof onClose === 'function') {
    e.preventDefault();
    e.stopPropagation();
    onClose();
  }
}

function handleGlobalHardwareBack(e) {
  if (openModalStack.length === 0) return;
  const top = openModalStack[openModalStack.length - 1];
  const onClose = top?.getOnClose?.();
  if (typeof onClose === 'function') {
    e.preventDefault();
    if (typeof e.stopImmediatePropagation === 'function') {
      e.stopImmediatePropagation();
    }
    onClose();
  }
}

function attachGlobalModalListeners() {
  if (globalListenersAttached || typeof window === 'undefined') return;
  window.addEventListener('keydown', handleGlobalKeyDown, true);
  window.addEventListener('farolingo:hardware-back', handleGlobalHardwareBack, true);
  globalListenersAttached = true;
}

function detachGlobalModalListenersIfEmpty() {
  if (!globalListenersAttached || openModalStack.length > 0 || typeof window === 'undefined') {
    return;
  }
  window.removeEventListener('keydown', handleGlobalKeyDown, true);
  window.removeEventListener('farolingo:hardware-back', handleGlobalHardwareBack, true);
  globalListenersAttached = false;
}

export function hasOpenModal() {
  return openModalStack.length > 0;
}

export function ModalPortal({
  children,
  onClose,
  align = 'center',
  closeOnBackdrop = true,
  closeOnEscape = true,
  raw = false,
  backdropClassName = '',
  ariaLabel = '',
  ariaLabelledBy = '',
}) {
  const containerRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const escapeRef = useRef(closeOnEscape);
  onCloseRef.current = onClose;
  escapeRef.current = closeOnEscape;

  const [zIndex] = useState(() => 9020 + openModalStack.length * 20);
  const [autoHeadingId] = useState(() => `ag-modal-title-${nextModalSeq}`);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;

    const previouslyFocused = document.activeElement;

    if (openModalStack.length === 0 && document.body) {
      savedBodyOverflow = document.body.style.overflow || '';
      document.body.style.overflow = 'hidden';
    }

    const entry = {
      id: nextModalSeq++,
      getOnClose: () => onCloseRef.current,
      getCloseOnEscape: () => escapeRef.current,
      getContainerEl: () => containerRef.current,
    };
    openModalStack.push(entry);
    attachGlobalModalListeners();

    // Associa automaticamente o primeiro cabeçalho interno como rótulo acessível e move o foco inicial
    const focusTimer = setTimeout(() => {
      const rootEl = containerRef.current;
      if (!rootEl) return;
      if (!ariaLabel && !ariaLabelledBy) {
        const heading = rootEl.querySelector('h1, h2, h3');
        if (heading) {
          if (!heading.id) heading.id = autoHeadingId;
          rootEl.setAttribute('aria-labelledby', heading.id);
        } else {
          rootEl.setAttribute('aria-label', 'Janela de diálogo');
        }
      }
      if (!rootEl.contains(document.activeElement)) {
        const focusable = getFocusableElements(rootEl);
        const target = focusable[0] || rootEl;
        try {
          target.focus?.({ preventScroll: true });
        } catch {}
      }
    }, 15);
    if (typeof focusTimer?.unref === 'function') focusTimer.unref();

    return () => {
      clearTimeout(focusTimer);
      const idx = openModalStack.findIndex((item) => item.id === entry.id);
      if (idx !== -1) openModalStack.splice(idx, 1);

      if (openModalStack.length === 0 && document.body) {
        document.body.style.overflow = savedBodyOverflow ?? '';
        savedBodyOverflow = null;
      }
      detachGlobalModalListenersIfEmpty();

      if (
        previouslyFocused &&
        typeof previouslyFocused.focus === 'function' &&
        document.contains(previouslyFocused)
      ) {
        try {
          previouslyFocused.focus({ preventScroll: true });
        } catch {}
      }
    };
  }, []);

  const node = raw
    ? children
    : jsx`<div
        ref=${containerRef}
        tabIndex="-1"
        role="dialog"
        aria-modal="true"
        aria-label=${ariaLabel || undefined}
        aria-labelledby=${ariaLabelledBy || undefined}
        style=${{ zIndex }}
        onMouseDown=${(e) => {
          if (closeOnBackdrop && e.target === e.currentTarget && typeof onClose === 'function') {
            onClose();
          }
        }}
        className=${`ag-modal-backdrop outline-none ${
          align === 'top' ? 'ag-modal-backdrop-top' : ''
        } ${backdropClassName}`.trim()}>
        ${children}
      </div>`;

  if (typeof document !== 'undefined' && document.body && typeof ReactDOM?.createPortal === 'function') {
    return ReactDOM.createPortal(node, document.body);
  }
  return node;
}

registerOnAG({ ModalPortal, hasOpenModal });
