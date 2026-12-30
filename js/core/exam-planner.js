/**
 * ============================================================================
 * FAROLINGO — Modo "Data de Prova" (Plano Regressivo até um Exame)
 * Arquivo: js/core/exam-planner.js
 * ============================================================================
 *
 * Permite definir uma data de prova em qualquer pasta ou baralho
 * (ex.: "Prova de Anatomia — 18/12").
 *
 * Regra pedagógica:
 *   - Para chegar seguro na prova, 100% dos cartões ativos precisam ser
 *     aprendidos e revisados pelo menos 2 vezes antes do dia do exame.
 *   - Por isso, todos os cartões inéditos devem entrar até (Data da Prova - 2 dias),
 *     deixando os últimos 2 dias livres para a segunda rodada de revisão.
 */

import { registerOnAG } from '../env.js';
import { getLocalDateKey } from './fsrs.js';

const DAY_MS = 86_400_000;

/** Normaliza o identificador de um plano (`deck:12` ou `folder:Saúde::Anatomia`). */
export function buildExamPlanKey(scopeType, targetIdOrPath) {
  if (scopeType === 'folder') {
    const clean = String(targetIdOrPath || '')
      .split('::')
      .map((s) => s.trim())
      .filter(Boolean)
      .join('::');
    return `folder:${clean}`;
  }
  return `deck:${Number(targetIdOrPath)}`;
}

/** Filtra os baralhos pertencentes a um plano (baralho único ou pasta inteira). */
export function resolveDecksForExamPlan(plan, decks = []) {
  if (!plan) return [];
  if (plan.scopeType === 'folder') {
    const prefix = String(plan.folderPath || '')
      .split('::')
      .map((s) => s.trim())
      .filter(Boolean)
      .join('::');
    if (!prefix) return [];
    return decks.filter((d) => {
      const norm = String(d.title || '')
        .split('::')
        .map((s) => s.trim())
        .filter(Boolean)
        .join('::');
      return norm === prefix || norm.startsWith(`${prefix}::`);
    });
  }
  const id = Number(plan.deckId);
  return decks.filter((d) => d.id === id);
}

/** Converte `YYYY-MM-DD` para meia-noite local. */
export function parseLocalIsoDateMs(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  // O construtor do Date normaliza dias inexistentes (31 de fevereiro, por
  // exemplo). Comparar os componentes impede essa normalização silenciosa.
  const dt = new Date(year, month - 1, day, 23, 59, 59, 999);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt.getTime();
}

/**
 * Avalia o andamento de um plano de prova específico:
 *   - dias restantes
 *   - cartões já revisados ≥ 2 vezes
 *   - meta diária necessária de cartões novos e revisões
 *   - status claro: 'on_track' (Em dia), 'tight' (Ritmo puxado), 'behind' (Atrasado), 'done' (Pronto)
 */
export function evaluateExamPlan(plan, cards = [], decks = [], nowMs = Date.now()) {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new RangeError('Timestamp do plano de prova inválido.');
  }
  if (!plan?.examDateIso) return null;
  const examEndMs = parseLocalIsoDateMs(plan.examDateIso);
  if (!examEndMs) return null;

  const targetDecks = resolveDecksForExamPlan(plan, decks);
  const deckIdSet = new Set(targetDecks.map((d) => d.id));
  const activeCards = (cards || []).filter((c) => deckIdSet.has(c.deck_id) && !c.suspended);

  const startOfTodayMs = (() => {
    const d = new Date(nowMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  })();
  const examDayStartMs = (() => {
    const d = new Date(examEndMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  })();

  const daysUntilExam = Math.round((examDayStartMs - startOfTodayMs) / DAY_MS);
  const totalCards = activeCards.length;
  const unseenCount = activeCards.filter((c) => c.state === 'new').length;
  const reviewedOnceCount = activeCards.filter((c) => (c.reps || 0) === 1).length;
  const consolidatedTwiceCount = activeCards.filter(
    (c) => (c.reps || 0) >= 2 && c.state === 'review',
  ).length;
  const remainingToConsolidate = Math.max(0, totalCards - consolidatedTwiceCount);

  // Janela segura para terminar os inéditos (reserva 2 dias finais para revisão dupla, se houver tempo)
  const learningWindowDays = Math.max(1, daysUntilExam > 2 ? daysUntilExam - 2 : Math.max(1, daysUntilExam));
  const reviewWindowDays = Math.max(1, daysUntilExam);

  const requiredNewPerDay = unseenCount > 0 ? Math.ceil(unseenCount / learningWindowDays) : 0;
  const pendingReviewTouches = unseenCount * 2 + reviewedOnceCount * 1;
  const requiredTotalTouchesPerDay =
    pendingReviewTouches > 0 ? Math.ceil(pendingReviewTouches / reviewWindowDays) : 0;

  // Verifica quantos cartões inéditos ainda cairiam DEPOIS da janela segura se nada mudar
  const safeCutoffMs = startOfTodayMs + learningWindowDays * DAY_MS - 1;
  const lateScheduledNewCount = activeCards.filter(
    (c) => c.state === 'new' && Number(c.scheduled_new_ms || 0) > safeCutoffMs,
  ).length;

  const consolidatedPct = totalCards > 0 ? Math.round((consolidatedTwiceCount / totalCards) * 100) : 100;

  let status = 'on_track';
  let statusLabel = 'Em dia';
  let summaryText = '';

  if (daysUntilExam < 0) {
    status = 'passed';
    statusLabel = 'Data concluída';
    summaryText = 'A data desta prova já passou. Você pode remover ou definir uma nova data.';
  } else if (remainingToConsolidate === 0 && totalCards > 0) {
    status = 'done';
    statusLabel = 'Pronto para a prova';
    summaryText = 'Todos os cartões já foram estudados e revisados pelo menos 2 vezes.';
  } else if (daysUntilExam === 0) {
    status = remainingToConsolidate > 0 ? 'behind' : 'done';
    statusLabel = 'É hoje!';
    summaryText = `Faltam revisar ${remainingToConsolidate} cartões hoje antes da prova.`;
  } else if (lateScheduledNewCount > 0 || requiredTotalTouchesPerDay > 60) {
    status = 'behind';
    statusLabel = 'Pede ajuste de ritmo';
    summaryText =
      lateScheduledNewCount > 0
        ? `${lateScheduledNewCount} cartões estão agendados tarde demais para revisar 2x até a prova.`
        : `Ritmo atual exige cerca de ${requiredTotalTouchesPerDay} revisões/dia até a prova.`;
  } else if (requiredNewPerDay >= 25 || daysUntilExam <= 3) {
    status = 'tight';
    statusLabel = 'Reta final';
    summaryText = `Estude ${Math.max(1, requiredNewPerDay || requiredTotalTouchesPerDay)} cartões/dia para revisar tudo 2x até a prova.`;
  } else {
    status = 'on_track';
    statusLabel = 'Ritmo em dia';
    summaryText =
      unseenCount > 0
        ? `Meta tranquila: ${requiredNewPerDay} ${requiredNewPerDay === 1 ? 'cartão novo' : 'cartões novos'}/dia (${requiredTotalTouchesPerDay} revisões/dia no total).`
        : `Todos os cartões já foram vistos! Mantenha ~${Math.max(1, requiredTotalTouchesPerDay)} revisões/dia até a prova.`;
  }

  return {
    ...plan,
    key: plan.key || buildExamPlanKey(plan.scopeType, plan.scopeType === 'folder' ? plan.folderPath : plan.deckId),
    deckIds: targetDecks.map((d) => d.id),
    daysUntilExam,
    totalCards,
    unseenCount,
    reviewedOnceCount,
    consolidatedTwiceCount,
    consolidatedPct,
    learningWindowDays,
    requiredNewPerDay,
    requiredTotalTouchesPerDay,
    lateScheduledNewCount,
    status,
    statusLabel,
    summaryText,
    examDateFormatted: formatShortBrDate(plan.examDateIso),
  };
}

/** Avalia todos os planos de prova salvos no estado, ordenados pela prova mais próxima. */
export function evaluateAllExamPlans(state, nowMs = Date.now()) {
  const rawPlans = state?.examPlans && typeof state.examPlans === 'object' ? Object.values(state.examPlans) : [];
  return rawPlans
    .map((p) => evaluateExamPlan(p, state.cards || [], state.decks || [], nowMs))
    .filter(Boolean)
    .filter((p) => p.deckIds.length > 0 && p.status !== 'passed')
    .sort((a, b) => a.daysUntilExam - b.daysUntilExam);
}

/**
 * Aplica o cronograma regressivo de prova:
 *   - Ativa retenção reforçada (`exam_mode = true`) nos baralhos do plano
 *   - Distribui todos os cartões novos uniformemente entre Hoje e (Prova - 2 dias),
 *     garantindo tempo hábil para pelo menos 2 revisões antes do exame!
 */
export function applyExamCountdownSchedule(state, planKey, nowMs = Date.now()) {
  const plan = state?.examPlans?.[planKey];
  if (!plan) return { appliedCount: 0 };

  const evaluated = evaluateExamPlan(plan, state.cards || [], state.decks || [], nowMs);
  if (!evaluated || evaluated.daysUntilExam < 0) return { appliedCount: 0 };

  const targetDeckSet = new Set(evaluated.deckIds);
  for (const d of state.decks || []) {
    if (targetDeckSet.has(d.id)) {
      d.exam_mode = true;
      d.updated_at_ms = nowMs;
    }
  }

  const unseenCards = (state.cards || []).filter(
    (c) => targetDeckSet.has(c.deck_id) && !c.suspended && c.state === 'new',
  );

  const windowDays = Math.max(1, evaluated.learningWindowDays);
  const baseDate = new Date(nowMs);
  const startOfToday = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate()).getTime();

  const perDay = Math.max(1, Math.ceil(unseenCards.length / windowDays));
  unseenCards.forEach((card, idx) => {
    const dayIdx = Math.min(windowDays - 1, Math.floor(idx / perDay));
    card.scheduled_new_ms = dayIdx === 0 ? 0 : startOfToday + dayIdx * DAY_MS + 6 * 3_600_000;
    card.fsrs_updated_at_ms = nowMs;
  });

  // Ajusta a meta diária mínima se necessário para comportar a prova sem estourar
  const neededBudget = Math.min(120, Math.max(Number(state.profile?.daily_card_limit || 0), evaluated.requiredTotalTouchesPerDay));
  if (neededBudget > 35 && (!state.profile.daily_card_limit || state.profile.daily_card_limit < neededBudget)) {
    state.profile.daily_card_limit = neededBudget;
    state.profile.updated_at_ms = nowMs;
  }

  return {
    appliedCount: unseenCards.length,
    windowDays,
    perDay,
    todayIso: getLocalDateKey(nowMs),
  };
}

function formatShortBrDate(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return String(isoDate || '');
  return `${m[3]}/${m[2]}`;
}

registerOnAG({
  applyExamCountdownSchedule,
  buildExamPlanKey,
  evaluateAllExamPlans,
  evaluateExamPlan,
  parseLocalIsoDateMs,
  resolveDecksForExamPlan,
});
