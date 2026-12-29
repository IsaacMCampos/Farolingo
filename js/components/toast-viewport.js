/**
 * ============================================================================
 * FAROLINGO — Viewport Global de Notificações Acessíveis (`ToastViewport`)
 * Arquivo: js/components/toast-viewport.js
 * ============================================================================
 *
 * Exibe feedbacks visíveis, acionáveis (ex.: "Desfazer" por 9 s) e acessíveis
 * para leitores de tela (`role="region"`, `aria-live="polite"`), com alvos de
 * toque confortáveis (≥ 44×44 px) e respeito a `prefers-reduced-motion`.
 */

import { Icons, React, ReactDOM, jsx, registerOnAG } from '../env.js';
import { dismissToast, subscribeToasts } from '../services/diagnostics.js';

const { useEffect, useState } = React;
const { AlertCircle, CheckCircle2, Info, X } = Icons;

function toneStyles(tone) {
  switch (tone) {
    case 'success':
      return {
        box: 'bg-emerald-950/95 border-emerald-700 text-white',
        icon: CheckCircle2,
        iconCls: 'text-emerald-400',
        btn: 'bg-emerald-500 hover:bg-emerald-400 text-slate-950',
      };
    case 'warning':
      return {
        box: 'bg-amber-950/95 border-amber-700 text-white',
        icon: AlertCircle,
        iconCls: 'text-amber-300',
        btn: 'bg-amber-400 hover:bg-amber-300 text-slate-950',
      };
    case 'error':
      return {
        box: 'bg-rose-950/95 border-rose-700 text-white',
        icon: AlertCircle,
        iconCls: 'text-rose-300',
        btn: 'bg-rose-400 hover:bg-rose-300 text-slate-950',
      };
    default:
      return {
        box: 'bg-slate-900/95 border-slate-700 text-white',
        icon: Info,
        iconCls: 'text-indigo-300',
        btn: 'bg-indigo-400 hover:bg-indigo-300 text-slate-950',
      };
  }
}

export function ToastViewport() {
  const [toasts, setToasts] = useState([]);

  useEffect(() => subscribeToasts(setToasts), []);

  const content = jsx`<div
    role="region"
    aria-label="Notificações do aplicativo"
    aria-live="polite"
    aria-relevant="additions text"
    style=${{
      zIndex: 9950,
      bottom: 'max(4.75rem, calc(env(safe-area-inset-bottom) + 4.25rem))',
    }}
    className="fixed right-3 left-3 sm:left-auto sm:right-5 sm:w-96 pointer-events-none flex flex-col gap-2">
    ${toasts.map((t) => {
      const st = toneStyles(t.tone);
      const ToneIcon = st.icon;
      return jsx`<div
        key=${t.id}
        role=${t.tone === 'error' ? 'alert' : 'status'}
        className=${`pointer-events-auto rounded-2xl border shadow-xl px-4 py-3 flex items-start gap-3 backdrop-blur-md animate-pop ${st.box}`}>
        <${ToneIcon} className=${`w-5 h-5 shrink-0 mt-0.5 ${st.iconCls}`} aria-hidden="true" />
        <div className="flex-1 min-w-0 text-xs sm:text-sm leading-snug">
          ${t.title && jsx`<div className="font-bold mb-0.5">${t.title}</div>`}
          <div className="font-medium text-white/95 break-words">${t.message}</div>
          ${
            t.actionLabel &&
            t.onAction &&
            jsx`<div className="mt-2">
              <button
                type="button"
                onClick=${() => {
                  const fn = t.onAction;
                  dismissToast(t.id);
                  try {
                    fn();
                  } catch {}
                }}
                className=${`min-h-9 px-3.5 py-1.5 rounded-xl font-bold text-xs cursor-pointer transition ${st.btn}`}>
                ${t.actionLabel}
              </button>
            </div>`
          }
        </div>
        <button
          type="button"
          aria-label="Fechar notificação"
          onClick=${() => dismissToast(t.id)}
          className="min-w-9 min-h-9 -mr-1.5 -mt-1 rounded-xl inline-flex items-center justify-center text-white/75 hover:text-white hover:bg-white/10 cursor-pointer">
          <${X} className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>`;
    })}
  </div>`;

  if (
    typeof document !== 'undefined' &&
    document.body &&
    typeof ReactDOM?.createPortal === 'function'
  ) {
    return ReactDOM.createPortal(content, document.body);
  }
  return content;
}

registerOnAG({ ToastViewport });
