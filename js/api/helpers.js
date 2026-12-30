import { registerOnAG } from '../env.js';

function normDeckPath(raw = '') {
  return String(raw || '')
    .split('::')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('::');
}

function findDecksByExactPath(decks, rawPath) {
  const clean = normDeckPath(rawPath);
  if (!clean) return [];
  return (Array.isArray(decks) ? decks : []).filter(
    (deck) => normDeckPath(deck?.title) === clean,
  );
}

registerOnAG({ normDeckPath, findDecksByExactPath });
export { normDeckPath, findDecksByExactPath };
