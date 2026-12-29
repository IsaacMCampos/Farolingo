/**
 * ============================================================================
 * FAROLINGO — Emblema e Seletor de Emoji / Imagem Própria para Baralhos e Pastas
 * Arquivo: js/components/deck-icon-picker-modal.js
 * ============================================================================
 *
 * Permite clicar diretamente no ícone de qualquer baralho ou pasta/subpasta
 * para escolher um emoji (por categoria ou digitando qualquer emoji do sistema)
 * OU enviar/colar (Ctrl+V) uma imagem própria do computador ou celular.
 */

import { Icons, React, jsx, registerOnAG } from '../env.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import {
  formatFolderBreadcrumb,
  getDeckLeafName,
  getDeckParentFolder,
  normalizeFolderPath,
} from '../utils/deck-tree.js';
import { fileToCompactImageDataUri } from '../utils/image.js';
import { ModalPortal } from './modal-portal.js';

const { useEffect, useState } = React;
const { Check, Folder, FolderOpen, ImagePlus, Pencil, RotateCcw, Upload, X } = Icons;

const EMOJI_GROUPS = [
  {
    label: 'Exatas & Tecnologia',
    items: ['🧮', '📐', '📏', '📊', '📈', '⚡', '🔭', '💻', '🤖', '⚙️', '🧲', '🛰️'],
  },
  {
    label: 'Química, Biologia & Saúde',
    items: ['🧪', '⚗️', '🧬', '🦠', '🔬', '🧠', '❤️', '🩺', '🌿', '🦴', '💊', '🌊'],
  },
  {
    label: 'Humanas, Direito & Idiomas',
    items: ['🏛️', '🌍', '🗺️', '📜', '⚖️', '📖', '✍️', '🗣️', '🎭', '🎵', '📰', '🧭'],
  },
  {
    label: 'Pastas, Provas & Favoritos',
    items: ['📚', '📘', '📁', '📂', '🎯', '🏆', '🔥', '💡', '⭐', '🎓', '🧩', '🎨'],
  },
];

const COLOR_SWATCHES = [
  '#6366f1',
  '#4f46e5',
  '#eab308',
  '#10b981',
  '#0ea5e9',
  '#ef4444',
  '#8b5cf6',
  '#ec4899',
  '#f97316',
  '#1e293b',
];

/**
 * Mapeamento de emojis Unicode 13–16 que falham em fontes antigas do Windows 10 (`Segoe UI Emoji`),
 * evitando que apareça o retângulo vazio `▯` (como `🟰` em "05 Paridade").
 */
const NEWER_EMOJI_FALLBACKS = {
  '🟰': '⚖️',
  '🪞': '🔷',
  '🫧': '💧',
  '🪪': '🗂️',
  '🪫': '🔋',
  '🪃': '🔄',
  '🪜': '📈',
  '🪝': '⚓',
  '🪛': '🔧',
  '🪚': '🔧',
  '🪨': '⛰️',
  '🪵': '🌲',
  '🪶': '🕊️',
  '🪴': '🌿',
  '🫐': '🍇',
  '🫒': '🌿',
  '🫗': '🧪',
  '🫙': '🧪',
  '🫘': '🌱',
  '🪸': '🌊',
  '🪷': '🌸',
  '🪹': '🌿',
  '🪺': '🌿',
  '🛝': '🎯',
  '🛞': '⚙️',
  '🛟': '🎯',
  '🪬': '✨',
  '🪩': '✨',
  '🩻': '🦴',
  '🩼': '🩺',
  '🩵': '💙',
  '🩷': '💖',
  '🩶': '🤍',
  '🪼': '🌊',
  '🪾': '🌿',
  '🫨': '⚡',
  '🫀': '❤️',
  '🫁': '💨',
};

const _emojiSupportCache = new Map();
let _tofuSignature = null;

function getGlyphPixelSignature(ctx, text) {
  ctx.clearRect(0, 0, 20, 20);
  ctx.fillStyle = '#000000';
  ctx.font = '15px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText(text, 1, 1);
  const data = ctx.getImageData(0, 0, 20, 20).data;
  let nonEmpty = 0;
  let hash = 2166136261;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a > 16) {
      nonEmpty++;
      hash ^= ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2] | (a << 24)) >>> 0;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  }
  return nonEmpty === 0 ? 'EMPTY' : `${nonEmpty}:${hash}`;
}

function canSystemRenderEmoji(glyph) {
  if (!glyph || typeof document === 'undefined') return true;
  if (_emojiSupportCache.has(glyph)) return _emojiSupportCache.get(glyph);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 20;
    canvas.height = 20;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return true;
    if (_tofuSignature === null) {
      _tofuSignature = getGlyphPixelSignature(ctx, '\uFFFF');
    }
    const sig = getGlyphPixelSignature(ctx, glyph);
    const ok = sig !== 'EMPTY' && sig !== _tofuSignature;
    _emojiSupportCache.set(glyph, ok);
    return ok;
  } catch {
    return true;
  }
}

/** Garante que nenhum emoji incompatível com a fonte do sistema exiba `▯` (tofu). */
export function sanitizeSupportedEmoji(icon = '', fallback = '📚') {
  const s = String(icon || '').trim();
  if (!s) return fallback;
  if (s === '▯' || s === '□' || s === '\uFFFD') return fallback;
  if (NEWER_EMOJI_FALLBACKS[s] && !canSystemRenderEmoji(s)) {
    return NEWER_EMOJI_FALLBACKS[s];
  }
  if (!canSystemRenderEmoji(s)) {
    return NEWER_EMOJI_FALLBACKS[s] || fallback;
  }
  return s;
}

export function isCustomImageIcon(icon = '') {
  const s = String(icon || '').trim();
  if (!s) return false;
  return (
    s.startsWith('data:image/') ||
    s.startsWith('https://') ||
    s.startsWith('http://') ||
    s.startsWith('blob:') ||
    s.startsWith('/media/')
  );
}

/** Retorna ícone seguro em texto puro para elementos nativos `<option>`. */
export function formatSelectDeckIcon(icon = '', fallback = '📚') {
  if (isCustomImageIcon(icon)) return '🖼️';
  return sanitizeSupportedEmoji(icon, fallback);
}

/** Renderiza mini-ícone inline (imagem própria arredondada ou emoji sem fundo preto). */
export function renderInlineDeckIcon(icon = '', fallback = '📚') {
  if (isCustomImageIcon(icon)) {
    return jsx`<img
      src=${icon}
      alt=""
      className="w-4 h-4 rounded object-cover inline-block align-middle shrink-0" />`;
  }
  return jsx`<span className="ag-emoji-glyph">${sanitizeSupportedEmoji(icon, fallback)}</span>`;
}

/**
 * Renderiza o ícone de um baralho ou pasta (emoji sem fundo preto, ícone de pasta ou imagem própria).
 * Se `onClick` for fornecido, torna o emblema clicável com indicador sutil de edição no hover.
 */
export function DeckIconBadge({
  icon = '',
  color = '#6366f1',
  iconFit = 'cover',
  isFolder = false,
  isCollapsed = false,
  size = 'md',
  onClick = null,
  title = 'Clique para trocar emoji ou enviar imagem própria',
}) {
  const hasImg = isCustomImageIcon(icon);
  const cleanEmoji = !hasImg ? String(icon || '').trim() : '';
  const sizeCls =
    size === 'lg'
      ? 'w-14 h-14 rounded-2xl text-2xl'
      : size === 'md-lg'
        ? 'w-12 h-12 rounded-xl text-2xl'
        : size === 'sm-md'
          ? 'w-9 h-9 rounded-lg text-base'
          : size === 'sm'
            ? 'w-6 h-6 rounded-md text-xs'
            : 'w-11 h-11 rounded-xl text-xl';
  const folderIconCls = size === 'sm' ? 'w-3.5 h-3.5' : size === 'sm-md' ? 'w-4 h-4' : 'w-5 h-5';

  const content = hasImg
    ? jsx`<img
        src=${icon}
        alt=""
        className=${
          iconFit === 'contain'
            ? 'w-full h-full object-contain p-1.5 select-none'
            : 'w-full h-full object-cover select-none'
        } />`
    : isFolder && !cleanEmoji
      ? isCollapsed
        ? jsx`<${Folder} className=${folderIconCls} />`
        : jsx`<${FolderOpen} className=${folderIconCls} />`
      : jsx`<span className="ag-emoji-glyph select-none">${sanitizeSupportedEmoji(cleanEmoji, isFolder ? '📁' : '📚')}</span>`;

  const bgStyle = {
    backgroundColor: color || (isFolder ? '#4f46e5' : '#6366f1'),
  };

  if (!onClick) {
    return jsx`<div
      className=${`ag-deck-icon-badge ${sizeCls} shrink-0 text-white`}
      style=${bgStyle}>
      ${content}
    </div>`;
  }

  return jsx`<button
    type="button"
    onClick=${(e) => {
      e.stopPropagation();
      onClick(e);
    }}
    title=${title}
    className=${`ag-deck-icon-badge ag-deck-icon-clickable ${sizeCls} shrink-0 text-white cursor-pointer`}
    style=${bgStyle}>
    ${content}
    <span className="ag-deck-icon-edit-dot" aria-hidden="true">
      <${Pencil} className="w-2.5 h-2.5" />
    </span>
  </button>`;
}

/**
 * Modal para escolher Emoji ou enviar/colar Imagem Própria para baralho ou pasta.
 *
 * `target`:
 *   - `{ scope: 'deck', deckId, title, icon, color, iconFit }`
 *   - `{ scope: 'folder', folderPath, title, icon, color, iconFit }`
 */
export function DeckIconPickerModal({ target, onClose, onSaved, onSelectInline = null }) {
  const isFolder = target?.scope === 'folder';
  const initialHasImg = isCustomImageIcon(target?.icon);
  const fullTargetPath = normalizeFolderPath(target?.title || target?.folderPath || '');
  const parentFolder = getDeckParentFolder(fullTargetPath);

  const [nameValue, setNameValue] = useState(() =>
    getDeckLeafName(fullTargetPath || (isFolder ? 'Pasta' : 'Baralho')),
  );
  const [tab, setTab] = useState(initialHasImg ? 'image' : 'emoji');
  const [iconValue, setIconValue] = useState(() => String(target?.icon || ''));
  const [colorValue, setColorValue] = useState(
    () => target?.color || (isFolder ? '#4f46e5' : '#6366f1'),
  );
  const [iconFit, setIconFit] = useState(() =>
    target?.iconFit === 'contain' ? 'contain' : 'cover',
  );
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  async function handleImageFile(file) {
    if (!file) return;
    if (!file.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|svg)$/i.test(file.name || '')) {
      setErrorMsg('Selecione um arquivo de imagem válido (PNG, JPG, WebP, GIF ou SVG).');
      return;
    }
    setErrorMsg('');
    setUploading(true);
    try {
      const compactUri = await fileToCompactImageDataUri(file, 256);
      if (compactUri) {
        setIconValue(compactUri);
        setTab('image');
      }
    } catch {
      setErrorMsg('Não foi possível processar esta imagem.');
    } finally {
      setUploading(false);
    }
  }

  // Suporta Ctrl+V direto na janela do seletor para colar prints/imagens da área de transferência!
  useEffect(() => {
    function onPaste(e) {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            handleImageFile(file);
            return;
          }
        }
      }
    }
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  async function handleSave(e, { reset = false } = {}) {
    e?.preventDefault();
    if (saving) return;

    const finalIcon = reset ? '' : String(iconValue || '').trim() || (isFolder ? '' : '📚');
    const finalColor = reset ? (isFolder ? '#4f46e5' : '#6366f1') : colorValue || '#6366f1';
    const finalFit = reset ? 'cover' : iconFit;

    if (onSelectInline) {
      onSelectInline({
        icon: finalIcon || (isFolder ? '📁' : '📚'),
        color: finalColor,
        icon_fit: finalFit,
      });
      onClose?.();
      return;
    }

    const cleanLeafName = normalizeFolderPath(String(nameValue || '').replace(/::+/g, ' - '));
    if (!reset && !cleanLeafName) {
      setErrorMsg(`Digite um nome válido ${isFolder ? 'para a pasta' : 'para o baralho'}.`);
      return;
    }

    setSaving(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/decks/icon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: isFolder ? 'folder' : 'deck',
          deckId: target?.deckId || null,
          folderPath: target?.folderPath || '',
          newLeafName: cleanLeafName || undefined,
          icon: finalIcon,
          color: finalColor,
          icon_fit: finalFit,
          reset,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || 'Não foi possível salvar as alterações.');
      }
      scheduleBackgroundCloudPush('deck-icon');
      await onSaved?.(json);
      onClose?.();
    } catch (err) {
      setErrorMsg(err.message || 'Erro ao salvar alterações.');
    } finally {
      setSaving(false);
    }
  }

  const livePath = !onSelectInline
    ? parentFolder
      ? `${parentFolder}::${nameValue.trim() || '...'}`
      : nameValue.trim() || '...'
    : target?.title || target?.folderPath || 'Baralho';
  const displayTitle = formatFolderBreadcrumb(livePath);
  const currentIsImage = isCustomImageIcon(iconValue);

  return jsx`<${ModalPortal} onClose=${onClose}>
    <form
      onSubmit=${(e) => handleSave(e)}
      className="ag-modal ag-modal-dialog max-w-lg p-6 space-y-4 overflow-y-auto animate-pop">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3.5 min-w-0">
          <${DeckIconBadge}
            icon=${iconValue}
            color=${colorValue}
            iconFit=${iconFit}
            isFolder=${isFolder}
            size="lg" />
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-slate-900">
              ${
                onSelectInline
                  ? `Personalizar ícone ${isFolder ? 'da pasta' : 'do baralho'}`
                  : `Personalizar ${isFolder ? 'pasta' : 'baralho'}`
              }
            </h2>
            <p className="text-xs font-medium text-slate-500 truncate">${displayTitle}</p>
          </div>
        </div>
        <button
          type="button"
          onClick=${onClose}
          className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 cursor-pointer shrink-0">
          <${X} className="w-5 h-5" />
        </button>
      </div>

      ${
        !onSelectInline &&
        jsx`<div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
              <${Pencil} className="w-3.5 h-3.5 text-indigo-600" />
              Nome ${isFolder ? 'da pasta' : 'do baralho'}
            </label>
            ${
              parentFolder &&
              jsx`<span className="text-[11px] text-slate-400 truncate max-w-xs">
                Dentro de: ${formatFolderBreadcrumb(parentFolder)}
              </span>`
            }
          </div>
          <input
            type="text"
            required
            autoFocus=${Boolean(target?.focusName)}
            value=${nameValue}
            onChange=${(e) => setNameValue(e.target.value)}
            placeholder=${isFolder ? 'Ex.: Matemática' : 'Ex.: Funções Afim'}
            className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm font-semibold text-slate-900" />
        </div>`
      }

      <div className="flex gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200 text-xs font-semibold">
        <button
          type="button"
          onClick=${() => setTab('emoji')}
          className=${`flex-1 py-2 px-3 rounded-lg cursor-pointer transition ${
            tab === 'emoji'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}>
          Escolher Emoji
        </button>
        <button
          type="button"
          onClick=${() => setTab('image')}
          className=${`flex-1 py-2 px-3 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer transition ${
            tab === 'image'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}>
          <${ImagePlus} className="w-3.5 h-3.5" />
          Enviar Imagem Própria
        </button>
      </div>

      ${
        tab === 'emoji' &&
        jsx`<div className="space-y-3">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value=${currentIsImage ? '' : iconValue}
              onChange=${(e) => setIconValue(Array.from(e.target.value).slice(0, 3).join(''))}
              placeholder="Digite ou cole qualquer emoji (ex.: 🧮, 📐, 🚀)..."
              className="flex-1 px-3.5 py-2 rounded-xl border border-slate-300 text-sm" />
          </div>

          <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
            ${EMOJI_GROUPS.map(
              (group) => jsx`<div key=${group.label} className="space-y-1.5">
                <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                  ${group.label}
                </div>
                <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5">
                  ${group.items.map((em) => {
                    const safeEm = sanitizeSupportedEmoji(em);
                    const active = !currentIsImage && (iconValue === em || iconValue === safeEm);
                    return jsx`<button
                      key=${em}
                      type="button"
                      onClick=${() => setIconValue(safeEm)}
                      className=${`h-9 rounded-lg flex items-center justify-center text-lg cursor-pointer border transition ${
                        active
                          ? 'bg-indigo-50 border-indigo-500 ring-2 ring-indigo-300'
                          : 'bg-slate-50 hover:bg-slate-100 border-slate-200'
                      }`}>
                      <span className="ag-emoji-glyph">${safeEm}</span>
                    </button>`;
                  })}
                </div>
              </div>`,
            )}
          </div>
        </div>`
      }

      ${
        tab === 'image' &&
        jsx`<div className="space-y-3">
          <label
            onDragOver=${(e) => e.preventDefault()}
            onDrop=${(e) => {
              e.preventDefault();
              const f = e.dataTransfer?.files?.[0];
              if (f) handleImageFile(f);
            }}
            className="block rounded-2xl border-2 border-dashed border-indigo-300 bg-indigo-50/40 hover:bg-indigo-50 p-5 text-center cursor-pointer transition space-y-2">
            <div className="w-10 h-10 mx-auto rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center">
              <${Upload} className="w-5 h-5" />
            </div>
            <div className="text-xs sm:text-sm font-bold text-slate-800">
              ${uploading ? 'Otimizando imagem...' : 'Clique para escolher uma imagem do aparelho'}
            </div>
            <div className="text-[11px] text-slate-500">
              Ou arraste um arquivo aqui / pressione <strong>Ctrl+V</strong> para colar uma imagem copiada
            </div>
            <input
              type="file"
              accept="image/*"
              onChange=${(e) => {
                const f = e.target.files?.[0];
                if (f) handleImageFile(f);
                e.target.value = '';
              }}
              className="hidden" />
          </label>

          ${
            currentIsImage &&
            jsx`<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs">
              <span className="font-semibold text-slate-700">Ajuste da imagem no quadrado:</span>
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick=${() => setIconFit('cover')}
                  className=${`px-2.5 py-1 rounded-lg font-semibold cursor-pointer ${
                    iconFit === 'cover'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-white border border-slate-200 text-slate-700'
                  }`}>
                  Preencher tudo
                </button>
                <button
                  type="button"
                  onClick=${() => setIconFit('contain')}
                  className=${`px-2.5 py-1 rounded-lg font-semibold cursor-pointer ${
                    iconFit === 'contain'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-white border border-slate-200 text-slate-700'
                  }`}>
                  Centralizar no fundo
                </button>
              </div>
            </div>`
          }
        </div>`
      }

      <div className="space-y-1.5 pt-1 border-t border-slate-200">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
          <span>Cor de fundo</span>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-indigo-600 cursor-pointer">
            <span>Cor livre</span>
            <input
              type="color"
              value=${/^#[0-9a-fA-F]{6}$/.test(colorValue) ? colorValue : '#6366f1'}
              onChange=${(e) => setColorValue(e.target.value)}
              className="w-6 h-6 rounded border border-slate-300 cursor-pointer p-0 bg-transparent" />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          ${COLOR_SWATCHES.map((hex) => {
            const active = String(colorValue).toLowerCase() === hex.toLowerCase();
            return jsx`<button
              key=${hex}
              type="button"
              onClick=${() => setColorValue(hex)}
              title=${hex}
              style=${{ backgroundColor: hex }}
              className=${`w-7 h-7 rounded-lg flex items-center justify-center text-white cursor-pointer transition ${
                active ? 'ring-2 ring-indigo-500 scale-110' : 'opacity-85 hover:opacity-100'
              }`}>
              ${active && jsx`<${Check} className="w-3.5 h-3.5" />`}
            </button>`;
          })}
        </div>
      </div>

      ${
        errorMsg &&
        jsx`<div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-xs font-semibold text-rose-700">
          ${errorMsg}
        </div>`
      }

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
        <button
          type="button"
          onClick=${(e) => handleSave(e, { reset: true })}
          className="px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-600 inline-flex items-center gap-1.5 cursor-pointer">
          <${RotateCcw} className="w-3.5 h-3.5" />
          Restaurar padrão
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick=${onClose}
            className="px-4 py-2 rounded-xl btn-duo-neutral text-xs font-semibold cursor-pointer">
            Cancelar
          </button>
          <button
            type="submit"
            disabled=${saving || uploading}
            className="px-5 py-2 rounded-xl btn-duo-green text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
            <${Check} className="w-4 h-4" />
            ${saving ? 'Salvando...' : onSelectInline ? 'Confirmar ícone' : 'Salvar alterações'}
          </button>
        </div>
      </div>
    </form>
  </${ModalPortal}>`;
}

registerOnAG({
  DeckIconBadge,
  DeckIconPickerModal,
  formatSelectDeckIcon,
  isCustomImageIcon,
  renderInlineDeckIcon,
  sanitizeSupportedEmoji,
});
