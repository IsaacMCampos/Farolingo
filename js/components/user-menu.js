import { jsx, registerOnAG } from '../env.js';
import { authService } from '../services/auth.js';

/** Botão de sair, exibido no topo do app. */
function UserMenu() {
  const email = authService.currentUser()?.email || '';
  return jsx`<button
    type="button"
    onClick=${() => authService.signOut()}
    title=${`Conectado como ${email}. Clique para sair.`}
    className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer">
    Sair
  </button>`;
}

export { UserMenu };
registerOnAG({ UserMenu });