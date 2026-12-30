import { Icons, React, jsx, registerOnAG } from '../env.js';
import { getStorageHealthStatus } from '../api/storage.js';
import { authService } from '../services/auth.js';
import {
  FIREBASE_FIRESTORE_CONSOLE_URL,
  FIRESTORE_RULES_TEXT,
  getCloudVaultPassphrase,
  restartRealtimeRelayForCurrentUser,
  setCloudVaultPassphrase,
  subscribeCloudSyncStatus,
  syncCloudNowManual,
} from '../services/cloud-sync.js';
import { buildDiagnosticsReport, pushToast } from '../services/diagnostics.js';
import {
  getOrCreateRelayPairingSecret,
  rotateRelayPairingSecret,
  setRelayPairingSecret,
} from '../services/realtime-relay.js';
import { copyTextCrossPlatform, saveFileCrossPlatform } from '../utils/download.js';
import { ModalPortal } from './modal-portal.js';

const { useEffect, useState } = React;
const {
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  X,
} = Icons;

/** Mantida por compatibilidade. */
function captureOAuthHashIfPresent() {
  return null;
}

function SyncAndMobileModal({ onClose, onSynced }) {
  const [tab, setTab] = useState('file_sync'); // 'file_sync' | 'accounts' | 'mobile_pwa'
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState(''); // '' | 'delete_auth' | 'wipe_all'
  const [cloudStatus, setCloudStatus] = useState({
    connected: false,
    syncing: false,
    lastSyncedAt: null,
    needsFirestoreSetup: false,
  });
  const [showSetupSteps, setShowSetupSteps] = useState(false);
  const [copiedRules, setCopiedRules] = useState(false);
  const [vaultPassInput, setVaultPassInput] = useState(() => getCloudVaultPassphrase());
  const [storageEstimate, setStorageEstimate] = useState(null);
  const [safetySnapshots, setSafetySnapshots] = useState([]);
  const [relaySecretInput, setRelaySecretInput] = useState('');

  const activeUser = authService.currentUser();
  const isLoggedAccount = Boolean(activeUser && !activeUser.isLocalOnly && activeUser.uid);

  useEffect(() => subscribeCloudSyncStatus(setCloudStatus), []);

  useEffect(() => {
    if (activeUser?.uid && !activeUser.isLocalOnly) {
      setRelaySecretInput(getOrCreateRelayPairingSecret(activeUser.uid));
    }
  }, [activeUser?.uid]);

  useEffect(() => {
    if (tab !== 'mobile_pwa') return;
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then((est) => setStorageEstimate(est))
        .catch(() => {});
    }
    fetch('/api/safety-snapshots')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (Array.isArray(d?.snapshots)) setSafetySnapshots(d.snapshots);
      })
      .catch(() => {});
  }, [tab]);

  async function handleManualCloudSync() {
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await syncCloudNowManual();
      await onSynced?.();
      setShowSetupSteps(false);
      setStatusMsg('Backup na nuvem atualizado. O relay instantâneo exige a mesma chave de pareamento nos aparelhos.');
    } catch (err) {
      if (err?.needsSetup) {
        setShowSetupSteps(true);
      }
      setErrorMsg(err?.message || 'Não foi possível conectar ao Firestore agora.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyFirestoreRules() {
    const ok = await copyTextCrossPlatform(FIRESTORE_RULES_TEXT);
    if (ok) {
      setCopiedRules(true);
      setTimeout(() => setCopiedRules(false), 2400);
    } else {
      handleDownloadFirestoreRules();
    }
  }

  async function handleDownloadFirestoreRules() {
    await saveFileCrossPlatform('firestore.rules', FIRESTORE_RULES_TEXT, 'text/plain;charset=utf-8');
  }

  async function handleExportJsonFile() {
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/backup/export');
      const snapshot = await res.json();
      const jsonStr = JSON.stringify(snapshot, null, 2);
      const day = new Date().toISOString().slice(0, 10);
      const fileName = `meu-progresso-farolingo-${day}.farolingo.json`;

      const out = await saveFileCrossPlatform(fileName, jsonStr, 'application/json;charset=utf-8');
      setStatusMsg(
        out?.path
          ? `Backup salvo em ${out.path}!`
          : 'Backup salvo com sucesso. Você pode guardá-lo ou importar em outro aparelho.',
      );
    } catch (err) {
      setErrorMsg(`Não foi possível exportar: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleImportJsonFile(e, mode = 'merge') {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const raw = await file.text();
      const snapshot = JSON.parse(raw);
      const importEndpoint =
        snapshot?.format === 'farolingo-backup-v1' ? '/api/backup/import' : '/api/sync/import';
      const res = await fetch(importEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, snapshot }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Arquivo inválido');
      setStatusMsg(
        `Importação concluída: ${data.syncedDecks} baralhos e ${data.syncedCards} cartões mesclados.`,
      );
      await onSynced?.();
    } catch (err) {
      setErrorMsg(`Erro ao ler o arquivo: ${err.message}`);
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  async function handleUnifyAndRestore() {
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await authService.restoreAndUnifyCurrentAccount();
      await onSynced?.();
      setStatusMsg(
        res.unified
          ? 'Contas e baralhos locais unificados com sucesso neste e-mail!'
          : 'Sua conta já está unificada por e-mail e sem duplicatas neste aparelho.',
      );
    } catch (err) {
      setErrorMsg(authService.errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCurrentCredential() {
    setBusy(true);
    setErrorMsg('');
    try {
      await authService.deleteCurrentAuthAccount({ wipeLocalData: false });
      onClose?.();
    } catch (err) {
      setErrorMsg(authService.errorMessage(err));
    } finally {
      setBusy(false);
      setConfirmAction('');
    }
  }

  async function handleWipeAllAccountsAndData() {
    setBusy(true);
    setErrorMsg('');
    try {
      await authService.resetAllAccountsOnThisDevice();
      onClose?.();
    } catch (err) {
      setErrorMsg(authService.errorMessage(err));
    } finally {
      setBusy(false);
      setConfirmAction('');
    }
  }

  const tabClass = (id) =>
    `py-2 px-2.5 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer transition ${
      tab === id ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
    }`;

  return jsx`<${ModalPortal} onClose=${busy ? undefined : onClose} closeOnBackdrop=${!busy}>
    <div className="ag-modal ag-modal-dialog max-w-xl p-5 sm:p-6 space-y-5 overflow-y-auto animate-pop">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Nuvem, backup e contas</p>
          <h2 className="text-lg sm:text-xl font-semibold text-slate-900 mt-1">Sincronização e aparelhos</h2>
        </div>
        <button type="button" onClick=${onClose} aria-label="Fechar" className="p-2 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">
          <${X} className="w-5 h-5" />
        </button>
      </div>

      <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-xl text-xs font-semibold">
        <button type="button" onClick=${() => setTab('file_sync')} className=${tabClass('file_sync')}>
          <${Cloud} className="w-4 h-4 shrink-0" />
          <span>Nuvem & Backup</span>
        </button>
        <button type="button" onClick=${() => setTab('accounts')} className=${tabClass('accounts')}>
          <${ShieldCheck} className="w-4 h-4 shrink-0" />
          <span>Contas</span>
        </button>
        <button type="button" onClick=${() => setTab('mobile_pwa')} className=${tabClass('mobile_pwa')}>
          <${Smartphone} className="w-4 h-4 shrink-0" />
          <span>Saúde & E2EE</span>
        </button>
      </div>

      ${
        statusMsg &&
        jsx`<div role="status" className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-medium flex items-center gap-2">
          <${CheckCircle2} className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>${statusMsg}</span>
        </div>`
      }
      ${
        errorMsg &&
        jsx`<div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-medium">${errorMsg}</div>`
      }

      ${
        tab === 'file_sync' &&
        jsx`<div className="space-y-4 text-sm">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <${Cloud} className="w-4 h-4 text-indigo-600" />
                <span className="font-bold text-slate-900 text-xs sm:text-sm">
                  Sincronização Automática (PC .exe ↔ Celular .apk)
                </span>
              </div>
              <span
                className=${`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                  cloudStatus.connected
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-900'
                }`}>
                ${
                  cloudStatus.syncing
                    ? 'Sincronizando...'
                    : cloudStatus.connected
                      ? 'Em tempo real'
                      : isLoggedAccount
                        ? 'Ativar em 1 passo'
                        : 'Entre na conta'
                }
              </span>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              ${
                cloudStatus.connected
                  ? 'Tudo que você cria, edita ou estuda sincroniza automaticamente em tempo real entre o computador e o celular na mesma conta.'
                  : isLoggedAccount
                    ? 'Conectando canal em tempo real da sua conta para manter computador e celular sempre sincronizados.'
                    : 'Entre na mesma conta Google ou E-mail no computador e no celular para sincronizar tudo em tempo real.'
              }
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled=${busy || !isLoggedAccount}
                onClick=${handleManualCloudSync}
                className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
                <${RefreshCw} className="w-3.5 h-3.5" />
                Sincronizar agora
              </button>

              ${
                !cloudStatus.connected &&
                jsx`<button
                  type="button"
                  onClick=${() => setShowSetupSteps((v) => !v)}
                  className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer">
                  ${showSetupSteps ? 'Ocultar opções avançadas' : 'Opções avançadas'}
                </button>`
              }
            </div>

            ${
              (showSetupSteps || cloudStatus.needsFirestoreSetup) &&
              jsx`<div className="rounded-xl bg-white border border-slate-200 p-3.5 space-y-2.5 text-xs text-slate-700">
                <div className="font-bold text-slate-900">Como ativar em 30 segundos (uma única vez):</div>
                <ol className="space-y-1.5 text-slate-600 leading-relaxed">
                  <li>
                    <strong>1.</strong> Abra o{' '}
                    <a
                      href=${FIREBASE_FIRESTORE_CONSOLE_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="text-indigo-600 font-semibold underline">
                      Firestore Database no Console do Firebase
                    </a>{' '}
                    e clique em <strong>Criar banco de dados</strong> (se ainda não criou).
                  </li>
                  <li>
                    <strong>2.</strong> Na aba <strong>Regras (Rules)</strong>, cole as regras prontas abaixo e clique em <strong>Publicar</strong>.
                  </li>
                  <li>
                    <strong>3.</strong> Volte aqui e clique em <strong>Testar e ativar agora</strong>.
                  </li>
                </ol>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick=${handleCopyFirestoreRules}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                    ${copiedRules ? jsx`<${Check} className="w-3.5 h-3.5 text-emerald-400" />` : jsx`<${Copy} className="w-3.5 h-3.5" />`}
                    ${copiedRules ? 'Regras copiadas!' : 'Copiar regras (firestore.rules)'}
                  </button>
                  <button
                    type="button"
                    onClick=${handleDownloadFirestoreRules}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer">
                    <${Download} className="w-3.5 h-3.5" />
                    Baixar firestore.rules
                  </button>
                </div>
              </div>`
            }
          </div>

          <div className="space-y-2.5 pt-1">
            <div className="text-xs font-bold text-slate-700">Backup manual em arquivo (.farolingo.json)</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled=${busy}
                onClick=${handleExportJsonFile}
                className="py-2.5 px-4 rounded-xl btn-duo-primary font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60">
                <${Download} className="w-4 h-4" />
                Exportar progresso
              </button>
              <label className="py-2.5 px-4 rounded-xl btn-duo-neutral font-semibold text-xs sm:text-sm text-slate-800 flex items-center justify-center gap-2 cursor-pointer text-center">
                <${Upload} className="w-4 h-4" />
                Importar e mesclar
                <input
                  type="file"
                  accept=".json"
                  onChange=${(e) => handleImportJsonFile(e, 'merge')}
                  className="hidden" />
              </label>
            </div>
          </div>
        </div>`
      }

      ${
        tab === 'accounts' &&
        jsx`<div className="space-y-4 text-sm">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-1.5">
            <div className="text-xs font-semibold text-slate-500">Conta ativa unificada</div>
            <div className="font-bold text-slate-900">
              ${activeUser?.email || activeUser?.displayName || 'Modo local neste aparelho'}
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              O Farolingo mantém <strong>uma única conta por e-mail</strong>: entrar pelo Google ou por E-mail/Senha com o mesmo endereço aponta sempre para o mesmo perfil e os mesmos baralhos.
            </p>
          </div>

          <button
            type="button"
            disabled=${busy}
            onClick=${handleUnifyAndRestore}
            className="w-full py-2.5 px-4 rounded-xl btn-duo-neutral font-semibold text-xs sm:text-sm text-slate-800 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60">
            <${RefreshCw} className="w-4 h-4 text-indigo-600" />
            Restaurar e unificar baralhos deste aparelho
          </button>

          <div className="pt-2 border-t border-slate-100 space-y-2.5">
            <div className="text-xs font-semibold text-slate-700">Encerrar login duplicado ou zerar contas</div>
            ${
              confirmAction === '' &&
              jsx`<div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled=${busy}
                  onClick=${() => setConfirmAction('delete_auth')}
                  className="py-2.5 px-3 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer">
                  <${Trash2} className="w-3.5 h-3.5" />
                  Encerrar este login atual
                </button>
                <button
                  type="button"
                  disabled=${busy}
                  onClick=${() => setConfirmAction('wipe_all')}
                  className="py-2.5 px-3 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-700 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer">
                  <${Trash2} className="w-3.5 h-3.5" />
                  Finalizar todas as contas locais
                </button>
              </div>`
            }

            ${
              confirmAction === 'delete_auth' &&
              jsx`<div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 space-y-2.5 text-xs text-rose-900">
                <p>
                  Isso exclui esta credencial de login no Firebase (por exemplo, a senha duplicada criada com o mesmo e-mail do Google), mantendo seus baralhos salvos localmente para o seu e-mail.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled=${busy}
                    onClick=${handleDeleteCurrentCredential}
                    className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer">
                    Confirmar encerramento
                  </button>
                  <button
                    type="button"
                    onClick=${() => setConfirmAction('')}
                    className="px-3 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 font-medium cursor-pointer">
                    Cancelar
                  </button>
                </div>
              </div>`
            }

            ${
              confirmAction === 'wipe_all' &&
              jsx`<div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 space-y-2.5 text-xs text-rose-900">
                <p>
                  Isso encerra a credencial ativa e limpa todas as sessões e contas salvas neste aparelho para começar do zero.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled=${busy}
                    onClick=${handleWipeAllAccountsAndData}
                    className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer">
                    Apagar tudo e sair
                  </button>
                  <button
                    type="button"
                    onClick=${() => setConfirmAction('')}
                    className="px-3 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 font-medium cursor-pointer">
                    Cancelar
                  </button>
                </div>
              </div>`
            }
          </div>
        </div>`
      }

      ${
        tab === 'mobile_pwa' &&
        (() => {
          const health = getStorageHealthStatus();
          const usedMb = storageEstimate?.usage
            ? (storageEstimate.usage / (1024 * 1024)).toFixed(1)
            : null;
          const quotaMb = storageEstimate?.quota
            ? Math.round(storageEstimate.quota / (1024 * 1024))
            : null;
          return jsx`<div className="space-y-4 text-xs text-slate-700 leading-relaxed">
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2">
              <div className="font-bold text-slate-900 flex items-center justify-between">
                <span>Saúde dos Dados neste Aparelho</span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold">
                  Esquema v${health.schemaVersion}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 text-slate-600">
                <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                  <div className="text-[11px] text-slate-500">Espaço ocupado</div>
                  <div className="font-bold text-slate-900">
                    ${usedMb !== null ? `${usedMb} MB${quotaMb ? ` / ${quotaMb} MB` : ''}` : 'Calculado sob demanda'}
                  </div>
                </div>
                <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                  <div className="text-[11px] text-slate-500">Última gravação local</div>
                  <div className="font-bold text-slate-900">
                    ${
                      health.lastSuccessfulSaveMs
                        ? new Date(health.lastSuccessfulSaveMs).toLocaleTimeString('pt-BR')
                        : 'Integra e pronta'
                    }
                  </div>
                </div>
              </div>
              ${
                Number(cloudStatus?.omittedDesktopMirrorMaterials || 0) > 0 &&
                jsx`<p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                  Nota: ${cloudStatus.omittedDesktopMirrorMaterials} anexo(s) > 4 MB estão salvos integralmente no IndexedDB local (use Exportar Progresso para backup externo completo).
                </p>`
              }
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
              <div className="font-bold text-slate-900">
                Senha-Mestra E2EE (obrigatória para novos backups)
              </div>
              <p className="text-slate-600">
                A senha-mestra é obrigatória para novos backups na nuvem e é criptografada com AES-256-GCM. Ela fica somente em memória nesta sessão, nunca no armazenamento local.
              </p>
              <div className="flex flex-wrap gap-2">
                <input
                  type="password"
                  value=${vaultPassInput}
                  onChange=${(e) => setVaultPassInput(e.target.value)}
                  placeholder="Digite uma senha-mestra para ativar o cofre E2EE"
                  aria-label="Senha-Mestra E2EE do cofre na nuvem"
                  className="flex-1 min-w-48 px-3 py-2 rounded-lg bg-white border border-slate-300 text-slate-900 text-xs" />
                <button
                  type="button"
                  onClick=${() => {
                    const enabled = setCloudVaultPassphrase(vaultPassInput);
                    setStatusMsg(
                      enabled
                        ? 'Senha-Mestra E2EE ativada somente nesta sessão para os próximos envios à nuvem.'
                        : 'Senha removida da sessão. Novos envios à nuvem ficam bloqueados até você informar a senha-mestra.',
                    );
                  }}
                  className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer">
                  Salvar
                </button>
              </div>
            </div>

            ${
              isLoggedAccount &&
              jsx`<div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
                <div className="font-bold text-slate-900">
                  Chave Privada de Pareamento Instantâneo (256 bits)
                </div>
                <p className="text-slate-600">
                  A chave fica somente em memória nesta sessão e não é sincronizada automaticamente. Copie-a e forneça-a manualmente aos outros aparelhos por um canal seguro. A rotação encerra o canal atual e invalida o pareamento anterior.
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="password"
                    value=${relaySecretInput}
                    onChange=${(e) => setRelaySecretInput(e.target.value)}
                    autoComplete="off"
                    spellCheck=${false}
                    aria-label="Chave de pareamento E2EE"
                    className="flex-1 min-w-44 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 font-mono text-[11px] text-slate-800" />
                  <button
                    type="button"
                    onClick=${async () => {
                      if (setRelayPairingSecret(activeUser.uid, relaySecretInput)) {
                        restartRealtimeRelayForCurrentUser();
                        await copyTextCrossPlatform(relaySecretInput);
                        setStatusMsg('Chave aplicada somente nesta sessão e copiada. Forneça a mesma chave aos outros aparelhos.');
                      } else {
                        setErrorMsg('A chave deve conter exatamente 64 caracteres hexadecimais (256 bits).');
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 font-semibold cursor-pointer">
                    Salvar / Copiar
                  </button>
                  <button
                    type="button"
                    onClick=${() => {
                      const next = rotateRelayPairingSecret(activeUser.uid);
                      setRelaySecretInput(next);
                      restartRealtimeRelayForCurrentUser();
                      setStatusMsg('Nova chave gerada em memória e canal atual reiniciado. Compartilhe a nova chave manualmente; o pareamento anterior foi invalidado.');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 font-semibold cursor-pointer">
                    Rotacionar
                  </button>
                </div>
              </div>`
            }

            ${
              safetySnapshots.length > 0 &&
              jsx`<div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2">
                <div className="font-bold text-slate-900">
                  Pontos de Restauração Automáticos (Pré-Importação)
                </div>
                <div className="space-y-1.5">
                  ${safetySnapshots.map(
                    (snap) => jsx`<div
                      key=${snap.id}
                      className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-800 truncate">${snap.reason}</div>
                        <div className="text-[11px] text-slate-500">
                          ${new Date(snap.createdAtMs).toLocaleString('pt-BR')} · ${snap.summary?.decks || 0} baralhos · ${snap.summary?.cards || 0} cartões
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled=${busy}
                        onClick=${async () => {
                          setBusy(true);
                          try {
                            const r = await fetch('/api/safety-snapshots/restore', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ snapshotId: snap.id }),
                            });
                            const j = await r.json();
                            if (!r.ok) throw new Error(j.error || 'Falha ao restaurar');
                            await onSynced?.();
                            pushToast({
                              tone: 'success',
                              message: 'Ponto de segurança restaurado com sucesso!',
                            });
                            setStatusMsg('Ponto de segurança restaurado!');
                          } catch (err) {
                            setErrorMsg(err.message);
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold shrink-0 cursor-pointer">
                        Restaurar
                      </button>
                    </div>`,
                  )}
                </div>
              </div>`
            }

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick=${async () => {
                  const report = await buildDiagnosticsReport({
                    schemaVersion: health.schemaVersion,
                    cloudConnected: Boolean(cloudStatus?.connected),
                  });
                  await saveFileCrossPlatform(
                    `farolingo-diagnostico-${new Date().toISOString().slice(0, 10)}.json`,
                    JSON.stringify(report, null, 2),
                    'application/json;charset=utf-8',
                  );
                  setStatusMsg(
                    'Relatório técnico redigido exportado (sem nenhum conteúdo privado dos seus cartões).',
                  );
                }}
                className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer">
                <${Download} className="w-3.5 h-3.5" />
                Exportar diagnóstico técnico (sem dados pessoais)
              </button>
            </div>
          </div>`;
        })()
      }
    </div>
  </${ModalPortal}>`;
}

registerOnAG({ SyncAndMobileModal, captureOAuthHashIfPresent });
export { SyncAndMobileModal, captureOAuthHashIfPresent };
