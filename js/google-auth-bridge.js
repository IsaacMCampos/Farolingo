import { firebaseConfig } from './services/firebase-config.js';
import { signInWithGoogleManualPopup } from './services/google-manual-popup.js';

const params = new URLSearchParams(window.location.search);
const sid = params.get('sid') || '';
const platform = (params.get('platform') || 'android').toLowerCase();
const validPlatforms = new Set(['android', 'linux', 'windows', 'macos', 'desktop']);
// O cliente gera 24 bytes aleatórios (52 caracteres no formato hexadecimal).
// O limite também mantém o SID dentro dos buffers dos clientes nativos.
const validSid = /^sid-[A-Za-z0-9-]{20,76}$/.test(sid) && sid !== 'sid-latest' && sid !== 'sid-default';
const isDesktopPlatform = ['linux', 'windows', 'macos', 'desktop'].includes(platform);
const btn = document.getElementById('googleBtn');
const returnLink = document.getElementById('returnLink');
const statusMsg = document.getElementById('statusMsg');
const errorBox = document.getElementById('errorBox');
const titleEl = document.getElementById('title');
const subtitleEl = document.getElementById('subtitle');

if (!validPlatforms.has(platform) || !validSid) {
  btn.disabled = true;
  errorBox.textContent = 'Sessão OAuth inválida ou expirada. Abra o Farolingo e tente entrar novamente.';
  errorBox.style.display = 'block';
  statusMsg.textContent = '';
} else if (isDesktopPlatform) {
  subtitleEl.textContent =
    'Clique abaixo para escolher sua conta Google no navegador principal e conectar automaticamente ao aplicativo Farolingo.';
}

const sdk = window.FirebaseSDK;
const app = sdk.initializeApp(firebaseConfig);
const auth = sdk.getAuth(app);

// O signInWithPopup do SDK carrega https://apis.google.com/js/api.js (gapi).
// Em navegadores com bloqueadores de script/VPN esse carregamento falha e o
// SDK rejeita com auth/internal-error. Detectamos o bloqueio já no
// carregamento desta página e, nesse caso, usamos o fluxo manual (sem gapi).
let gapiBlocked = false;
let preferManualPopup = false;
const gapiProbe = new Promise((resolve) => {
  let settled = false;
  const done = (loaded) => {
    if (!settled) {
      settled = true;
      resolve(loaded);
    }
  };
  try {
    const probe = document.createElement('script');
    probe.src = 'https://apis.google.com/js/api.js';
    probe.onload = () => done(true);
    probe.onerror = () => {
      gapiBlocked = true;
      done(false);
    };
    document.head.appendChild(probe);
    setTimeout(() => done(false), 8000);
  } catch {
    done(false);
  }
});
void gapiProbe;

const MANUAL_FALLBACK_CODES = new Set([
  'auth/internal-error',
  'auth/web-storage-unsupported',
  'auth/network-request-failed',
  'auth/operation-not-supported-in-this-environment',
  'auth/invalid-auth-event',
]);

async function completeAndReturnToApp(user) {
  if (!validSid || !validPlatforms.has(platform)) return;
  const userJson = user.toJSON();
  const packetStr = JSON.stringify({ sid, userJson });

  let loopbackSaved = false;
  try {
    const res = await fetch(`/__farolingo_oauth_bridge?sid=${encodeURIComponent(sid)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: packetStr,
    });
    const result = await res.json().catch(() => null);
    loopbackSaved = Boolean(res && res.ok && result?.ok === true);
  } catch {}

  if (!loopbackSaved) {
    btn.disabled = false;
    errorBox.textContent = 'Não foi possível salvar a sessão no aplicativo. Tente entrar novamente.';
    errorBox.style.display = 'block';
    statusMsg.textContent = '';
    return;
  }

  if (isDesktopPlatform) {
    titleEl.textContent = 'Conta Google conectada!';
    subtitleEl.textContent = `Entrou como ${user.email || user.displayName || 'sua conta Google'}. O aplicativo Farolingo já recebeu seu login automaticamente!`;
    btn.style.display = 'none';
    returnLink.style.display = 'none';
    statusMsg.textContent = 'Pronto! Você já pode fechar esta aba e voltar para a janela do Farolingo.';
    setTimeout(() => {
      try {
        window.close();
      } catch {}
    }, 900);
    return;
  }

  // O Intent carrega somente o sid opaco; credenciais nunca vão na URL.
  const intentHref = `intent://oauth-done?sid=${encodeURIComponent(sid)}#Intent;scheme=farolingo;package=app.farolingo.mobile;end`;
  titleEl.textContent = 'Conta conectada!';
  subtitleEl.textContent = `Entrou como ${user.email || user.displayName || 'sua conta Google'}. Retornando ao aplicativo...`;
  btn.style.display = 'none';
  returnLink.href = intentHref;
  returnLink.style.display = 'inline-flex';
  statusMsg.textContent = 'Se não voltar sozinho em 1 segundo, toque no botão acima.';
  window.location.replace(intentHref);
}

btn.addEventListener('click', async () => {
  if (!validSid || !validPlatforms.has(platform)) return;
  errorBox.style.display = 'none';
  btn.disabled = true;
  const useManualFirst = preferManualPopup || gapiBlocked;
  statusMsg.textContent = useManualFirst
    ? 'Abrindo seletor de contas do Google (método alternativo)...'
    : 'Abrindo seletor de contas do Google...';
  try {
    let user = null;
    if (useManualFirst) {
      ({ user } = await signInWithGoogleManualPopup({ sdk, auth, firebaseConfig }));
    } else {
      try {
        const provider = new sdk.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        const cred = await sdk.signInWithPopup(auth, provider);
        user = cred?.user || null;
      } catch (sdkErr) {
        if (!MANUAL_FALLBACK_CODES.has(sdkErr?.code)) throw sdkErr;
        // O SDK falhou antes de abrir o Google (ex.: gapi bloqueado pelo
        // navegador). Tenta o método alternativo já neste clique e lembra
        // a preferência para os próximos.
        preferManualPopup = true;
        statusMsg.textContent = 'Abrindo seletor de contas do Google (método alternativo)...';
        try {
          ({ user } = await signInWithGoogleManualPopup({ sdk, auth, firebaseConfig }));
        } catch (manualErr) {
          const detail =
            manualErr?.friendlyMessage || manualErr?.message || manualErr?.code || 'erro desconhecido';
          manualErr.friendlyMessage = `O login do Google falhou nos dois métodos (SDK: ${sdkErr.code}; alternativo: ${detail}). Feche bloqueadores/VPN para este endereço ou entre com e-mail e senha.`;
          throw manualErr;
        }
      }
    }
    if (user) {
      await completeAndReturnToApp(user);
    } else {
      btn.disabled = false;
      statusMsg.textContent = '';
    }
  } catch (err) {
    btn.disabled = false;
    statusMsg.textContent = '';
    const code = err?.code || 'erro';
    const friendly = {
      'auth/popup-closed-by-user':
        'A seleção de conta foi fechada. Toque novamente para escolher sua conta Google.',
      'auth/popup-blocked':
        'O navegador bloqueou a janela do Google. Permita pop-ups para este endereço e tente novamente.',
      'auth/network-request-failed':
        'Sem conexão com o Google no momento. Verifique sua internet e tente novamente.',
      'auth/unauthorized-domain':
        'Este endereço não está autorizado no Firebase. Abra o aplicativo instalado ou entre com E-mail e senha.',
      'auth/internal-error':
        'O navegador não conseguiu carregar o seletor do Google. Desative bloqueadores de script/VPN para este endereço, tente outro navegador ou entre com E-mail e senha.',
      'auth/login-timeout':
        'O login com Google demorou demais para responder. Tente novamente.',
    };
    errorBox.textContent =
      err?.friendlyMessage || friendly[code] || `Não foi possível concluir o login agora (${code}).`;
    errorBox.style.display = 'block';
  }
});
