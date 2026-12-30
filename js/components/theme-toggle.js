import { React, jsx, registerOnAG } from '../env.js';
import { themeService } from '../services/theme.js';

const { useEffect, useState } = React;
const svgProps = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
};

const SunIcon = () => jsx`<svg ...${svgProps}>
  <circle cx="12" cy="12" r="4" />
  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
</svg>`;

const MoonIcon = () => jsx`<svg ...${svgProps}>
  <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
</svg>`;

/** Ícone de contraste para o tema preto OLED (meio círculo preenchido). */
const OledIcon = () => jsx`<svg ...${svgProps}>
  <circle cx="12" cy="12" r="9" />
  <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none" />
</svg>`;

const NEXT_PREFERENCE = { light: 'dark', dark: 'oled', oled: 'light' };
const LABELS = {
  light: { title: 'Tema: claro. Clique para tema escuro', label: 'Ativar tema escuro' },
  dark: { title: 'Tema: escuro. Clique para preto OLED', label: 'Ativar tema preto OLED' },
  oled: { title: 'Tema: preto OLED. Clique para tema claro', label: 'Ativar tema claro' },
};

/** Alterna entre tema claro, escuro e preto OLED (a escolha fica salva neste aparelho). */
function ThemeToggle({ className = '' }) {
  const [theme, setTheme] = useState(() => themeService.resolve(themeService.getPreference()));

  useEffect(() => themeService.subscribe((s) => setTheme(s.theme)), []);

  const labels = LABELS[theme] || LABELS.light;
  const Icon = theme === 'oled' ? OledIcon : theme === 'dark' ? SunIcon : MoonIcon;
  return jsx`<button
    type="button"
    onClick=${() => themeService.setPreference(NEXT_PREFERENCE[theme] || 'dark')}
    title=${labels.title}
    aria-label=${labels.label}
    data-theme=${theme}
    className=${`ag-icon-btn ${className}`}>
    <${Icon} />
  </button>`;
}

export { ThemeToggle };
registerOnAG({ ThemeToggle });
