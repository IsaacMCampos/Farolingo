/**
 * ============================================================================
 * FAROLINGO — Otimização Automática de Imagens (WebP Leve + Recorte Rápido)
 * Arquivo: js/utils/image.js
 * ============================================================================
 *
 * Mantém imagens nítidas e até 75% mais leves no IndexedDB e na nuvem:
 *   - `fileToCompactImageDataUri`: comprime uploads e prints (Ctrl+V) para WebP
 *   - `compressDataUriToWebp`: otimiza imagens vindas de pacotes `.apkg` pesados
 *   - `cropImageDataUri`: recorta uma região percentual `{ x, y, w, h }` na hora
 */

import { registerOnAG } from '../env.js';

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') return reject(new Error('Canvas indisponível'));
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function encodeCanvasWebpOrJpeg(canvas, quality = 0.82) {
  const webp = canvas.toDataURL('image/webp', quality);
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', quality);
}

/**
 * Comprime qualquer Data URI de imagem pesada (como fotos PNG/JPG dentro de `.apkg`)
 * para WebP leve sem perder legibilidade de diagramas e textos.
 */
const MAX_IMAGE_FILE_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_DECODED_PIXELS = 36_000_000; // 36 MP

export async function compressDataUriToWebp(rawDataUrl, maxDim = 1100, quality = 0.82) {
  if (!rawDataUrl || typeof Image === 'undefined' || typeof document === 'undefined') {
    return String(rawDataUrl || '');
  }
  if (rawDataUrl.startsWith('data:image/svg+xml')) return rawDataUrl;
  // Imagens já pequenas (< ~90 KB) não precisam de reprocessamento
  if (rawDataUrl.startsWith('data:image/webp') && rawDataUrl.length < 125_000) {
    return rawDataUrl;
  }

  try {
    const img = await loadImageElement(rawDataUrl);
    const { width, height } = img;
    if (!width || !height || width * height > MAX_DECODED_PIXELS) return rawDataUrl;

    const scale = Math.min(maxDim / width, maxDim / height, 1);
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const compressed = encodeCanvasWebpOrJpeg(canvas, quality);
    return compressed.length < rawDataUrl.length ? compressed : rawDataUrl;
  } catch {
    return rawDataUrl;
  }
}

/**
 * Converte um arquivo de imagem (galeria, câmera ou print `Ctrl+V`) em Data URI WebP leve.
 */
export function fileToCompactImageDataUri(file, maxDim = 1100) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve('');
    if (Number(file.size || 0) > MAX_IMAGE_FILE_BYTES) {
      return reject(new Error('A imagem excede o tamanho máximo de 20 MB.'));
    }

    if (file.type === 'image/svg+xml' || file.name?.toLowerCase().endsWith('.svg')) {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const rawDataUrl = String(reader.result || '');
      const optimized = await compressDataUriToWebp(rawDataUrl, maxDim, 0.84);
      resolve(optimized);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/**
 * Recorta uma área `{ x, y, w, h }` (em porcentagem 0..100) de um Data URI e
 * devolve a nova imagem já otimizada em WebP.
 */
export async function cropImageDataUri(rawDataUrl, rectPct, maxDim = 1150) {
  if (!rawDataUrl || !rectPct || typeof document === 'undefined') return rawDataUrl;
  try {
    const img = await loadImageElement(rawDataUrl);
    const sx = Math.max(0, Math.round((rectPct.x / 100) * img.width));
    const sy = Math.max(0, Math.round((rectPct.y / 100) * img.height));
    const sw = Math.max(12, Math.min(img.width - sx, Math.round((rectPct.w / 100) * img.width)));
    const sh = Math.max(12, Math.min(img.height - sy, Math.round((rectPct.h / 100) * img.height)));

    const scale = Math.min(maxDim / sw, maxDim / sh, 1);
    const outW = Math.max(1, Math.round(sw * scale));
    const outH = Math.max(1, Math.round(sh * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    return encodeCanvasWebpOrJpeg(canvas, 0.86);
  } catch {
    return rawDataUrl;
  }
}

registerOnAG({
  compressDataUriToWebp,
  cropImageDataUri,
  fileToCompactImageDataUri,
});
