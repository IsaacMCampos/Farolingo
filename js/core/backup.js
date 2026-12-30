import { validateStateIntegrity } from './state-integrity.js';

export const FULL_BACKUP_FORMAT = 'farolingo-backup-v1';

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Cria uma cópia integral e versionada; hierarchy JSON não é um substituto. */
export function createFullStateBackup(state, exportedAtMs = Date.now()) {
  if (!state || typeof state !== 'object') throw new TypeError('Estado inválido para backup.');
  const errors = validateStateIntegrity(state);
  if (errors.length) throw new Error(`Não foi possível exportar estado inválido: ${errors[0]}`);
  if (!Number.isFinite(Number(exportedAtMs))) throw new RangeError('Timestamp de backup inválido.');
  return {
    format: FULL_BACKUP_FORMAT,
    version: 1,
    exportedAt: new Date(Number(exportedAtMs)).toISOString(),
    state: cloneJson(state),
  };
}

/** Aceita apenas o envelope do backup completo, sem executar código ou HTML. */
export function parseFullStateBackup(input) {
  let payload = input;
  if (typeof input === 'string') {
    try {
      payload = JSON.parse(input);
    } catch {
      throw new TypeError('Backup JSON inválido.');
    }
  }
  if (!payload || typeof payload !== 'object' || payload.format !== FULL_BACKUP_FORMAT) {
    throw new TypeError('Formato de backup completo não reconhecido.');
  }
  if (!payload.state || typeof payload.state !== 'object' || Array.isArray(payload.state)) {
    throw new TypeError('Backup completo não contém um estado válido.');
  }
  const state = cloneJson(payload.state);
  const errors = validateStateIntegrity(state);
  if (errors.length) {
    throw new TypeError(`Backup completo contém referências inválidas: ${errors[0]}`);
  }
  return state;
}

export { cloneJson };
