/**
 * ============================================================================
 * FAROLINGO — Dados Iniciais, Evolução Pessoal e Perfil do Usuário
 * Arquivo: js/api/routes/01-profile.js
 * ============================================================================
 *
 * Centraliza o carregamento inicial (`/api/bootstrap`):
 *   - Resumo de cada baralho (novos hoje, agendados, revisões e domínio)
 *   - Recomendação clara do próximo estudo (incluindo Modo Férias ativo)
 *   - Análise de sobrecarga, Planos de Prova, Caderno de Erros e Evolução Pessoal
 */

import { addRoute } from '../router.js';
import { hydrateLocalCard, jsonResponse, saveStateAsync } from '../storage.js';
import { isCardBuriedToday } from '../../core/anki-power-features.js';
import {
  isLanguageSubjectCard,
  isMentalSpeedCandidate,
  isTheoreticalWordBankCard,
} from '../../core/card-fields.js';
import { evaluateAllExamPlans } from '../../core/exam-planner.js';
import { getLocalDateKey, normalizeProfileDailyState } from '../../core/fsrs.js';
import { buildPersonalEvolutionSummary, buildWeakNotebookSummary } from '../../core/study-analytics.js';
import { getTrashSummary } from '../../core/trash-bin.js';
import { autoExpireVacationIfNeeded, isVacationActive } from '../../core/vacation-mode.js';
import {
  analyzeWorkload,
  buildRecentWeakCardSet,
  isCardDeferredNew,
  sortDecksForOptimalConsolidation,
} from '../../core/workload-balancer.js';
import { INTERACTIVE_HTML_TEMPLATES } from '../../data/html-templates.js';
import { getDeckLeafName } from '../../utils/deck-tree.js';

const DAY_MS = 86_400_000;

function buildDeckSummary(deck, allDeckCards = [], weakSet, nowMs, startOfTomorrowMs) {
  let suspendedCount = 0;
  let totalCards = 0;
  let buriedTodayCount = 0;
  let totalNewCount = 0;
  let unburiedNewCount = 0;
  let deferredNewCount = 0;
  let dueCount = 0;
  let weakCount = 0;
  let htmlCount = 0;
  let learnedCount = 0;
  let studiedCount = 0;
  let lastReviewMs = 0;
  let minFutureTs = Infinity;

  for (let i = 0; i < allDeckCards.length; i++) {
    const c = allDeckCards[i];
    if (c.suspended) {
      suspendedCount++;
      continue;
    }
    totalCards++;
    const buried = Boolean(c.buried_today || isCardBuriedToday(c, nowMs));
    if (buried) {
      buriedTodayCount++;
      if (startOfTomorrowMs > nowMs && startOfTomorrowMs < minFutureTs) {
        minFutureTs = startOfTomorrowMs;
      }
    } else if (c.state === 'new') {
      unburiedNewCount++;
      if (isCardDeferredNew(c, nowMs)) {
        deferredNewCount++;
      }
      const schedTs = Number(c.scheduled_new_ms || 0);
      if (schedTs > nowMs && schedTs < minFutureTs) minFutureTs = schedTs;
    } else {
      const dueTs = Number(c.due_ms || 0);
      if (dueTs <= nowMs) dueCount++;
      else if (dueTs < minFutureTs) minFutureTs = dueTs;
    }

    if (c.state === 'new') totalNewCount++;
    if (c.lapses >= 1 || c.leeched || c.difficulty >= 7.0 || weakSet.has(c.id)) weakCount++;
    if (c.card_type === 'html_interactive') htmlCount++;
    if (c.reps > 0 && c.state === 'review') learnedCount++;
    if (c.state !== 'new' || Number(c.reps || 0) > 0) studiedCount++;
    const revTs = Number(c.last_review_ms || 0);
    if (revTs > lastReviewMs) lastReviewMs = revTs;
  }

  const newCount = Math.max(0, unburiedNewCount - deferredNewCount);
  const actionableCount = newCount + dueCount;
  const outsideDueCount = Math.max(0, totalCards - actionableCount);
  const masteryPercent = totalCards > 0 ? Math.round((learnedCount / totalCards) * 100) : 0;
  const isDoneForToday = totalCards > 0 && actionableCount === 0;
  const isFullyReviewed = isDoneForToday && deferredNewCount === 0 && buriedTodayCount === 0;
  const nextDueMs =
    actionableCount > 0 ? nowMs : Number.isFinite(minFutureTs) ? minFutureTs : null;

  return {
    ...deck,
    exam_mode: Boolean(deck.exam_mode),
    totalCards,
    suspendedCount,
    buriedTodayCount,
    newCount,
    deferredNewCount,
    totalNewCount,
    dueCount,
    outsideDueCount,
    weakCount,
    actionableCount,
    htmlCount,
    learnedCount,
    studiedCount,
    isDoneForToday,
    isFullyReviewed,
    lastReviewMs,
    nextDueMs,
    masteryPercent,
  };
}

function buildTodayRecommendation(decks, workload, vacation) {
  if (vacation?.active) {
    const untilStr = new Date(Number(vacation.untilMs || Date.now())).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
    });
    return {
      headline: 'Modo pausa ativo',
      body: `Sua fila e sua ofensiva estão congeladas até ${untilStr}. Descanse tranquilo — quando voltar, os cartões serão retomados sem acumular.`,
      ctaLabel: 'Retomar estudos agora',
      recommendedDeckId: null,
      allReviewed: true,
      vacationPaused: true,
      nextScheduledDeckTitle: null,
      nextScheduledDueMs: null,
    };
  }

  const pendingDecks = sortDecksForOptimalConsolidation(
    decks.filter((d) => d.actionableCount > 0),
  );
  const nextUnit = pendingDecks[0] || null;

  const upcomingDecks = decks
    .filter((d) => d.nextDueMs && d.actionableCount === 0)
    .sort((a, b) => a.nextDueMs - b.nextDueMs);
  const nextScheduled = upcomingDecks[0] || null;

  if (decks.length === 0) {
    return {
      headline: 'Comece seu primeiro baralho',
      body: 'Crie cartões a partir de um resumo, arquivo PDF/Word ou importe um baralho pronto.',
      ctaLabel: 'Criar baralho',
      recommendedDeckId: null,
      allReviewed: true,
      nextScheduledDeckTitle: null,
      nextScheduledDueMs: null,
    };
  }

  if (!nextUnit) {
    return {
      headline: 'Tudo em dia por hoje',
      body:
        workload.deferredCount > 0
          ? 'Você concluiu os estudos planejados para hoje. Os próximos cartões já estão distribuídos nos próximos dias.'
          : 'Você concluiu todas as revisões pendentes de hoje. Aproveite o descanso ou pratique livremente quando quiser.',
      ctaLabel: 'Criar novos cartões',
      recommendedDeckId: null,
      allReviewed: true,
      nextScheduledDeckTitle: nextScheduled?.title || null,
      nextScheduledDueMs: nextScheduled?.nextDueMs || null,
    };
  }

  const cleanName = getDeckLeafName(nextUnit.title);
  const totalPendingToday = workload.availableTodayCount;
  const sessionCount = workload.autoPaceEnabled
    ? Math.min(nextUnit.actionableCount, workload.dailyLimit)
    : nextUnit.actionableCount;

  if (nextUnit.dueCount > 0) {
    return {
      headline: 'Hora de revisar',
      body:
        totalPendingToday === 1
          ? `Há 1 cartão pronto para revisão em "${cleanName}".`
          : `Você tem ${totalPendingToday} cartões para hoje. Comece revisando "${cleanName}" para reforçar o que já aprendeu.`,
      ctaLabel: `Revisar agora (${sessionCount})`,
      recommendedDeckId: nextUnit.id,
      allReviewed: false,
      nextScheduledDeckTitle: null,
      nextScheduledDueMs: null,
    };
  }

  const isStartingDeck = (nextUnit.studiedCount || 0) === 0;
  return {
    headline: isStartingDeck ? `Começar "${cleanName}"` : `Continuar "${cleanName}"`,
    body: isStartingDeck
      ? `Estude ${sessionCount} ${sessionCount === 1 ? 'cartão novo' : 'cartões novos'} deste baralho no seu ritmo.`
      : `Faltam ${nextUnit.newCount} ${nextUnit.newCount === 1 ? 'cartão' : 'cartões'} para concluir a etapa de hoje deste baralho.`,
    ctaLabel: `Estudar agora (${sessionCount})`,
    recommendedDeckId: nextUnit.id,
    allReviewed: false,
    nextScheduledDeckTitle: null,
    nextScheduledDueMs: null,
  };
}

function buildCalendarStats(activeAll, revlog, nowMs) {
  const baseDate = new Date(nowMs);
  const activityHeatmap = [];

  for (let i = 27; i >= 0; i--) {
    const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() - i);
    const dayKey = getLocalDateKey(d.getTime());
    const logs = (revlog || []).filter(
      (l) => getLocalDateKey(Number(l.reviewed_at_ms || 0)) === dayKey,
    );
    activityHeatmap.push({
      date: dayKey,
      label: d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''),
      dayNumber: d.getDate(),
      reviews: logs.length,
      xp: logs.reduce((s, l) => s + (l.xp_earned || 0), 0),
    });
  }

  const startOfTomorrow = new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + 1,
  ).getTime();

  const forecast7Days = [];
  for (let offset = 0; offset < 7; offset++) {
    const d = new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate() + offset,
    );

    let dueCount = 0;
    if (offset === 0) {
      dueCount = activeAll.filter((c) => {
        if (isCardBuriedToday(c, nowMs)) return false;
        if (c.state === 'new') {
          return Number(c.scheduled_new_ms || 0) <= startOfTomorrow - 1;
        }
        return Number(c.due_ms || 0) <= startOfTomorrow - 1;
      }).length;
    } else if (offset === 1) {
      const winStart = startOfTomorrow;
      const winEnd = winStart + DAY_MS - 1;
      dueCount = activeAll.filter((c) => {
        const targetTs =
          c.state === 'new' ? Number(c.scheduled_new_ms || 0) : Number(c.due_ms || 0);
        if (isCardBuriedToday(c, nowMs) && targetTs <= winEnd) return true;
        return targetTs >= winStart && targetTs <= winEnd;
      }).length;
    } else {
      const winStart = startOfTomorrow + (offset - 1) * DAY_MS;
      const winEnd = winStart + DAY_MS - 1;
      dueCount = activeAll.filter((c) => {
        if (isCardBuriedToday(c, nowMs)) return false;
        const targetTs =
          c.state === 'new' ? Number(c.scheduled_new_ms || 0) : Number(c.due_ms || 0);
        return targetTs >= winStart && targetTs <= winEnd;
      }).length;
    }

    forecast7Days.push({
      date: getLocalDateKey(d.getTime()),
      label:
        offset === 0
          ? 'Hoje'
          : offset === 1
            ? 'Amanhã'
            : d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''),
      dueCount,
      estimatedMinutes: dueCount === 0 ? 0 : Math.max(1, Math.ceil(dueCount * 0.45)),
    });
  }

  return {
    activityHeatmap,
    last7Days: activityHeatmap.slice(-7),
    forecast7Days,
  };
}

addRoute(
  ({ pathname, method }) => pathname === '/api/bootstrap' && method === 'GET',
  async ({ nowMs, state }) => {
    let stateMutated = false;

    const expiredVac = autoExpireVacationIfNeeded(state, nowMs);
    if (expiredVac.resumed) stateMutated = true;

    const vacActive = isVacationActive(state, nowMs);
    if (!vacActive) {
      const norm = normalizeProfileDailyState(state.profile, nowMs);
      if (norm.changed) {
        state.profile.streak_days = norm.streak_days;
        state.profile.xp_today = norm.xp_today;
        state.profile.last_study_date = norm.last_study_date;
        stateMutated = true;
      }
    } else if (state.vacation?.frozenStreak) {
      state.profile.streak_days = Math.max(
        Number(state.profile.streak_days || 0),
        Number(state.vacation.frozenStreak || 0),
      );
    }

    if (stateMutated) {
      await saveStateAsync(state);
    }

    const weakSet = buildRecentWeakCardSet(state.revlog);
    const deckExamMap = Object.fromEntries(
      state.decks.map((d) => [d.id, Boolean(d.exam_mode)]),
    );
    const startOfTomorrowMs = (() => {
      const bd = new Date(nowMs);
      return new Date(bd.getFullYear(), bd.getMonth(), bd.getDate() + 1, 6, 0, 0, 0).getTime();
    })();

    // Indexação O(N) em 1 única passada: evita O(D * C) de filtrar todos os cartões por cada baralho!
    const cardsByDeckId = new Map();
    const hydratedAll = new Array(state.cards.length);
    const activeAll = [];
    let weakCardsCount = 0;

    for (let i = 0; i < state.cards.length; i++) {
      const rawCard = state.cards[i];
      const hc = hydrateLocalCard(rawCard, nowMs, deckExamMap[rawCard.deck_id] ? 0.95 : 0.9, {
        skipIntervalPreview: true,
      });
      hydratedAll[i] = hc;
      let dBucket = cardsByDeckId.get(hc.deck_id);
      if (!dBucket) {
        dBucket = [];
        cardsByDeckId.set(hc.deck_id, dBucket);
      }
      dBucket.push(hc);
      if (!hc.suspended) {
        activeAll.push(hc);
        if (hc.lapses >= 1 || hc.leeched || hc.difficulty >= 7.0 || weakSet.has(hc.id)) {
          weakCardsCount++;
        }
      }
    }

    const decks = state.decks.map((d) =>
      buildDeckSummary(d, cardsByDeckId.get(d.id) || [], weakSet, nowMs, startOfTomorrowMs),
    );
    const workload = analyzeWorkload(state, activeAll, nowMs);
    const vacationInfo = vacActive
      ? { ...state.vacation, active: true }
      : { active: false };
    const mentor = buildTodayRecommendation(decks, workload, vacationInfo);

    const examPlans = evaluateAllExamPlans(state, nowMs);
    const weakNotebook = buildWeakNotebookSummary(state.cards, state.decks, state.revlog, nowMs);
    const evolution = buildPersonalEvolutionSummary(
      state.cards,
      state.decks,
      state.revlog,
      nowMs,
      16,
    );

    const deckObjMap = Object.fromEntries(decks.map((d) => [d.id, d]));
    const deckCategoryMap = Object.fromEntries(decks.map((d) => [d.id, d.category || 'Geral']));
    const categoriesSet = new Set(decks.map((d) => d.category || 'Geral').filter(Boolean));
    const tagsSet = new Set();
    const cardSummaries = activeAll.map((c) => {
      const safeTags = Array.isArray(c.tags) ? c.tags : [];
      safeTags.forEach((t) => tagsSet.add(t));
      return {
        id: c.id,
        deck_id: c.deck_id,
        category: deckCategoryMap[c.deck_id] || 'Geral',
        tags: safeTags,
        card_type: c.card_type,
        has_visual: Boolean(
          c.card_type === 'html_interactive' ||
            c.image_url ||
            c.image_svg ||
            c.molecule_3d ||
            (Array.isArray(c.mindmap?.branches) && c.mindmap.branches.length > 0) ||
            (typeof c.mindmap === 'string' && c.mindmap.includes('"branches"')),
        ),
        is_language: isLanguageSubjectCard(c, deckObjMap[c.deck_id] || null),
        is_theoretical: isTheoreticalWordBankCard(c, deckObjMap[c.deck_id] || null),
        is_mental_speed: Boolean(
          c.is_mental_speed ||
            c.mental_answer ||
            (Array.isArray(c.mental_steps) && c.mental_steps.length > 0),
        ),
        has_mental_content: isMentalSpeedCandidate(c),
        is_weak: Boolean(
          c.lapses >= 1 || c.leeched || Number(c.difficulty || 0) >= 7.0 || weakSet.has(c.id),
        ),
        state: c.state,
        isDue: c.isDue,
      };
    });

    const { activityHeatmap, last7Days, forecast7Days } = buildCalendarStats(
      activeAll,
      state.revlog,
      nowMs,
    );

    // Métricas detalhadas de hoje + mapa anual completo (para modo Onigiri Bento e Estatísticas)
    const todayKey = getLocalDateKey(nowMs);
    const yearlyActivity = {};
    let todayReviewsCount = 0;
    let todayTotalMs = 0;
    let recentTotalCount = 0;
    let recentPassedCount = 0;
    const revList = Array.isArray(state.revlog) ? state.revlog : [];

    for (let i = 0; i < revList.length; i++) {
      const entry = revList[i];
      const ts = Number(entry.reviewed_at_ms || 0);
      if (ts > 0) {
        const dk = getLocalDateKey(ts);
        yearlyActivity[dk] = (yearlyActivity[dk] || 0) + 1;
        if (dk === todayKey) {
          todayReviewsCount += 1;
          todayTotalMs += Math.min(180000, Math.max(800, Number(entry.response_time_ms || 4500)));
        }
      }
      if (i >= Math.max(0, revList.length - 200)) {
        recentTotalCount += 1;
        if (entry.correct !== false && Number(entry.rating || 3) >= 2) {
          recentPassedCount += 1;
        }
      }
    }

    const retentionPct =
      recentTotalCount > 0 ? Math.round((recentPassedCount / recentTotalCount) * 100) : 0;
    const timeMinutesToday = Math.round((todayTotalMs / 60000) * 10) / 10;
    const paceSecPerCard =
      todayReviewsCount > 0 ? Math.round((todayTotalMs / todayReviewsCount / 1000) * 10) / 10 : 0;

    return jsonResponse({
      profile: {
        ...state.profile,
        auto_pace_workload:
          state.profile.auto_pace_workload === undefined
            ? true
            : Boolean(state.profile.auto_pace_workload),
        cognitive_progression:
          state.profile.cognitive_progression === undefined
            ? true
            : Boolean(state.profile.cognitive_progression),
      },
      mentor,
      workload,
      buriedTodayCount: workload.buriedTodayCount || 0,
      vacation: vacationInfo,
      examPlans,
      weakNotebook,
      evolution,
      trashSummary: getTrashSummary(state, nowMs),
      materialsSummary: {
        totalCount: Array.isArray(state.materials) ? state.materials.length : 0,
        folders: Array.isArray(state.materialFolders) ? state.materialFolders : [],
        items: (state.materials || []).map((m) => ({
          id: m.id,
          title: m.title,
          folder: m.folder || '',
          kind: m.kind || 'html',
          pinned: Boolean(m.pinned),
          sizeBytes: Number(m.sizeBytes || 0),
          updated_at_ms: Number(m.updated_at_ms || m.created_at_ms || nowMs),
        })),
      },
      decks,
      folderMeta: state.folderMeta || {},
      templates: INTERACTIVE_HTML_TEMPLATES,
      arenaMeta: {
        categories: Array.from(categoriesSet),
        tags: Array.from(tagsSet).sort(),
        cardSummaries,
      },
      lanUrls: [],
      stats: {
        totalCards: activeAll.length,
        suspendedCards: hydratedAll.length - activeAll.length,
        buriedTodayCount: workload.buriedTodayCount || 0,
        totalHtmlCards: activeAll.filter((c) => c.card_type === 'html_interactive').length,
        totalReviews: state.revlog.length,
        weakCardsCount,
        todayMetrics: {
          retentionPct,
          hasReviewHistory: recentTotalCount > 0,
          timeMinutesToday,
          studiedCardsToday: todayReviewsCount,
          paceSecPerCard,
        },
        yearlyActivity,
        stateCounts: {
          dueToday: activeAll.filter(
            (c) =>
              !isCardBuriedToday(c, nowMs) &&
              ((c.state === 'new' && !isCardDeferredNew(c, nowMs)) ||
                (c.state !== 'new' && Number(c.due_ms || 0) <= nowMs)),
          ).length,
          buriedToday: workload.buriedTodayCount || 0,
          fresh: activeAll.filter((c) => c.state === 'new').length,
          learning: activeAll.filter((c) => c.state === 'learning' || c.state === 'relearning').length,
          review: activeAll.filter((c) => c.state === 'review').length,
        },
        memoryBuckets: {
          novo: activeAll.filter((c) => c.state === 'new').length,
          aprendendo: activeAll.filter(
            (c) => c.state === 'learning' || c.state === 'relearning',
          ).length,
          jovem: activeAll.filter((c) => c.state === 'review' && c.interval_days < 14).length,
          maduro: activeAll.filter((c) => c.state === 'review' && c.interval_days >= 14).length,
        },
        last7Days,
        activityHeatmap,
        forecast7Days,
      },
    });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/profile' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const requestedMinutes = Number(body.daily_minutes ?? state.profile.daily_minutes ?? 10);
    const nextDailyMinutes = Number.isFinite(requestedMinutes)
      ? Math.max(5, Math.min(180, Math.round(requestedMinutes)))
      : 10;
    const requestedCardLimit = Number(body.daily_card_limit);
    const nextDailyCardLimit =
      body.daily_card_limit !== undefined
        ? Number.isFinite(requestedCardLimit) && requestedCardLimit >= 10
          ? Math.min(300, Math.round(requestedCardLimit))
          : 0
        : state.profile.daily_card_limit || 0;

    const incomingName = typeof body.name === 'string' ? body.name.trim() : '';
    const existingRealName =
      state.profile.name && state.profile.name !== 'Estudante' ? state.profile.name : '';
    const resolvedName =
      incomingName && incomingName !== 'Estudante'
        ? incomingName
        : existingRealName || incomingName || 'Estudante';

    const incomingGoal = typeof body.study_goal === 'string' ? body.study_goal.trim() : '';
    const resolvedGoal =
      incomingGoal || state.profile.study_goal || 'Aprender com clareza e constância';

    // Preferências são attribution-safe: o cliente nunca pode gravar XP, ofensiva,
    // datas de estudo, coroas, papéis administrativos ou timestamps do servidor.
    const profilePatch = {};
    for (const key of [
      'auto_grade_enabled',
      'auto_pace_workload',
      'cognitive_progression',
      'bury_siblings',
      'relaxed_mode',
    ]) {
      if (body[key] !== undefined) profilePatch[key] = Boolean(body[key]);
    }
    state.profile = {
      ...state.profile,
      ...profilePatch,
      name: resolvedName,
      study_goal: resolvedGoal,
      daily_minutes: nextDailyMinutes,
      daily_card_limit: nextDailyCardLimit,
      daily_xp_goal: Math.max(30, nextDailyMinutes * 6),
      onboarding_completed: true,
      updated_at_ms: nowMs,
    };
    await saveStateAsync(state);
    return jsonResponse({ ok: true, profile: state.profile });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/profile/reset-progress' && method === 'POST',
  async ({ nowMs, state }) => {
    state.profile.xp_total = 0;
    state.profile.xp_today = 0;
    state.profile.streak_days = 0;
    state.profile.last_study_date = '';
    state.profile.xp_undo_at_ms = nowMs;
    state.profile.updated_at_ms = nowMs;
    state.revlog = (state.revlog || []).map((r) => ({ ...r, xp_earned: 0 }));
    await saveStateAsync(state);
    return jsonResponse({ ok: true, profile: state.profile });
  },
);
