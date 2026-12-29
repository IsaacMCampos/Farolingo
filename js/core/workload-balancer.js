import { registerOnAG } from '../env.js';
import { hydrateLocalCard } from '../api/storage.js';
import { isCardBuriedToday } from './anki-power-features.js';

/**
 * ============================================================================
 * FAROLINGO — Redistribuição de Carga e Consolidação de Memória
 * Arquivo: js/core/workload-balancer.js
 * ============================================================================
 *
 * O QUE ESTE MÓDULO FAZ:
 * Quando a pessoa adiciona muitos baralhos no mesmo dia ou acumula muitas
 * revisões, tentar estudar tudo de uma vez prejudica a fixação na memória.
 *
 * Este módulo resolve isso de duas formas complementares:
 *   1) Priorização inteligente: ordena cartões e baralhos priorizando:
 *        - menor adesão de memória (maior risco de esquecer / mais erros),
 *        - revisões em andamento antes de excesso de conteúdo inédito,
 *        - baralhos com maior volume acumulado (evita efeito bola de neve).
 *   2) Redistribuição no calendário: mantém hoje uma meta confortável e
 *      espalha o excedente pelos próximos dias (escolhendo sempre os dias
 *      mais leves da semana), com opção de desfazer em 1 clique.
 */

const DAY_MS = 86_400_000;

/**
 * Calcula o limite confortável de cartões por dia a partir do perfil.
 * Exemplo: 5 min -> 20 cartões | 10 min -> 35 cartões | 20 min -> 70 cartões.
 */
function getDailyCardBudget(profile = {}) {
  const explicitLimit = Number(profile.daily_card_limit || 0);
  if (explicitLimit >= 10) {
    return Math.min(300, Math.round(explicitLimit));
  }
  const minutes = Math.max(5, Number(profile.daily_minutes || 10));
  return Math.min(200, Math.max(20, Math.round(minutes * 3.5)));
}

/**
 * Indica se um cartão novo foi agendado para entrar apenas em um dia futuro.
 */
function isCardDeferredNew(card, nowMs = Date.now()) {
  if (!card || card.suspended) return false;
  return card.state === 'new' && Number(card.scheduled_new_ms || 0) > nowMs;
}

/**
 * Indica se o cartão deve ser estudado hoje (revisão vencida ou novo liberado hoje).
 */
function isCardAvailableToday(card, nowMs = Date.now()) {
  if (!card || card.suspended || isCardBuriedToday(card, nowMs)) return false;
  if (card.state === 'new') {
    return Number(card.scheduled_new_ms || 0) <= nowMs;
  }
  return Number(card.due_ms || 0) <= nowMs;
}

/**
 * Constrói um conjunto com IDs de cartões em que o usuário errou ou travou recentemente.
 */
function buildRecentWeakCardSet(revlog = []) {
  const weakSet = new Set();
  const recentLogs = Array.isArray(revlog) ? revlog.slice(-400) : [];
  for (const entry of recentLogs) {
    if (
      entry.correct === false ||
      Number(entry.rating) === 1 ||
      Number(entry.response_time_ms || 0) > 32_000
    ) {
      weakSet.add(Number(entry.card_id));
    }
  }
  return weakSet;
}

/**
 * Calcula a pontuação de prioridade de um cartão para consolidação de memória.
 * Quanto MAIOR a pontuação, MAIS URGENTE é estudar este cartão hoje.
 */
function computeMemoryConsolidationPriority(card, context = {}) {
  const {
    deckPendingCount = 1,
    deckStudiedRatio = 0,
    deckExamMode = false,
    weakCardIds = null,
  } = context;

  let score = 0;
  const state = card.state || 'new';
  const retrievability = Number(card.retrievability ?? 100);
  const lapses = Number(card.lapses || 0);
  const difficulty = Number(card.difficulty || 5);
  const hasRecentFailure = weakCardIds ? weakCardIds.has(Number(card.id)) : false;

  // 1. Memória de curtíssimo prazo (aprendizagem / reaprendizagem): máxima urgência
  if (state === 'learning' || state === 'relearning') {
    score += 1000;
  }

  // 2. Revisões vencidas vêm antes de abrir dezenas de cartões inéditos
  if (state === 'review') {
    score += 360;
    // Quanto menor a retenção estimada (adesão de memória), maior a prioridade
    score += Math.max(0, 100 - retrievability) * 4.2;
  }

  // 3. Fragilidade histórica (erros, lapsos e dificuldade alta)
  score += lapses * 38;
  score += difficulty * 8;
  if (hasRecentFailure) {
    score += 75;
  }

  // 4. Baralhos em modo prova ou com grande volume acumulado ganham impulso
  if (deckExamMode) {
    score += 95;
  }
  const volumeBoost = Math.min(90, Math.round(Math.log2(1 + Math.max(1, deckPendingCount)) * 16));
  score += volumeBoost;

  // 5. Entre cartões novos, prioriza concluir baralhos já iniciados e baralhos maiores
  if (state === 'new') {
    if (deckStudiedRatio > 0 && deckStudiedRatio < 1) {
      score += 65;
    }
  }

  return score;
}

/**
 * Ordena uma lista de cartões hidratados pela prioridade de consolidação de memória.
 */
function sortCardsForOptimalConsolidation(cards = [], decks = [], revlog = []) {
  const weakCardIds = buildRecentWeakCardSet(revlog);
  const deckMetaById = {};

  for (const d of decks) {
    const total = Math.max(1, Number(d.totalCards || 1));
    const studied = Number(d.studiedCount || 0);
    deckMetaById[d.id] = {
      pending: Number(d.actionableCount ?? (d.newCount || 0) + (d.dueCount || 0)),
      studiedRatio: studied / total,
      examMode: Boolean(d.exam_mode),
    };
  }

  // Também conta o volume no próprio lote caso `decks` ainda não tenha contadores agregados
  const fallbackCounts = {};
  for (const c of cards) {
    fallbackCounts[c.deck_id] = (fallbackCounts[c.deck_id] || 0) + 1;
  }

  return [...cards].sort((a, b) => {
    const metaA = deckMetaById[a.deck_id] || {
      pending: fallbackCounts[a.deck_id] || 1,
      studiedRatio: 0,
      examMode: false,
    };
    const metaB = deckMetaById[b.deck_id] || {
      pending: fallbackCounts[b.deck_id] || 1,
      studiedRatio: 0,
      examMode: false,
    };

    const scoreA = computeMemoryConsolidationPriority(a, {
      deckPendingCount: metaA.pending,
      deckStudiedRatio: metaA.studiedRatio,
      deckExamMode: metaA.examMode,
      weakCardIds,
    });
    const scoreB = computeMemoryConsolidationPriority(b, {
      deckPendingCount: metaB.pending,
      deckStudiedRatio: metaB.studiedRatio,
      deckExamMode: metaB.examMode,
      weakCardIds,
    });

    if (scoreB !== scoreA) return scoreB - scoreA;
    return Number(a.id || 0) - Number(b.id || 0);
  });
}

/**
 * Ordena os baralhos pendentes da tela inicial ("Hoje"):
 * Prioriza baralhos com itens frágeis/vencidos, menor domínio e maior volume acumulado.
 */
function sortDecksForOptimalConsolidation(decks = []) {
  return [...decks].sort((a, b) => {
    const scoreDeck = (d) => {
      let s = 0;
      if (d.exam_mode) s += 150;
      if ((d.dueCount || 0) > 0) s += 300 + Math.min(180, (d.dueCount || 0) * 6);
      if ((d.weakCount || 0) > 0) s += Math.min(200, (d.weakCount || 0) * 25);
      // Menor domínio entre baralhos já iniciados ganha atenção extra
      if ((d.studiedCount || 0) > 0) {
        s += Math.max(0, 100 - Number(d.masteryPercent || 0)) * 1.4;
      }
      // Baralhos com muitos cartões acumulados ganham peso para não acumularem
      s += Math.min(120, Math.round(Math.log2(1 + Number(d.actionableCount || 0)) * 22));
      return s;
    };
    const diff = scoreDeck(b) - scoreDeck(a);
    if (diff !== 0) return diff;
    return Number(a.position || a.id || 0) - Number(b.position || b.id || 0);
  });
}

/**
 * Retorna o timestamp das 09:00 da manhã de `daysAhead` dias à frente no fuso local.
 * Usar um horário diurno estável faz os cartões entrarem logo cedo no dia planejado.
 */
function getFutureMorningTimestamp(nowMs, daysAhead) {
  const base = new Date(nowMs);
  const target = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + daysAhead,
    6,
    0,
    0,
    0,
  );
  return target.getTime();
}

/**
 * Analisa a carga atual do usuário e devolve métricas claras para a interface.
 */
function analyzeWorkload(state, hydratedActiveCards = [], nowMs = Date.now()) {
  const dailyLimit = getDailyCardBudget(state.profile);
  const autoPaceEnabled =
    state.profile?.auto_pace_workload === undefined
      ? true
      : Boolean(state.profile.auto_pace_workload);

  const buriedTodayCards = hydratedActiveCards.filter((c) => isCardBuriedToday(c, nowMs));
  const unburiedActiveCards = hydratedActiveCards.filter((c) => !isCardBuriedToday(c, nowMs));

  const dueTodayCards = unburiedActiveCards.filter(
    (c) => c.state !== 'new' && Number(c.due_ms || 0) <= nowMs,
  );
  const newTodayCards = unburiedActiveCards.filter(
    (c) => c.state === 'new' && Number(c.scheduled_new_ms || 0) <= nowMs,
  );
  const deferredCards = unburiedActiveCards.filter((c) => isCardDeferredNew(c, nowMs));

  const availableTodayCount = dueTodayCards.length + newTodayCards.length;
  const overloadCount = Math.max(0, availableTodayCount - dailyLimit);
  const isOverloaded = overloadCount >= 8;

  // Quantos cartões em aprendizagem curta precisam obrigatoriamente ficar em hoje
  const shortTermCount = dueTodayCards.filter(
    (c) => c.state === 'learning' || c.state === 'relearning',
  ).length;
  const keepTodayCount = Math.min(
    availableTodayCount,
    Math.max(dailyLimit, shortTermCount),
  );
  const movableCount = Math.max(0, availableTodayCount - keepTodayCount);

  const suggestedPlans = [3, 5, 7].map((days) => ({
    days,
    keepToday: keepTodayCount,
    moveCount: movableCount,
    avgPerDay: movableCount > 0 ? Math.ceil(movableCount / days) : 0,
  }));

  const history = state.workloadHistory || null;

  return {
    dailyLimit,
    autoPaceEnabled,
    availableTodayCount,
    dueTodayCount: dueTodayCards.length,
    newTodayCount: newTodayCards.length,
    deferredCount: deferredCards.length,
    buriedTodayCount: buriedTodayCards.length,
    overloadCount,
    isOverloaded,
    keepTodayCount,
    movableCount,
    suggestedPlans,
    canUndo: Boolean(history && Array.isArray(history.items) && history.items.length > 0),
    lastRedistribution: history
      ? {
          days: history.days,
          movedCount: history.items?.length || 0,
          appliedAtMs: history.appliedAtMs || 0,
        }
      : null,
  };
}

/**
 * Redistribui o excesso de cartões (revisões acumuladas + novos cartões adicionados)
 * ao longo dos próximos `days` dias, equilibrando a carga diária:
 *
 * - Mantém HOJE os cartões mais urgentes (menor adesão de memória, lapsos e
 *   aprendizagem de curto prazo) até o limite confortável `keepToday`.
 * - Distribui o restante sempre escolhendo o dia com MENOR carga já agendada
 *   (nivelamento real de carga), intercalando baralhos grandes.
 * - Salva histórico reversível para permitir desfazer em 1 clique.
 */
function redistributeWorkloadAcrossDays(state, options = {}, nowMs = Date.now()) {
  const days = Math.min(21, Math.max(2, Number(options.days || 5)));
  const defaultBudget = getDailyCardBudget(state.profile);
  const requestedKeep =
    options.keepToday !== undefined && options.keepToday !== null
      ? Math.max(0, Number(options.keepToday))
      : defaultBudget;

  const deckExamMap = Object.fromEntries(
    (state.decks || []).map((d) => [d.id, Boolean(d.exam_mode)]),
  );

  const hydratedActive = (state.cards || [])
    .filter((c) => !c.suspended)
    .map((c) => hydrateLocalCard(c, nowMs, deckExamMap[c.deck_id] ? 0.95 : 0.9));

  const actionableToday = hydratedActive.filter((c) => isCardAvailableToday(c, nowMs));
  const prioritized = sortCardsForOptimalConsolidation(
    actionableToday,
    state.decks || [],
    state.revlog || [],
  );

  // Cartões em aprendizagem de curtíssimo prazo nunca são adiados para outro dia
  const mustStayTodayIds = new Set(
    prioritized
      .filter((c) => c.state === 'learning' || c.state === 'relearning')
      .map((c) => c.id),
  );

  const targetKeepCount = Math.max(requestedKeep, mustStayTodayIds.size);
  if (prioritized.length <= targetKeepCount) {
    return {
      movedCount: 0,
      keptTodayCount: prioritized.length,
      days,
    };
  }

  const keepIds = new Set(mustStayTodayIds);
  for (const c of prioritized) {
    if (keepIds.size >= targetKeepCount) break;
    keepIds.add(c.id);
  }

  // Cartões excedentes que serão distribuídos pelos próximos dias
  const toDistribute = prioritized.filter((c) => !keepIds.has(c.id));

  // Mede a carga já existente em cada dia futuro (1..days) para nivelar os picos
  const baseDate = new Date(nowMs);
  const startOfTomorrow = new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + 1,
  ).getTime();

  const dayBuckets = [];
  for (let d = 1; d <= days; d++) {
    const winStart = startOfTomorrow + (d - 1) * DAY_MS;
    const winEnd = winStart + DAY_MS - 1;
    const existingLoad = hydratedActive.filter((c) => {
      if (keepIds.has(c.id)) return false;
      const ts = c.state === 'new' ? Number(c.scheduled_new_ms || 0) : Number(c.due_ms || 0);
      return ts >= winStart && ts <= winEnd;
    }).length;

    dayBuckets.push({
      dayOffset: d,
      targetTimestamp: getFutureMorningTimestamp(nowMs, d),
      count: existingLoad,
    });
  }

  const rawCardById = new Map((state.cards || []).map((c) => [c.id, c]));
  const undoItems = [];

  // Os itens mais urgentes entre os excedentes entram nos dias mais próximos/leves
  for (const item of toDistribute) {
    const rawCard = rawCardById.get(item.id);
    if (!rawCard) continue;

    // Escolhe o dia com menor carga total; em empate, escolhe o dia mais próximo
    dayBuckets.sort((a, b) => (a.count !== b.count ? a.count - b.count : a.dayOffset - b.dayOffset));
    const chosenBucket = dayBuckets[0];

    undoItems.push({
      cardId: rawCard.id,
      prevDueMs: Number(rawCard.due_ms || 0),
      prevScheduledNewMs: Number(rawCard.scheduled_new_ms || 0),
    });

    if (rawCard.state === 'new') {
      rawCard.scheduled_new_ms = chosenBucket.targetTimestamp;
    } else {
      rawCard.due_ms = chosenBucket.targetTimestamp;
    }
    rawCard.fsrs_updated_at_ms = nowMs;

    chosenBucket.count += 1;
  }

  state.workloadHistory = {
    appliedAtMs: nowMs,
    days,
    items: undoItems,
  };

  return {
    movedCount: undoItems.length,
    keptTodayCount: keepIds.size,
    days,
  };
}

/**
 * Desfaz a última redistribuição de carga, restaurando as datas originais.
 */
function undoLastWorkloadRedistribution(state, nowMs = Date.now()) {
  const history = state.workloadHistory;
  if (!history || !Array.isArray(history.items) || history.items.length === 0) {
    return { restoredCount: 0 };
  }

  const rawCardById = new Map((state.cards || []).map((c) => [c.id, c]));
  let restoredCount = 0;

  for (const snap of history.items) {
    const card = rawCardById.get(Number(snap.cardId));
    if (!card) continue;
    card.due_ms = Number(snap.prevDueMs || 0);
    card.scheduled_new_ms = Number(snap.prevScheduledNewMs || 0);
    card.fsrs_updated_at_ms = Math.max(nowMs, Number(card.fsrs_updated_at_ms || 0) + 1);
    restoredCount += 1;
  }

  state.workloadHistory = null;
  return { restoredCount };
}

/**
 * Libera imediatamente para hoje o próximo lote de um baralho específico
 * (caso o usuário queira adiantar um baralho que tinha itens agendados para depois).
 */
function releaseDeferredCardsForDeck(state, deckId, maxCards = null, nowMs = Date.now()) {
  const targetDeckId = Number(deckId);
  const deferred = (state.cards || [])
    .filter((c) => c.deck_id === targetDeckId && isCardDeferredNew(c, nowMs))
    .sort((a, b) => Number(a.scheduled_new_ms || 0) - Number(b.scheduled_new_ms || 0));

  const limit = maxCards ? Math.max(1, Number(maxCards)) : deferred.length;
  const slice = deferred.slice(0, limit);
  for (const c of slice) {
    c.scheduled_new_ms = 0;
    c.fsrs_updated_at_ms = nowMs;
  }
  return { releasedCount: slice.length };
}

registerOnAG({ analyzeWorkload, buildRecentWeakCardSet, computeMemoryConsolidationPriority, getDailyCardBudget, isCardAvailableToday, isCardDeferredNew, redistributeWorkloadAcrossDays, releaseDeferredCardsForDeck, sortCardsForOptimalConsolidation, sortDecksForOptimalConsolidation, undoLastWorkloadRedistribution });
export { analyzeWorkload, buildRecentWeakCardSet, computeMemoryConsolidationPriority, getDailyCardBudget, isCardAvailableToday, isCardDeferredNew, redistributeWorkloadAcrossDays, releaseDeferredCardsForDeck, sortCardsForOptimalConsolidation, sortDecksForOptimalConsolidation, undoLastWorkloadRedistribution };
