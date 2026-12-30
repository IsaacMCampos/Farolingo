import { React, jsx, registerOnAG } from '../env.js';
import { getCanonicalAccountId, setStorageUser } from '../api/storage.js';
import { App } from '../app.js';
import { authService } from '../services/auth.js';
import { autoPullAndMergeFromCloudOnBoot } from '../services/cloud-sync.js';
import { LoginView } from '../views/login-view.js';

const { useEffect, useState } = React;

/**
 * Mostra a tela de login até existir um usuário autenticado e unifica
 * automaticamente contas do mesmo e-mail (Google + E-mail/Senha) em um só perfil.
 */
function AuthGate() {
  const [accountKey, setAccountKey] = useState(undefined); // undefined = verificando, null = deslogado

  useEffect(() => {
    let activeCanonicalKey = null;
    return authService.onChange(async (user) => {
      const nextCanonicalKey = user ? getCanonicalAccountId(user.uid, user.email) : null;

      // Só recarrega se a pessoa saiu ou trocou para um e-mail diferente
      if (activeCanonicalKey && nextCanonicalKey !== activeCanonicalKey) {
        window.location.reload();
        return;
      }
      if (user) {
        activeCanonicalKey = nextCanonicalKey;
        try {
          await setStorageUser(user.uid, user.email || '');
        } catch {}
        // Libera a entrada assim que o cofre local está pronto. A nuvem roda
        // em segundo plano (o App chama de novo após o bootstrap e recarrega
        // pelo evento CLOUD_PULLED_EVENT) — nunca segurar o usuário na tela
        // de login por rede/sincronização lenta.
        setAccountKey(nextCanonicalKey);
        autoPullAndMergeFromCloudOnBoot()?.catch?.(() => {});
      } else {
        setAccountKey(nextCanonicalKey);
      }
    });
  }, []);

  if (accountKey === undefined) {
    return jsx`<div className="min-h-screen flex items-center justify-center bg-slate-50 font-medium text-slate-600">Carregando seu progresso...</div>`;
  }
  return accountKey ? jsx`<${App} key=${accountKey} />` : jsx`<${LoginView} />`;
}

export { AuthGate };
registerOnAG({ AuthGate });
