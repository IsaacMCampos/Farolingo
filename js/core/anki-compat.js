/**
 * ============================================================================
 * FAROLINGO — Compatibilidade com Temas e Extensões do Anki (incl. Onigiri)
 * Arquivo: js/core/anki-compat.js
 * ============================================================================
 *
 * Adapta temas modificados e extensões visuais/web do ecossistema Anki para o
 * Farolingo, mantendo a interface limpa e leve:
 *
 *   1) Paletas nativas inspiradas no Onigiri (Bento, Catppuccin, Rosé Pine,
 *      Nord, Dracula, Solarized, Mochi) + Farolingo Padrão.
 *   2) Importador direto de `.ankiaddon` / `.zip` / `.json` (esquemas reais do
 *      Onigiri `colors` + `things_theme`, Anki Re-design e Beautify-Anki),
 *      além de folhas `.css` e scripts `.js` de revisão.
 *   3) Motor de modelos de nota do Anki (`{{Front}}`, `{{FrontSide}}`,
 *      `{{cloze:...}}`, `{{#Campo}}...{{/Campo}}`, `.card`, `.nightMode`) e
 *      ponte JS (`window.pycmd`, `onShownHook`, `onUpdateHook`).
 */

import { getJSZip, registerOnAG } from '../env.js';

/** Normaliza `#rgb` ou `#rrggbb` para hexadecimal válido de 6 dígitos. */
export function normalizeHexColor(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  const withHash = s.startsWith('#') ? s : `#${s}`;
  if (/^#[0-9a-fA-F]{3}$/.test(withHash)) {
    return `#${withHash[1]}${withHash[1]}${withHash[2]}${withHash[2]}${withHash[3]}${withHash[3]}`.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{6}$/.test(withHash)) {
    return withHash.toLowerCase();
  }
  return '';
}

/** Paletas integradas (Farolingo + Onigiri Community Palettes). */
export const ANKI_THEME_PRESETS = [
  {
    id: 'farolingo',
    name: 'Farolingo Padrão',
    subtitle: 'Equilibrado e nítido',
    defaultLayout: 'classic',
    preview: ['#f8fafc', '#ffffff', '#4f46e5'],
    light: { bg: '#f8fafc', surface: '#ffffff', sidebar: '#ffffff', fg: '#0f172a', muted: '#64748b', accent: '#4f46e5' },
    dark: { bg: '#0b0f17', surface: '#121824', sidebar: '#121824', fg: '#e5eaf3', muted: '#93a0b8', accent: '#6366f1' },
  },
  {
    id: 'onigiri-bento',
    name: 'Onigiri Bento',
    subtitle: 'Painel Bento completo do Onigiri',
    defaultLayout: 'onigiri',
    preview: ['#272729', '#1c1c1e', '#d884b0'],
    light: { bg: '#f3f1ed', surface: '#ffffff', sidebar: '#fbfaf8', fg: '#1f1f22', muted: '#76767e', accent: '#c96a9b' },
    dark: { bg: '#272729', surface: '#2b2b2f', sidebar: '#1c1c1f', fg: '#f2f2f4', muted: '#9a9aa4', accent: '#d884b0' },
  },
  {
    id: 'catppuccin',
    name: 'Catppuccin',
    subtitle: 'Latte / Mocha suave',
    preview: ['#eff1f5', '#ffffff', '#8839ef'],
    light: { bg: '#eff1f5', surface: '#ffffff', sidebar: '#e6e9ef', fg: '#4c4f69', muted: '#6c6f85', accent: '#7287fd' },
    dark: { bg: '#1e1e2e', surface: '#28283d', sidebar: '#181825', fg: '#cdd6f4', muted: '#a6adc8', accent: '#89b4fa' },
  },
  {
    id: 'rose-pine',
    name: 'Rosé Pine',
    subtitle: 'Tons quentes acolhedores',
    preview: ['#faf4ed', '#fffaf3', '#d7827e'],
    light: { bg: '#faf4ed', surface: '#fffaf3', sidebar: '#f2e9e1', fg: '#575279', muted: '#797593', accent: '#907aa9' },
    dark: { bg: '#191724', surface: '#232136', sidebar: '#1f1d2e', fg: '#e0def4', muted: '#908caa', accent: '#c4a7e7' },
  },
  {
    id: 'nord',
    name: 'Nord',
    subtitle: 'Frio escandinavo sem cansaço',
    preview: ['#eceff4', '#ffffff', '#5e81ac'],
    light: { bg: '#eceff4', surface: '#ffffff', sidebar: '#e5e9f0', fg: '#2e3440', muted: '#4c566a', accent: '#5e81ac' },
    dark: { bg: '#242933', surface: '#2e3440', sidebar: '#1f242d', fg: '#eceff4', muted: '#aeb8c9', accent: '#88c0d0' },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    subtitle: 'Alto contraste noturno',
    preview: ['#f8f8f2', '#282a36', '#bd93f9'],
    light: { bg: '#f6f6f0', surface: '#ffffff', sidebar: '#efefea', fg: '#282a36', muted: '#6272a4', accent: '#6272a4' },
    dark: { bg: '#1e1f29', surface: '#282a36', sidebar: '#191a21', fg: '#f8f8f2', muted: '#9ea8c7', accent: '#bd93f9' },
  },
  {
    id: 'solarized',
    name: 'Solarized',
    subtitle: 'Leitura prolongada clássica',
    preview: ['#fdf6e3', '#002b36', '#268bd2'],
    light: { bg: '#fdf6e3', surface: '#fffdf7', sidebar: '#eee8d5', fg: '#073642', muted: '#586e75', accent: '#268bd2' },
    dark: { bg: '#00212b', surface: '#073642', sidebar: '#001b24', fg: '#eee8d5', muted: '#93a1a1', accent: '#2aa198' },
  },
  {
    id: 'mochi',
    name: 'Mochi Minimal',
    subtitle: 'Minimalismo puro',
    preview: ['#fafafa', '#18181b', '#3f3f46'],
    light: { bg: '#f7f7f8', surface: '#ffffff', sidebar: '#f4f4f5', fg: '#18181b', muted: '#71717a', accent: '#2563eb' },
    dark: { bg: '#111215', surface: '#1a1b20', sidebar: '#141519', fg: '#f4f4f5', muted: '#a1a1aa', accent: '#60a5fa' },
  },
];

export const DEFAULT_ANKI_DESIGN_CONFIG = {
  presetId: 'farolingo',
  layoutMode: 'classic', // 'classic' | 'onigiri'
  reviewerCardWidth: 'medium', // 'narrow' | 'medium' | 'wide' | 'full'
  reviewerFontSize: 'medium', // 'small' | 'medium' | 'large' | 'x-large'
  clickToReveal: true,
  mobileGestures: true,
  heatmapPalette: 'emerald', // 'emerald' | 'accent' | 'violet' | 'amber' | 'rose'
  onigiriGreeting: '',
  onigiriQuoteText: 'Às vezes tudo que a vida pede de você é coragem',
  onigiriQuoteAuthor: 'Guimarães Rosa',
  onigiriWeatherCity: 'São Paulo',
  wallpaperDataUri: '',
  customPalette: null, // quando um tema Onigiri / Anki JSON é importado
  customCss: '',
  reviewerScripts: [],
  installedAddons: [],
};

/**
 * Converte um JSON do Onigiri (`config.json`, `things_theme` ou `theme.json`)
 * ou Anki Re-design / Beautify-Anki em uma configuração válida do Farolingo.
 */
export function adaptAnkiThemeJson(rawObj, fallbackName = 'Tema Importado do Anki') {
  if (!rawObj || typeof rawObj !== 'object') {
    throw new Error('JSON de tema inválido.');
  }

  const root = rawObj.config && typeof rawObj.config === 'object' ? rawObj.config : rawObj;
  const things = root.things_theme && typeof root.things_theme === 'object' ? root.things_theme : root;
  const colors = root.colors && typeof root.colors === 'object' ? root.colors : {};

  // 1) Formato Onigiri 2.0 (`colors.light` / `colors.dark` + `things_theme`)
  const oniLight = colors.light && typeof colors.light === 'object' ? colors.light : {};
  const oniDark = colors.dark && typeof colors.dark === 'object' ? colors.dark : {};

  // 2) Formato Anki Re-design (`colors.LIGHT` / `colors.DARK` ou chaves em maiúsculas)
  const redesignLight = colors.LIGHT || colors;
  const redesignDark = colors.DARK || colors;

  const sharedAccent =
    normalizeHexColor(things.accent) ||
    normalizeHexColor(oniLight['--accent-color']) ||
    normalizeHexColor(oniDark['--accent-color']) ||
    normalizeHexColor(redesignLight?.ACCENT_CARD) ||
    '#0077c8';

  const lightPalette = {
    bg:
      normalizeHexColor(things.background_light) ||
      normalizeHexColor(oniLight['--bg']) ||
      normalizeHexColor(redesignLight?.BACKGROUND_MAIN_WINDOW) ||
      '#f6f3ec',
    surface:
      normalizeHexColor(oniLight['--canvas-inset']) ||
      normalizeHexColor(redesignLight?.FRAME_BG) ||
      '#ffffff',
    sidebar:
      normalizeHexColor(things.sidebar_background_light) ||
      normalizeHexColor(oniLight['--canvas-inset']) ||
      '#fbf9f5',
    fg:
      normalizeHexColor(oniLight['--fg']) ||
      normalizeHexColor(redesignLight?.TEXT_FG) ||
      '#212121',
    muted: normalizeHexColor(oniLight['--fg-subtle']) || '#757575',
    accent: normalizeHexColor(oniLight['--accent-color']) || sharedAccent,
  };

  const darkPalette = {
    bg:
      normalizeHexColor(things.background_dark) ||
      normalizeHexColor(oniDark['--bg']) ||
      normalizeHexColor(redesignDark?.BACKGROUND_MAIN_WINDOW) ||
      '#171717',
    surface:
      normalizeHexColor(oniDark['--canvas-inset']) ||
      normalizeHexColor(redesignDark?.FRAME_BG) ||
      '#242424',
    sidebar:
      normalizeHexColor(things.sidebar_background_dark) ||
      normalizeHexColor(oniDark['--canvas-inset']) ||
      '#1d1d1d',
    fg:
      normalizeHexColor(oniDark['--fg']) ||
      normalizeHexColor(redesignDark?.TEXT_FG) ||
      '#e5e5e5',
    muted: normalizeHexColor(oniDark['--fg-subtle']) || '#9e9e9e',
    accent: normalizeHexColor(oniDark['--accent-color']) || sharedAccent,
  };

  const validWidths = ['narrow', 'medium', 'wide', 'full'];
  const validSizes = ['small', 'medium', 'large', 'x-large'];

  const themePreference =
    things.theme === 'dark' || root.onigiriThemeMode === 'dark'
      ? 'dark'
      : things.theme === 'light' || root.onigiriThemeMode === 'light'
        ? 'light'
        : null;

  const looksLikeOnigiri = Boolean(
    rawObj.things_theme ||
      root.things_theme ||
      root.onigiriThemeMode ||
      /onigiri/i.test(String(root.name || root.themeName || fallbackName)),
  );

  return {
    name: String(root.name || root.themeName || fallbackName).trim(),
    themePreference,
    patch: {
      presetId: 'custom',
      ...(looksLikeOnigiri ? { layoutMode: 'onigiri' } : {}),
      ...(root.quote || things.quote ? { onigiriQuoteText: String(root.quote || things.quote) } : {}),
      customPalette: {
        id: 'custom',
        name: String(root.name || root.themeName || fallbackName).trim(),
        subtitle: 'Tema adaptado do Anki / Onigiri',
        preview: [lightPalette.bg, darkPalette.bg, sharedAccent],
        light: lightPalette,
        dark: darkPalette,
      },
      reviewerCardWidth: validWidths.includes(things.reviewer_card_width)
        ? things.reviewer_card_width
        : 'medium',
      reviewerFontSize: validSizes.includes(things.reviewer_font_size)
        ? things.reviewer_font_size
        : 'medium',
      clickToReveal:
        things.click_to_reveal !== undefined ? Boolean(things.click_to_reveal) : true,
      heatmapPalette: String(things.heatmap_palette || 'accent'),
    },
  };
}

/**
 * Importa um arquivo `.ankiaddon`, `.zip`, `.json`, `.css` ou `.js` do Anki/GitHub
 * e retorna as adaptações prontas para aplicar no Farolingo.
 */
export async function importAnkiAddonOrThemeBuffer(bytesOrText, filename = 'addon.ankiaddon') {
  const lower = String(filename || '').toLowerCase();

  // 1) Folha de estilo CSS direta
  if (lower.endsWith('.css')) {
    const cssText =
      typeof bytesOrText === 'string' ? bytesOrText : new TextDecoder().decode(bytesOrText);
    return {
      addonName: filename.replace(/\.css$/i, ''),
      kind: 'css',
      summary: 'Estilo CSS de cartões/interface aplicado.',
      css: cssText,
      scripts: [],
      themeAdapted: null,
    };
  }

  // 2) Script JS de revisão do Anki
  if (lower.endsWith('.js')) {
    const jsText =
      typeof bytesOrText === 'string' ? bytesOrText : new TextDecoder().decode(bytesOrText);
    return {
      addonName: filename.replace(/\.js$/i, ''),
      kind: 'reviewer_script',
      summary: 'Extensão JavaScript de revisão conectada ao leitor de cartões.',
      css: '',
      scripts: [{ name: filename, code: jsText }],
      themeAdapted: null,
    };
  }

  // 3) Tema JSON direto (Onigiri / Anki Re-design / Beautify-Anki)
  if (lower.endsWith('.json')) {
    const txt =
      typeof bytesOrText === 'string' ? bytesOrText : new TextDecoder().decode(bytesOrText);
    const parsed = JSON.parse(txt);
    const adapted = adaptAnkiThemeJson(parsed, filename.replace(/\.json$/i, ''));
    return {
      addonName: adapted.name,
      kind: 'theme_json',
      summary: `Paleta e preferências visuais "${adapted.name}" aplicadas.`,
      css: '',
      scripts: [],
      themeAdapted: adapted,
    };
  }

  // 4) Pacote `.ankiaddon` ou `.zip` (ex.: Onigiri do GitHub / AnkiWeb)
  if (lower.endsWith('.ankiaddon') || lower.endsWith('.zip')) {
    const JSZip = getJSZip();
    if (!JSZip) throw new Error('Leitor de pacotes .ankiaddon indisponível.');
    const zip = await JSZip.loadAsync(bytesOrText);

    let addonName = filename.replace(/\.(ankiaddon|zip)$/i, '');
    const manifestEntry = zip.file('manifest.json') || zip.file(/\/manifest\.json$/i)[0];
    if (manifestEntry) {
      try {
        const mf = JSON.parse(await manifestEntry.async('string'));
        if (mf.name) addonName = String(mf.name);
      } catch {}
    }

    // Procura `things_theme/config.json`, `config.json` ou arquivos de tema JSON
    const configCandidates = [
      zip.file('things_theme/config.json'),
      zip.file('config.json'),
      ...zip.file(/(?:theme|config|palette)[^/]*\.json$/i),
    ].filter(Boolean);

    let themeAdapted = null;
    for (const entry of configCandidates) {
      try {
        const obj = JSON.parse(await entry.async('string'));
        if (
          obj &&
          (obj.colors || obj.things_theme || obj.accent || obj.onigiriThemeMode || obj.LIGHT)
        ) {
          themeAdapted = adaptAnkiThemeJson(obj, addonName);
          break;
        }
      } catch {}
    }

    // Coleta CSS web de cartões/reviewer (ignorando estilos internos pesados de janelas Qt)
    const cssFiles = zip
      .file(/web\/[^/]+\.css$/i)
      .slice(0, 4);
    const cssParts = [];
    for (const cf of cssFiles) {
      const rawCss = await cf.async('string');
      if (rawCss.length <= 60_000 && /\.card\b|\.cloze\b|--accent/i.test(rawCss)) {
        cssParts.push(`/* ${cf.name} */\n${rawCss}`);
      }
    }

    // Coleta scripts leves de reviewer web (`pycmd` / `onShownHook` / `onUpdateHook`)
    const jsFiles = zip.file(/web\/[^/]+\.js$/i).slice(0, 3);
    const scripts = [];
    for (const jf of jsFiles) {
      const rawJs = await jf.async('string');
      if (rawJs.length <= 50_000 && /onShownHook|onUpdateHook|pycmd/i.test(rawJs)) {
        scripts.push({ name: jf.name, code: rawJs });
      }
    }

    // Coleta eventual imagem de papel de parede embutida no mod/tema
    let wallpaperDataUri = '';
    const bgFiles = zip
      .file(/(?:background|wallpaper|bg)[^/]*\.(?:png|jpg|jpeg|webp)$/i)
      .slice(0, 1);
    if (bgFiles[0]) {
      try {
        const b64 = await bgFiles[0].async('base64');
        const ext = bgFiles[0].name.split('.').pop().toLowerCase();
        const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
        if (b64.length < 3_000_000) {
          wallpaperDataUri = `data:${mime};base64,${b64}`;
        }
      } catch {}
    }

    const isOnigiriMod = /onigiri/i.test(addonName) || Boolean(themeAdapted?.patch?.layoutMode === 'onigiri');
    if (isOnigiriMod && !themeAdapted) {
      themeAdapted = {
        name: addonName,
        themePreference: 'dark',
        patch: { presetId: 'onigiri-bento', layoutMode: 'onigiri' },
      };
    }

    const partsDesc = [];
    if (themeAdapted) partsDesc.push('cores e layout visual adaptados');
    if (wallpaperDataUri) partsDesc.push('papel de parede aplicado');
    if (cssParts.length > 0) partsDesc.push(`${cssParts.length} folha(s) CSS`);
    if (scripts.length > 0) partsDesc.push(`${scripts.length} script(s) de cartão`);
    if (partsDesc.length === 0) {
      partsDesc.push('pacote registrado (extensão Python desktop convertida para modo visual seguro)');
    }

    return {
      addonName,
      kind: 'ankiaddon',
      summary: `${addonName}: ${partsDesc.join(', ')}.`,
      css: cssParts.join('\n\n'),
      scripts,
      wallpaperDataUri,
      themeAdapted,
    };
  }

  throw new Error('Envie um arquivo .ankiaddon, .zip, .json, .css ou .js.');
}

/**
 * Renderiza um template original de Note Type do Anki (`qfmt` / `afmt` + CSS `.card`),
 * suportando `{{Campo}}`, `{{FrontSide}}`, `{{cloze:Campo}}`, `{{#Campo}}...{{/Campo}}` e `{{^Campo}}...{{/Campo}}`.
 */
export function renderAnkiCardTemplate({
  qfmt = '{{Front}}',
  afmt = '{{FrontSide}}<hr id=answer>{{Back}}',
  fields = {},
  side = 'front',
  ord = 0,
}) {
  const clozeIndex = Number(ord || 0) + 1;

  function evalConditionals(tpl) {
    let out = String(tpl || '');
    out = out.replace(/\{\{#([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, key, inner) => {
      const val = String(fields[key.trim()] || '').trim();
      return val ? inner : '';
    });
    out = out.replace(/\{\{\^([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, key, inner) => {
      const val = String(fields[key.trim()] || '').trim();
      return !val ? inner : '';
    });
    return out;
  }

  function replaceTokens(tpl, currentSide, renderedFrontHtml = '') {
    return evalConditionals(tpl).replace(/\{\{([^}]+)\}\}/g, (_, rawToken) => {
      const token = rawToken.trim();
      if (token === 'FrontSide') return renderedFrontHtml;

      if (token.startsWith('cloze:')) {
        const fName = token.slice(6).trim();
        const rawVal = String(fields[fName] || '');
        return rawVal.replace(
          /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g,
          (__, numStr, ans, hint) => {
            const isTarget = Number(numStr) === clozeIndex;
            if (!isTarget) return ans;
            return currentSide === 'front'
              ? `<span class="cloze">[${hint || '...'}]</span>`
              : `<span class="cloze">${ans}</span>`;
          },
        );
      }

      if (token.startsWith('type:')) {
        const fName = token.slice(5).trim();
        return currentSide === 'front'
          ? `<input type="text" class="anki-type-input" placeholder="Digite sua resposta..." />`
          : `<strong>${fields[fName] || ''}</strong>`;
      }

      const cleanField = token.includes(':') ? token.split(':').pop().trim() : token;
      return fields[cleanField] ?? '';
    });
  }

  const frontHtml = replaceTokens(qfmt, 'front', '');
  if (side === 'front') return frontHtml;
  return replaceTokens(afmt, 'back', frontHtml);
}

/**
 * Gera o HTML completo para rodar um cartão/extensão Anki no `HtmlSandboxRunner`
 * com suporte à API Webview do Anki (`window.pycmd`, `onShownHook`, `onUpdateHook`).
 */
export function buildAnkiWebviewDocument({
  qfmt,
  afmt,
  css = '',
  fields = {},
  ord = 0,
  isDark = false,
  extraScripts = [],
}) {
  const frontBody = renderAnkiCardTemplate({ qfmt, afmt, fields, side: 'front', ord });
  const backBody = renderAnkiCardTemplate({ qfmt, afmt, fields, side: 'back', ord });

  const addonJs = (extraScripts || [])
    .map((s) => `try {\n${s.code || ''}\n} catch (e) { console.warn(e); }`)
    .join('\n');

  return `
<style>
  .card { font-family: system-ui, -apple-system, sans-serif; font-size: 18px; line-height: 1.6; color: ${isDark ? '#e5e7eb' : '#0f172a'}; background: transparent; padding: 8px; }
  .cloze { font-weight: 800; color: #4f46e5; background: rgba(79,70,229,0.1); padding: 1px 6px; border-radius: 6px; }
  .nightMode .cloze { color: #93c5fd; background: rgba(147,197,253,0.16); }
  .anki-reveal-btn { margin-top: 14px; padding: 10px 18px; border-radius: 12px; border: 1px solid #cbd5e1; background: #4f46e5; color: #fff; font-weight: 700; cursor: pointer; }
  ${css || ''}
</style>
<div id="qa" class="card ${isDark ? 'nightMode night_mode' : ''}">
  <div id="anki-front-stage">${frontBody}</div>
  <div id="anki-back-stage" style="display:none">${backBody}</div>
  <div id="anki-controls">
    <button type="button" class="anki-reveal-btn" onclick="window.pycmd('ans')">Mostrar resposta</button>
  </div>
</div>
<script>
  window.ankiPlatform = "desktop";
  window.onUpdateHook = window.onUpdateHook || [];
  window.onShownHook = window.onShownHook || [];
  window.pycmd = function(cmd) {
    if (cmd === "ans") {
      document.getElementById("anki-front-stage").style.display = "none";
      document.getElementById("anki-back-stage").style.display = "block";
      document.getElementById("anki-controls").innerHTML =
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">' +
        '<button type="button" onclick="window.pycmd(\\'ease1\\')" style="padding:8px 14px;border-radius:10px;background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;font-weight:700;cursor:pointer">Errei</button>' +
        '<button type="button" onclick="window.pycmd(\\'ease3\\')" style="padding:8px 14px;border-radius:10px;background:#dcfce7;color:#166534;border:1px solid #86efac;font-weight:700;cursor:pointer">Lembrei</button>' +
        '</div>';
      (window.onUpdateHook || []).forEach(function(fn){ try { fn(); } catch(e){} });
      (window.onShownHook || []).forEach(function(fn){ try { fn(); } catch(e){} });
    } else if (/^ease[1-4]$/.test(cmd)) {
      var rating = Number(cmd.slice(4));
      if (window.FarolingoCard && window.FarolingoCard.complete) {
        window.FarolingoCard.complete({ correct: rating >= 2, score: rating >= 3 ? 100 : rating === 2 ? 75 : 25 });
      }
    }
  };
  ${addonJs}
  (window.onUpdateHook || []).forEach(function(fn){ try { fn(); } catch(e){} });
  (window.onShownHook || []).forEach(function(fn){ try { fn(); } catch(e){} });
</script>`;
}

registerOnAG({
  ANKI_THEME_PRESETS,
  DEFAULT_ANKI_DESIGN_CONFIG,
  adaptAnkiThemeJson,
  buildAnkiWebviewDocument,
  importAnkiAddonOrThemeBuffer,
  normalizeHexColor,
  renderAnkiCardTemplate,
});
