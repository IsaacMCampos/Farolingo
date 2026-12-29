import { registerOnAG } from '../env.js';

function normDeckPath(raw = '') {
  return String(raw || '')
    .split('::')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('::');
}

registerOnAG({ normDeckPath });
export { normDeckPath };
