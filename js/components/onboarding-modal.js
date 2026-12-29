/**
 * ============================================================================
 * FAROLINGO — Boas-Vindas e Preferências (Estudo, Férias, Temas Anki/Onigiri e PWA)
 * Arquivo: js/components/onboarding-modal.js
 * ============================================================================
 *
 * Mantém a entrada inicial enxuta (3 campos simples para quem abre pela 1ª vez)
 * e organiza as preferências completas em 3 abas claras quando abertas pelo menu:
 *   1) Estudo & Pausa  (meta diária, gestos no celular e Modo Férias)
 *   2) Temas & Anki    (paletas estilo Onigiri + importador `.ankiaddon`/`.json`/`.css`)
 *   3) App Offline     (instalação PWA no celular/PC e status offline)
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import {
  ANKI_THEME_PRESETS,
  importAnkiAddonOrThemeBuffer,
} from '../core/anki-compat.js';
import { authService } from '../services/auth.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { themeService } from '../services/theme.js';
import { promptPwaInstall, subscribePwaStatus } from '../utils/pwa.js';
import { ModalPortal } from './modal-portal.js';

const {
  CalendarClock,
  Check,
  Download,
  PauseCircle,
  Play,
  RotateCcw,
  Settings2,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  X,
} = Icons;
const { useEffect, useState } = React;

const DAILY_PLANS = [
  { minutes: 5, cardLimit: 20, label: '5 min', sub: '~20 cartões/dia' },
  { minutes: 10, cardLimit: 35, label: '10 min', sub: '~35 cartões/dia' },
  { minutes: 15, cardLimit: 50, label: '15 min', sub: '~50 cartões/dia' },
  { minutes: 25, cardLimit: 80, label: '25 min', sub: '~80 cartões/dia' },
];

export function OnboardingModal({ profile, vacation, onSaved, onClose }) {
  const isFirstTime = !profile?.onboarding_completed;
  const [tab, setTab] = useState('study');

  // Dados de estudo
  const [name, setName] = useState(() => {
    if (profile?.name && profile.name !== 'Estudante') return profile.name;
    const authName = authService.currentUser()?.displayName || '';
    return authName && authName !== 'Estudante' ? authName : '';
  });
  const [goal, setGoal] = useState(profile?.study_goal || '');
  const [minutes, setMinutes] = useState(profile?.daily_minutes || 10);
  const [cardLimit, setCardLimit] = useState(
    profile?.daily_card_limit || Math.max(20, (profile?.daily_minutes || 10) * 3 + 5),
  );
  const [autoPaceWorkload, setAutoPaceWorkload] = useState(
    profile?.auto_pace_workload === undefined ? true : Boolean(profile.auto_pace_workload),
  );
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [vacationBusy, setVacationBusy] = useState(false);

  // Sincroniza apenas quando o carimbo de atualização do perfil muda (sem apagar o que o usuário digita)
  useEffect(() => {
    if (!profile) return;
    if (profile.name && profile.name !== 'Estudante') {
      setName(profile.name);
    }
    if (profile.study_goal) {
      setGoal(profile.study_goal);
    }
    if (profile.daily_minutes) {
      setMinutes(profile.daily_minutes);
    }
    if (profile.daily_card_limit) {
      setCardLimit(profile.daily_card_limit);
    }
    if (profile.auto_pace_workload !== undefined) {
      setAutoPaceWorkload(Boolean(profile.auto_pace_workload));
    }
  }, [profile?.updated_at_ms]);

  // Aparência e compatibilidade Anki / Onigiri
  const [themePref, setThemePref] = useState(() => themeService.getPreference());
  const [design, setDesign] = useState(() => themeService.getDesignConfig());
  const [addonNotice, setAddonNotice] = useState('');

  // Status PWA
  const [pwaState, setPwaState] = useState({ online: true, canInstall: false, installed: false });

  useEffect(() => {
    const unsubTheme = themeService.subscribe(({ preference, design: nextDesign }) => {
      setThemePref(preference);
      if (nextDesign) setDesign(nextDesign);
    });
    const unsubPwa = subscribePwaStatus(setPwaState);
    return () => {
      unsubTheme();
      unsubPwa();
    };
  }, []);

  function handleSelectMinutes(m, suggestedLimit) {
    setMinutes(m);
    setCardLimit(suggestedLimit);
  }

  async function handleSubmitStudy(e) {
    if (e?.preventDefault) e.preventDefault();
    setSaving(true);
    try {
      const existingRealName =
        profile?.name && profile.name !== 'Estudante' ? profile.name : '';
      const authName = authService.currentUser()?.displayName || '';
      const finalName =
        name.trim() ||
        existingRealName ||
        (authName && authName !== 'Estudante' ? authName : '') ||
        'Estudante';
      const finalGoal =
        goal.trim() || profile?.study_goal || 'Aprender com clareza e constância';
      const res = await fetch('/api/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: finalName,
          study_goal: finalGoal,
          daily_minutes: Number(minutes),
          daily_card_limit: Number(cardLimit),
          auto_pace_workload: Boolean(autoPaceWorkload),
          relaxed_mode: true,
          auto_grade_enabled: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      scheduleBackgroundCloudPush();
      await onSaved?.(json?.profile || null);
      onClose?.();
    } catch (err) {
      console.error('Erro ao salvar preferências:', err);
    } finally {
      setSaving(false);
    }
  }

  async function handlePauseQueue(days) {
    setVacationBusy(true);
    try {
      await fetch('/api/vacation/pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days }),
      });
      scheduleBackgroundCloudPush();
      await onSaved?.();
    } finally {
      setVacationBusy(false);
    }
  }

  async function handleResumeQueue() {
    setVacationBusy(true);
    try {
      await fetch('/api/vacation/resume', { method: 'POST' });
      scheduleBackgroundCloudPush();
      await onSaved?.();
    } finally {
      setVacationBusy(false);
    }
  }

  async function handleResetProgress() {
    setSaving(true);
    try {
      await fetch('/api/profile/reset-progress', { method: 'POST' });
      scheduleBackgroundCloudPush();
      setConfirmReset(false);
      onSaved?.();
    } finally {
      setSaving(false);
    }
  }

  async function handleImportAnkiAddon(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const imported = await importAnkiAddonOrThemeBuffer(buf, file.name);
      const current = themeService.getDesignConfig();
      const patch = {
        ...(imported.themeAdapted?.patch || {}),
        ...(imported.wallpaperDataUri ? { wallpaperDataUri: imported.wallpaperDataUri } : {}),
        customCss: imported.css
          ? `${current.customCss ? `${current.customCss}\n\n` : ''}${imported.css}`
          : current.customCss,
        reviewerScripts: [
          ...(current.reviewerScripts || []),
          ...(imported.scripts || []),
        ].slice(-6),
        installedAddons: Array.from(
          new Set([...(current.installedAddons || []), imported.addonName]),
        ),
      };
      themeService.updateDesignConfig(patch);
      if (imported.themeAdapted?.themePreference) {
        themeService.setPreference(imported.themeAdapted.themePreference);
      }
      setAddonNotice(imported.summary);
    } catch (err) {
      setAddonNotice(err.message || 'Não foi possível ler este arquivo.');
    } finally {
      e.target.value = '';
    }
  }

  return jsx`<${ModalPortal}
    onClose=${onClose || undefined}
    closeOnBackdrop=${Boolean(onClose)}
    closeOnEscape=${Boolean(onClose)}>
    <div className="ag-modal-dialog max-w-lg p-6 sm:p-7 space-y-5 overflow-y-auto animate-pop">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
            ${isFirstTime ? jsx`<${Sparkles} className="w-5 h-5" />` : jsx`<${Settings2} className="w-5 h-5" />`}
          </div>
          <div>
            <h2 className="text-xl font-extrabold text-slate-900">
              ${isFirstTime ? 'Bem-vindo ao Farolingo' : 'Preferências'}
            </h2>
            <p className="text-xs text-slate-500">
              ${isFirstTime ? 'Escolha seu ritmo diário para começar.' : 'Ajuste seu ritmo, aparência ou uso offline.'}
            </p>
          </div>
        </div>
        ${
          onClose &&
          jsx`<button
            type="button"
            onClick=${onClose}
            className="p-2 rounded-xl hover:bg-slate-100 text-slate-400 cursor-pointer">
            <${X} className="w-5 h-5" />
          </button>`
        }
      </div>

      ${
        !isFirstTime &&
        jsx`<div className="ag-seg-group w-full grid grid-cols-3">
          ${[
            { id: 'study', label: 'Estudo' },
            { id: 'anki', label: 'Aparência' },
            { id: 'pwa', label: 'App Offline' },
          ].map(
            (item) => jsx`<button
              key=${item.id}
              type="button"
              onClick=${() => setTab(item.id)}
              className=${`ag-seg-btn text-center ${
                tab === item.id ? 'ag-seg-btn-active' : ''
              }`}>
              ${item.label}
            </button>`,
          )}
        </div>`
      }

      ${
        (isFirstTime || tab === 'study') &&
        jsx`<form onSubmit=${handleSubmitStudy} className="space-y-4">
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Como prefere ser chamado?</label>
              <input
                type="text"
                value=${name}
                onChange=${(e) => setName(e.target.value)}
                placeholder="Ex.: Gabriel"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-sm font-medium" />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">O que está estudando?</label>
              <input
                type="text"
                value=${goal}
                onChange=${(e) => setGoal(e.target.value)}
                placeholder="Ex.: Medicina, Inglês, Concurso, Programação..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-sm font-medium" />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">Tempo confortável por dia</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              ${DAILY_PLANS.map(
                (opt) => jsx`<button
                  key=${opt.minutes}
                  type="button"
                  onClick=${() => handleSelectMinutes(opt.minutes, opt.cardLimit)}
                  className=${`p-2.5 rounded-xl border text-left transition cursor-pointer ${
                    minutes === opt.minutes
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}>
                  <div className="font-bold text-sm">${opt.label}</div>
                  <div className="text-[11px] text-slate-500">${opt.sub}</div>
                </button>`,
              )}
            </div>
          </div>

          <label className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked=${autoPaceWorkload}
              onChange=${(e) => setAutoPaceWorkload(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-indigo-600" />
            <div className="text-xs leading-relaxed">
              <div className="font-bold text-slate-800">Controlar volume diário automaticamente</div>
              <div className="text-slate-500">
                Prioriza cartões com mais erros e evita sessões cansativas quando muitos baralhos entram juntos.
              </div>
            </div>
          </label>

          ${
            !isFirstTime &&
            jsx`<label className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked=${design.mobileGestures !== false}
                onChange=${(e) => themeService.updateDesignConfig({ mobileGestures: e.target.checked })}
                className="mt-0.5 w-4 h-4 accent-indigo-600" />
              <div className="text-xs leading-relaxed">
                <div className="font-bold text-slate-800">Gestos naturais na revisão (celular)</div>
                <div className="text-slate-500">
                  Toque no cartão para virar e deslize para a esquerda (Rever) ou direita (Lembrei).
                </div>
              </div>
            </label>`
          }

          ${
            !isFirstTime &&
            jsx`<div className="rounded-xl border border-slate-200 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 inline-flex items-center gap-1.5">
                  <${CalendarClock} className="w-4 h-4 text-indigo-600" />
                  Modo Férias (congelar ofensiva e fila)
                </span>
                ${
                  vacation?.active &&
                  jsx`<span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold">
                    Pausado
                  </span>`
                }
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Vai descansar ou viajar? Pause os agendamentos para que nenhum cartão acumule na volta.
              </p>
              ${
                vacation?.active
                  ? jsx`<button
                      type="button"
                      disabled=${vacationBusy}
                      onClick=${handleResumeQueue}
                      className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer">
                      <${Play} className="w-3.5 h-3.5 fill-current" />
                      Retomar estudos agora
                    </button>`
                  : jsx`<div className="flex flex-wrap gap-1.5">
                      ${[1, 2, 3, 7, 14].map(
                        (d) => jsx`<button
                          key=${d}
                          type="button"
                          disabled=${vacationBusy}
                          onClick=${() => handlePauseQueue(d)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer">
                          <${PauseCircle} className="w-3.5 h-3.5 text-slate-400" />
                          ${d === 1 ? '1 dia' : `${d} dias`}
                        </button>`,
                      )}
                    </div>`
              }
            </div>`
          }

          <button
            type="submit"
            disabled=${saving}
            className="w-full py-3 rounded-xl btn-duo-green font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer">
            <${Check} className="w-4 h-4" />
            ${saving ? 'Salvando...' : isFirstTime ? 'Começar meus estudos' : 'Salvar preferências'}
          </button>
        </form>`
      }

      ${
        !isFirstTime &&
        tab === 'anki' &&
        jsx`<div className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">Modo de cor</label>
            <div className="ag-seg-group w-full grid grid-cols-3">
              ${[
                { id: 'system', label: 'Automático' },
                { id: 'light', label: 'Claro' },
                { id: 'dark', label: 'Escuro' },
              ].map(
                (m) => jsx`<button
                  key=${m.id}
                  type="button"
                  onClick=${() => themeService.setPreference(m.id)}
                  className=${`ag-seg-btn text-center ${
                    themePref === m.id ? 'ag-seg-btn-active' : ''
                  }`}>
                  ${m.label}
                </button>`,
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Estrutura da interface (Modo Literal)
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick=${() => themeService.updateDesignConfig({ layoutMode: 'classic' })}
                className=${`py-2.5 px-3 rounded-xl border text-left transition cursor-pointer ${
                  (design.layoutMode || 'classic') === 'classic'
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                    : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                }`}>
                <div className="font-bold text-xs">Clássico Farolingo</div>
                <div className="text-[11px] text-slate-500">Abas guiadas tradicionais</div>
              </button>

              <button
                type="button"
                onClick=${() => {
                  themeService.updateDesignConfig({
                    layoutMode: 'onigiri',
                    presetId: design.presetId === 'farolingo' ? 'onigiri-bento' : design.presetId,
                  });
                }}
                className=${`py-2.5 px-3 rounded-xl border text-left transition cursor-pointer ${
                  design.layoutMode === 'onigiri'
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                    : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                }`}>
                <div className="font-bold text-xs">Onigiri Bento</div>
                <div className="text-[11px] text-slate-500">Painel Bento, relógio e atividade</div>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Paletas visuais (inspiradas no Onigiri / Anki)
            </label>
            <div className="grid grid-cols-2 gap-2">
              ${ANKI_THEME_PRESETS.map(
                (p) => jsx`<button
                  key=${p.id}
                  type="button"
                  onClick=${() => {
                    const nextLayout =
                      p.defaultLayout || (p.id === 'onigiri-bento' ? 'onigiri' : design.layoutMode || 'classic');
                    themeService.updateDesignConfig({ presetId: p.id, layoutMode: nextLayout });
                    if (p.id === 'onigiri-bento' && themePref === 'system') {
                      themeService.setPreference('dark');
                    }
                  }}
                  className=${`p-2.5 rounded-xl border text-left transition cursor-pointer flex items-center justify-between gap-2 ${
                    design.presetId === p.id
                      ? 'border-indigo-600 bg-indigo-50/50'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}>
                  <div className="min-w-0">
                    <div className="font-bold text-xs text-slate-900 truncate">${p.name}</div>
                    <div className="text-[11px] text-slate-500 truncate">${p.subtitle}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    ${p.preview.map(
                      (hex, idx) => jsx`<span
                        key=${idx}
                        style=${{ backgroundColor: hex }}
                        className="w-3.5 h-3.5 rounded-full border border-slate-300" />`,
                    )}
                  </div>
                </button>`,
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Largura do cartão</label>
              <select
                value=${design.reviewerCardWidth || 'medium'}
                onChange=${(e) => themeService.updateDesignConfig({ reviewerCardWidth: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold">
                <option value="narrow">Compacta</option>
                <option value="medium">Padrão</option>
                <option value="wide">Ampla</option>
                <option value="full">Tela toda</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Fonte da revisão</label>
              <select
                value=${design.reviewerFontSize || 'medium'}
                onChange=${(e) => themeService.updateDesignConfig({ reviewerFontSize: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold">
                <option value="small">Discreta</option>
                <option value="medium">Normal</option>
                <option value="large">Grande</option>
                <option value="x-large">Extra grande</option>
              </select>
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2.5">
            <div className="text-xs font-bold text-slate-800">
              Importar tema ou extensão do Anki (Onigiri, JSON, CSS ou .ankiaddon)
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              Adapta automaticamente arquivos de tema do Onigiri, folhas CSS de cartões e extensões leves de revisão do Anki.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <label className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                <${Upload} className="w-3.5 h-3.5" />
                Escolher arquivo (.ankiaddon, .json, .css, .js)
                <input
                  type="file"
                  accept=".ankiaddon,.zip,.json,.css,.js"
                  onChange=${handleImportAnkiAddon}
                  className="hidden" />
              </label>
              ${
                (design.presetId === 'custom' || design.customCss || design.installedAddons?.length > 0) &&
                jsx`<button
                  type="button"
                  onClick=${() => {
                    themeService.resetDesignConfig();
                    setAddonNotice('Visual padrão restaurado.');
                  }}
                  className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer">
                  <${RotateCcw} className="w-3.5 h-3.5" />
                  Restaurar padrão
                </button>`
              }
            </div>
            ${
              design.installedAddons?.length > 0 &&
              jsx`<div className="text-[11px] font-semibold text-indigo-700">
                Ativos: ${design.installedAddons.join(' · ')}
              </div>`
            }
            ${
              addonNotice &&
              jsx`<div className="text-xs font-semibold text-emerald-700">${addonNotice}</div>`
            }
          </div>

          ${
            onClose &&
            jsx`<button
              type="button"
              disabled=${saving}
              onClick=${handleSubmitStudy}
              className="w-full py-3 rounded-xl btn-duo-green font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer">
              <${Check} className="w-4 h-4" />
              ${saving ? 'Salvando...' : 'Salvar preferências'}
            </button>`
          }
        </div>`
      }

      ${
        !isFirstTime &&
        tab === 'pwa' &&
        jsx`<div className="space-y-4">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
            <div className="flex items-center gap-2.5">
              <${Smartphone} className="w-5 h-5 text-indigo-600" />
              <div className="font-bold text-sm text-slate-900">Instalar aplicativo e usar sem internet</div>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              O Farolingo salva seus cartões no próprio aparelho, funciona offline e sincroniza com sua conta assim que a internet voltar.
            </p>
            ${
              pwaState.installed
                ? jsx`<div className="text-xs font-bold text-emerald-700">
                    Aplicativo já instalado neste aparelho.
                  </div>`
                : pwaState.canInstall
                  ? jsx`<button
                      type="button"
                      onClick=${promptPwaInstall}
                      className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                      <${Download} className="w-4 h-4" />
                      Instalar na tela inicial
                    </button>`
                  : jsx`<div className="text-xs text-slate-500">
                      No celular ou navegador, use o menu <strong>"Adicionar à tela inicial"</strong> ou <strong>"Instalar aplicativo"</strong> para criar um atalho direto.
                    </div>`
            }
          </div>

          <div className="pt-2 border-t border-slate-100">
            ${
              !confirmReset
                ? jsx`<button
                    type="button"
                    onClick=${() => setConfirmReset(true)}
                    className="w-full py-2 rounded-xl text-xs font-semibold text-slate-500 hover:text-rose-600 hover:bg-rose-50 inline-flex items-center justify-center gap-1.5 cursor-pointer transition">
                    <${Trash2} className="w-3.5 h-3.5" />
                    Zerar pontuação e dias seguidos (mantém cartões)
                  </button>`
                : jsx`<div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 space-y-2.5">
                    <p className="text-xs font-semibold text-rose-900">
                      Zerar apenas os pontos e a contagem de dias? Seus baralhos e cartões continuarão intactos.
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick=${handleResetProgress}
                        className="flex-1 py-2 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer">
                        Confirmar
                      </button>
                      <button
                        type="button"
                        onClick=${() => setConfirmReset(false)}
                        className="flex-1 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 text-xs font-semibold cursor-pointer">
                        Cancelar
                      </button>
                    </div>
                  </div>`
            }
          </div>

          ${
            onClose &&
            jsx`<button
              type="button"
              disabled=${saving}
              onClick=${handleSubmitStudy}
              className="w-full py-3 rounded-xl btn-duo-green font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer">
              <${Check} className="w-4 h-4" />
              ${saving ? 'Salvando...' : 'Salvar preferências'}
            </button>`
          }
        </div>`
      }
    </div>
  </${ModalPortal}>`;
}

registerOnAG({ OnboardingModal });
