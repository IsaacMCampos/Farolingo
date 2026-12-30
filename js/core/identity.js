import { registerOnAG } from '../env.js';

let fallbackIdCounter = 0;
const issuedUniqueIds = new Set();

/** Gera identificadores estáveis sem depender do relógio ou do tamanho da coleção. */
export function generateStableId(prefix = 'item') {
  const cleanPrefix = String(prefix || 'item').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || 'item';
  try {
    if (globalThis.crypto?.randomUUID) return `${cleanPrefix}-${globalThis.crypto.randomUUID()}`;
    if (globalThis.crypto?.getRandomValues) {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      return `${cleanPrefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    }
  } catch {}
  // Fallback apenas para WebViews muito antigas; ainda não usa Date.now como identidade.
  fallbackIdCounter = (fallbackIdCounter + 1) % 0xffffffff;
  const random = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return `${cleanPrefix}-${random}-${fallbackIdCounter.toString(36)}`;
}

export function generateUniqueStableId(prefix, collection, field = 'uid') {
  const values = Array.isArray(collection) ? collection : [];
  const used = new Set(
    values
      .filter((value) => value && value?.[field])
      .map((value) => String(value[field])),
  );
  // A primeira tentativa usa entropy criptográfico; o sufixo garante unicidade
  // mesmo em WebViews que repetem randomUUID ou em testes determinísticos.
  const base = generateStableId(prefix);
  const isUsed = (value) => used.has(value) || issuedUniqueIds.has(`${field}:${value}`);
  let candidate = base;
  let suffix = 2;
  while (isUsed(candidate)) candidate = `${base}-${suffix++}`;
  issuedUniqueIds.add(`${field}:${candidate}`);
  // Evita crescimento indefinido em sessões longas; a coleção ainda é a fonte
  // permanente de unicidade para IDs já persistidos.
  if (issuedUniqueIds.size > 10000) issuedUniqueIds.delete(issuedUniqueIds.values().next().value);
  return candidate;
}

export function ensureUniqueIdentity(item, collection, kind = 'item') {
  if (!item || typeof item !== 'object') return item;
  const values = Array.isArray(collection) ? collection : [];
  const usedUids = new Set(values.filter((v) => v && v !== item && v.uid).map((v) => String(v.uid)));
  const usedSlugs = new Set(values.filter((v) => v && v !== item && v.slug).map((v) => String(v.slug)));
  if (!item.uid || usedUids.has(String(item.uid))) {
    item.uid = generateUniqueStableId(kind, values.filter((v) => v !== item), 'uid');
  }
  if (kind === 'deck') {
    if (!item.slug || usedSlugs.has(String(item.slug)) || String(item.slug) === String(item.uid)) {
      item.slug = generateUniqueStableId('deck', values.filter((v) => v !== item), 'slug');
    }
  }
  return item;
}

registerOnAG({ ensureUniqueIdentity, generateStableId, generateUniqueStableId });
