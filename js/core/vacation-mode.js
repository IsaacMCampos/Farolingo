/**
 * ============================================================================
 * FAROLINGO — Pausa / Modo Férias ("Congelar Ofensiva e Fila")
 * Arquivo: js/core/vacation-mode.js
 * ============================================================================
 *
 * Quando o estudante fica doente, viaja ou tira alguns dias de descanso:
 *   - Congela a ofensiva atual (`streak_days`) para não perder os dias seguidos.
 *   - Ao retomar (manualmente ou quando o prazo termina), empurra os vencimentos
 *     (`due_ms` e `scheduled_new_ms`) para frente pelo tempo exato da pausa,
 *     evitando aquela "avalanche" desmotivadora de revisões acumuladas na volta!
 */

import { registerOnAG } from '../env.js';
import { getLocalDateKey } from './fsrs.js';

const DAY_MS = 86_400_000;

export function isVacationActive(state, nowMs = Date.now()) {
  const vac = state?.vacation;
  return Boolean(vac && vac.active && Number(vac.untilMs || 0) > nowMs);
}

/**
 * Ativa o Modo Férias por `days` dias (1 a 30).
 */
export function pauseStudyQueue(state, days = 3, nowMs = Date.now()) {
  const numericDays = Number(days);
  if (!Number.isFinite(numericDays) || !Number.isInteger(numericDays) || numericDays < 1 || numericDays > 30) {
    throw new RangeError('A pausa de férias deve ter uma quantidade inteira de 1 a 30 dias.');
  }
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new RangeError('Timestamp de férias inválido.');
  }
  const safeDays = numericDays;
  const base = new Date(nowMs);
  const untilDate = new Date(base.getFullYear(), base.getMonth(), base.getDate() + safeDays, 8, 0, 0, 0);
  if (!Number.isFinite(untilDate.getTime())) throw new RangeError('Prazo de férias fora do intervalo suportado.');

  state.vacation = {
    active: true,
    days: safeDays,
    startedAtMs: nowMs,
    untilMs: untilDate.getTime(),
    frozenStreak: Number(state.profile?.streak_days || 0),
    reason: 'Pausa programada',
    updatedAtMs: nowMs,
  };

  return state.vacation;
}

/**
 * Retoma os estudos após o Modo Férias, deslocando proporcionalmente os agendamentos
 * pelo período efetivamente pausado para evitar acúmulo injusto.
 */
export function resumeStudyQueue(state, nowMs = Date.now()) {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new RangeError('Timestamp de retomada inválido.');
  }
  const vac = state?.vacation;
  if (!vac || !vac.active) {
    return { resumed: false, shiftedCards: 0, shiftedDays: 0 };
  }

  const startedAtMs = vac.startedAtMs ? Number(vac.startedAtMs) : nowMs;
  const untilMs = vac.untilMs ? Number(vac.untilMs) : nowMs;
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(untilMs)) {
    throw new RangeError('Datas do modo Férias inválidas.');
  }
  const effectiveEndMs = Math.min(nowMs, untilMs);
  const rawPausedMs = Math.max(0, effectiveEndMs - startedAtMs);
  // Desloca pelo menos 1 dia se pausou de um dia para o outro, ou o tempo exato se maior
  const startedDay = getLocalDateKey(startedAtMs);
  const currentDay = getLocalDateKey(nowMs);
  const crossedMidnight = startedDay !== currentDay;
  const shiftMs = crossedMidnight ? Math.max(DAY_MS, rawPausedMs) : rawPausedMs;

  let shiftedCards = 0;
  if (shiftMs >= 3_600_000) {
    for (const card of state.cards || []) {
      if (card.suspended) continue;
      if (card.state === 'new' && Number(card.scheduled_new_ms || 0) > 0) {
        card.scheduled_new_ms = Number(card.scheduled_new_ms) + shiftMs;
        card.fsrs_updated_at_ms = nowMs;
        shiftedCards += 1;
      } else if (card.state !== 'new' && Number(card.due_ms || 0) > 0) {
        card.due_ms = Number(card.due_ms) + shiftMs;
        card.fsrs_updated_at_ms = nowMs;
        shiftedCards += 1;
      }
    }
  }

  // Preserva a ofensiva congelada tratando ontem como estudado caso tenha virado o dia
  if (state.profile) {
    const preservedStreak = Math.max(Number(state.profile.streak_days || 0), Number(vac.frozenStreak || 0));
    state.profile.streak_days = preservedStreak;
    if (preservedStreak > 0 && crossedMidnight) {
      const yesterday = new Date(nowMs - DAY_MS);
      state.profile.last_study_date = getLocalDateKey(yesterday.getTime());
    }
    state.profile.updated_at_ms = nowMs;
  }

  state.vacation = {
    active: false,
    lastResumedAtMs: nowMs,
    shiftedCards,
    updatedAtMs: nowMs,
  };

  return {
    resumed: true,
    shiftedCards,
    shiftedDays: Math.round(shiftMs / DAY_MS),
  };
}

/**
 * Se o prazo do Modo Férias já terminou, aplica automaticamente a retomada suave.
 */
export function autoExpireVacationIfNeeded(state, nowMs = Date.now()) {
  const vac = state?.vacation;
  if (vac && vac.active && Number(vac.untilMs || 0) <= nowMs) {
    return resumeStudyQueue(state, nowMs);
  }
  return { resumed: false, shiftedCards: 0, shiftedDays: 0 };
}

registerOnAG({
  autoExpireVacationIfNeeded,
  isVacationActive,
  pauseStudyQueue,
  resumeStudyQueue,
});
