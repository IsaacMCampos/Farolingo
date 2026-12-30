/**
 * ============================================================================
 * FAROLINGO — Serviço de Tema, Paletas (Onigiri/Anki) e Layout de Leitura
 * Arquivo: js/services/theme.js
 * ============================================================================
 *
 * Controla:
 *   - Modo claro / escuro / preto OLED / automático do sistema
 *   - Paletas visuais estilo Onigiri / Anki (variáveis CSS dinâmicas)
 *   - Largura e tamanho de fonte da tela de revisão
 *   - CSS customizado de extensões/temas importados do Anki
 */

import { registerOnAG } from '../env.js';
import { ANKI_THEME_PRESETS, DEFAULT_ANKI_DESIGN_CONFIG } from '../core/anki-compat.js';
import { sanitizeThemeCss } from '../utils/html-sanitizer.js';

const THEME_KEY = 'farolingo_theme_v1';
const DESIGN_KEY = 'farolingo_anki_design_v1';
const CUSTOM_STYLE_ID = 'farolingo-anki-custom-css';

const hasWindow = typeof window !== 'undefined' && typeof document !== 'undefined';
const media = hasWindow && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : { matches: false };
const listeners = new Set();

function getPreference() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'oled' || saved === 'system') return saved;
  } catch {}
  return 'system';
}

function getDesignConfig() {
  try {
    const raw = localStorage.getItem(DESIGN_KEY);
    if (raw) {
      return { ...DEFAULT_ANKI_DESIGN_CONFIG, ...JSON.parse(raw) };
    }
  } catch {}
  return { ...DEFAULT_ANKI_DESIGN_CONFIG };
}

function resolve(pref = getPreference()) {
  return pref === 'system' ? (media.matches ? 'dark' : 'light') : pref;
}

function isDarkTheme(theme) {
  return theme === 'dark' || theme === 'oled';
}

function resolveActivePalette(design, isDark) {
  const preset =
    design.presetId === 'custom' && design.customPalette
      ? design.customPalette
      : ANKI_THEME_PRESETS.find((p) => p.id === design.presetId) || ANKI_THEME_PRESETS[0];
  return isDark ? preset.dark : preset.light;
}

function apply(pref = getPreference(), design = getDesignConfig()) {
  if (!hasWindow) return;
  const theme = resolve(pref);
  const isDark = isDarkTheme(theme);
  const isOled = theme === 'oled';
  const root = document.documentElement;

  root.classList.toggle('dark', isDark);
  root.classList.toggle('oled', isOled);
  root.dataset.theme = theme;
  root.style.colorScheme = isDark ? 'dark' : 'light';

  const pal = resolveActivePalette(design, isDark);
  root.dataset.ankiPreset = design.presetId || 'farolingo';
  root.dataset.layoutMode = design.layoutMode || 'classic';
  root.dataset.reviewerWidth = design.reviewerCardWidth || 'medium';
  root.dataset.reviewerFont = design.reviewerFontSize || 'medium';

  const pageBg = isOled ? '#000000' : pal.bg;
  const surfaceBg = isOled ? '#000000' : pal.surface;
  root.style.setProperty('--ag-bg', pageBg);
  root.style.setProperty('--ag-page', isOled ? '#000000' : isDark ? '#0b0f17' : '#f6f7f9');
  root.style.setProperty('--ag-surface', surfaceBg);
  root.style.setProperty('--ag-sidebar', isOled ? '#000000' : pal.sidebar || pal.surface);
  root.style.setProperty('--ag-fg', pal.fg);
  root.style.setProperty('--ag-muted', pal.muted);
  root.style.setProperty('--ag-accent', pal.accent);

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', pageBg);

  // Injeta CSS customizado de extensões/temas Anki quando presente (sanitizado contra @import/url externo)
  let styleEl = document.getElementById(CUSTOM_STYLE_ID);
  if (design.customCss && design.customCss.trim()) {
    if (!styleEl && document.head) {
      styleEl = document.createElement('style');
      styleEl.id = CUSTOM_STYLE_ID;
      document.head.appendChild(styleEl);
    }
    if (styleEl) styleEl.textContent = sanitizeThemeCss(design.customCss);
  } else if (styleEl) {
    styleEl.textContent = '';
  }

  listeners.forEach((fn) => fn({ preference: pref, theme, design }));
}

function setPreference(pref) {
  try {
    localStorage.setItem(THEME_KEY, pref);
  } catch {}
  apply(pref, getDesignConfig());
}

function updateDesignConfig(patch = {}) {
  const next = { ...getDesignConfig(), ...patch };
  try {
    localStorage.setItem(DESIGN_KEY, JSON.stringify(next));
  } catch {}
  apply(getPreference(), next);
  return next;
}

function resetDesignConfig() {
  const fresh = { ...DEFAULT_ANKI_DESIGN_CONFIG };
  try {
    localStorage.setItem(DESIGN_KEY, JSON.stringify(fresh));
  } catch {}
  apply(getPreference(), fresh);
  return fresh;
}

media.addEventListener?.('change', () => {
  if (getPreference() === 'system') apply('system', getDesignConfig());
});

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

apply();

export const themeService = {
  getPreference,
  setPreference,
  getDesignConfig,
  updateDesignConfig,
  resetDesignConfig,
  resolve,
  subscribe,
};
registerOnAG({ themeService });
