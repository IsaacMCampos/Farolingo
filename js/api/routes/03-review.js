import { buryNoteSiblingsToday, isCardBuriedToday } from '../../core/anki-power-features.js';
import { autoGradePerformance, recordStudyOnProfile, scheduleCard } from '../../core/fsrs.js';
import { addRoute } from '../router.js';
import { hydrateLocalCard, jsonResponse, saveStateAsync } from '../storage.js';

addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') && pathname.endsWith('/taught') && method === 'POST',
  async ({ pathname, body, nowMs, state }) => {
    if (body?.freeReview) {
      return jsonResponse({ ok: true, xpEarned: 0, freeReview: true });
    }
    const id = Number(pathname.split('/')[3]);
    const target = state.cards.find((c) => c.id === id);
    if (target) {
      target.taught = true;
      target.fsrs_updated_at_ms = nowMs;
    }
    const nextProf = recordStudyOnProfile(state.profile, 4, nowMs);
    Object.assign(state.profile, nextProf, { updated_at_ms: nowMs });
    await saveStateAsync(state);
    return jsonResponse({ ok: true, xpEarned: 4 });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/review' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const card = state.cards.find((c) => c.id === Number(body.cardId));
    if (!card) return jsonResponse({ error: 'Não encontrado' }, 404);

    const isMathOrCalc = /[$\\^_=]|<br\s*\/?>\s*1\)/i.test(
      `${card.front || ''} ${card.back || ''}`,
    );

    const autoGradeOff = state.profile?.auto_grade_enabled === false;
    const autoEval = autoGradePerformance({
      ...body,
      cardState: card.state || 'new',
      manualRating: body.manualRating ? Number(body.manualRating) : null,
      forceManualRating: Boolean(body.forceManualRating || (autoGradeOff && body.manualRating)),
      isMathOrCalc,
    });
    if (body.manualRating && Number(autoEval.rating) !== Number(body.manualRating)) {
      autoEval.autoCalibratedFrom = Number(body.manualRating);
    }

    const deckObjForRetention = state.decks.find((x) => x.id === card.deck_id);
    const desiredRetention = deckObjForRetention?.exam_mode ? 0.95 : 0.9;

    // Modo Revisão Livre: treina cartões fora da data SEM alterar nenhuma estatística, XP ou data do FSRS
    if (body.freeReview) {
      return jsonResponse({
        ok: true,
        freeReview: true,
        evaluation: {
          ...autoEval,
          xpAwarded: 0,
        },
        scheduled: {
          humanInterval: 'mantido (revisão livre)',
          retrievability: 0.95,
        },
        card: hydrateLocalCard(card, nowMs, desiredRetention),
        prevSnapshot: null,
      });
    }

    const deckObj = state.decks.find((x) => x.id === card.deck_id);
    const prevProfileState = {
      xp_total: state.profile.xp_total,
      xp_today: state.profile.xp_today,
      streak_days: state.profile.streak_days,
      last_study_date: state.profile.last_study_date,
    };
    const prevDeckCrowns = deckObj ? Number(deckObj.crowns || 0) : 0;

    const prevCardState = {
      taught: card.taught,
      state: card.state,
      stability: card.stability,
      difficulty: card.difficulty,
      ease_factor: card.ease_factor,
      interval_days: card.interval_days,
      due_ms: card.due_ms,
      scheduled_new_ms: card.scheduled_new_ms || 0,
      last_review_ms: card.last_review_ms,
      reps: card.reps,
      lapses: card.lapses,
      leeched: card.leeched,
    };

    const rating = autoEval.rating;
    const isSameVisitConsolidation = Boolean(
      body.consolidationOnly && !body.manualRating && card.reps > 0,
    );

    if (isSameVisitConsolidation) {
      // Consolidação da mesma visita da sessão guiada: não duplica `reps` nem `revlog`!
      const recentRevIdx = (() => {
        for (let i = state.revlog.length - 1; i >= 0; i--) {
          const r = state.revlog[i];
          if (r.card_id === card.id && nowMs - Number(r.reviewed_at_ms || 0) <= 20 * 60_000) {
            return i;
          }
        }
        return -1;
      })();
      const prevRevlogSnapshot =
        recentRevIdx >= 0 ? { ...state.revlog[recentRevIdx], index: recentRevIdx } : null;

      let sched;
      let xpDelta = 0;
      if (body.correct !== false) {
        xpDelta = Math.min(8, Math.max(2, Math.round((autoEval.xpAwarded || 6) * 0.5)));
        sched = {
          rating,
          state: card.state,
          stability: card.stability,
          difficulty: card.difficulty,
          ease_factor: card.ease_factor,
          interval_days: card.interval_days,
          due_ms: card.due_ms,
          last_review_ms: card.last_review_ms,
          reps: card.reps,
          lapses: card.lapses,
          humanInterval: 'mantido do Frente → Verso',
        };
        if (recentRevIdx >= 0) {
          state.revlog[recentRevIdx].xp_earned =
            Number(state.revlog[recentRevIdx].xp_earned || 0) + xpDelta;
          state.revlog[recentRevIdx].response_time_ms =
            Number(state.revlog[recentRevIdx].response_time_ms || 0) +
            Number(body.responseTimeMs || 0);
        }
      } else {
        // Errou a consolidação logo após o flashcard: rebaixa para reforço curto sem contar 2ª revisão
        xpDelta = 2;
        const nextState = Number(card.reps || 1) <= 1 ? 'learning' : 'relearning';
        const nextStability = Math.max(0.2, Number((Number(card.stability || 1) * 0.6).toFixed(3)));
        const nextDueMs = nowMs + 10 * 60_000;
        sched = {
          rating: 1,
          state: nextState,
          stability: nextStability,
          difficulty: Math.min(10, Number((Number(card.difficulty || 5) + 0.5).toFixed(3))),
          ease_factor: Math.max(1.3, Number((Number(card.ease_factor || 2.5) - 0.15).toFixed(2))),
          interval_days: 0,
          due_ms: nextDueMs,
          last_review_ms: card.last_review_ms || nowMs,
          reps: card.reps,
          lapses: card.lapses,
          humanInterval: '10 minutos',
        };
        Object.assign(card, {
          state: sched.state,
          stability: sched.stability,
          difficulty: sched.difficulty,
          ease_factor: sched.ease_factor,
          interval_days: 0,
          due_ms: sched.due_ms,
          fsrs_updated_at_ms: nowMs,
        });
        if (recentRevIdx >= 0) {
          state.revlog[recentRevIdx].rating = 1;
          state.revlog[recentRevIdx].correct = false;
          state.revlog[recentRevIdx].xp_earned =
            Number(state.revlog[recentRevIdx].xp_earned || 0) + xpDelta;
        }
      }

      const nextProf = recordStudyOnProfile(state.profile, xpDelta, nowMs);
      Object.assign(state.profile, nextProf, { updated_at_ms: nowMs });
      await saveStateAsync(state);
      return jsonResponse({
        ok: true,
        evaluation: { ...autoEval, xpAwarded: xpDelta },
        scheduled: sched,
        card: hydrateLocalCard(card, nowMs, desiredRetention),
        buriedSiblingsCount: 0,
        prevSnapshot: {
          ...prevCardState,
          consolidationOnly: true,
          xpAwarded: xpDelta,
          revlogId: null,
          prevRevlogSnapshot,
          prevProfileState,
          prevDeckCrowns,
          autoBuriedSiblingIds: [],
        },
      });
    }

    const sched = scheduleCard(
      card,
      rating,
      nowMs,
      undefined,
      autoEval.stabilityMultiplier || 1.0,
      desiredRetention,
    );
    Object.assign(card, {
      taught: true,
      state: sched.state,
      stability: sched.stability,
      difficulty: sched.difficulty,
      ease_factor: sched.ease_factor,
      interval_days: sched.interval_days,
      due_ms: sched.due_ms,
      scheduled_new_ms: 0,
      last_review_ms: sched.last_review_ms,
      fsrs_updated_at_ms: nowMs,
      reps: sched.reps,
      lapses: sched.lapses,
      leeched: sched.leeched ?? card.leeched,
    });
    const nextProf = recordStudyOnProfile(state.profile, autoEval.xpAwarded, nowMs);
    Object.assign(state.profile, nextProf, { updated_at_ms: nowMs });
    const revEntryId = nowMs + Math.floor(Math.random() * 1000);
    const revUid = `rev-${card.uid || card.id}-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
    state.revlog.push({
      id: revEntryId,
      rev_uid: revUid,
      card_id: card.id,
      card_uid: card.uid || undefined,
      rating,
      correct: body.correct !== false && rating >= 2,
      response_time_ms: Number(body.responseTimeMs || 0),
      xp_earned: autoEval.xpAwarded,
      reviewed_at_ms: nowMs,
    });
    // Atualiza coroas do baralho
    const dCards = state.cards.filter((x) => x.deck_id === card.deck_id);
    const ratio =
      dCards.length > 0
        ? dCards.filter((x) => x.reps > 0 && x.state === 'review').length / dCards.length
        : 0;
    if (deckObj) {
      const crowns = ratio >= 0.9 ? 3 : ratio >= 0.5 ? 2 : ratio >= 0.2 ? 1 : 0;
      deckObj.crowns = Math.max(deckObj.crowns || 0, crowns);
    }

    // Auto-Bury Siblings (Anki padrão): se o cartão tem irmãos da mesma Nota (`note_id`),
    // oculta os irmãos até amanhã para não dar spoiler da resposta no mesmo dia!
    let autoBuriedSiblingIds = [];
    if (card.note_id && state.profile?.bury_siblings !== false) {
      autoBuriedSiblingIds = state.cards
        .filter(
          (c) =>
            c.id !== card.id &&
            c.note_id &&
            String(c.note_id) === String(card.note_id) &&
            !c.suspended &&
            !isCardBuriedToday(c, nowMs),
        )
        .map((c) => c.id);
      buryNoteSiblingsToday(state.cards, card, nowMs);
    }

    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      evaluation: autoEval,
      scheduled: sched,
      card: hydrateLocalCard(card, nowMs, desiredRetention),
      buriedSiblingsCount: autoBuriedSiblingIds.length,
      prevSnapshot: {
        ...prevCardState,
        cardId: card.id,
        xpAwarded: autoEval.xpAwarded,
        revlogId: revEntryId,
        revUid,
        reviewedAtMs: nowMs,
        prevProfileState,
        prevDeckCrowns,
        autoBuriedSiblingIds,
      },
    });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/review/undo' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const card = state.cards.find((c) => c.id === Number(body.cardId));
    const snap = body.prevSnapshot;
    if (!card || !snap || typeof snap !== 'object') {
      return jsonResponse({ error: 'Dados insuficientes para desfazer.' }, 400);
    }
    if (snap.cardId !== undefined && Number(snap.cardId) !== card.id) {
      return jsonResponse({ error: 'Snapshot não corresponde ao cartão informado.' }, 400);
    }
    if (!state.deletedRevlogSigs || typeof state.deletedRevlogSigs !== 'object') {
      state.deletedRevlogSigs = {};
    }
    // Impede desfazer duas vezes a mesma revisão (idempotência de undo)
    const undoGuardKey =
      snap.revUid || (snap.revlogId ? `revid:${snap.revlogId}` : `consol:${card.id}:${snap.prevRevlogSnapshot?.id || ''}`);
    if (undoGuardKey && state.deletedRevlogSigs[`undo_done:${undoGuardKey}`]) {
      return jsonResponse({ error: 'Esta resposta já foi desfeita.' }, 409);
    }
    if (undoGuardKey) {
      state.deletedRevlogSigs[`undo_done:${undoGuardKey}`] = nowMs;
    }

    const deckObj = state.decks.find((x) => x.id === card.deck_id);
    const desiredRetention = deckObj?.exam_mode ? 0.95 : 0.9;

    Object.assign(card, {
      taught: snap.taught ?? card.taught,
      state: snap.state ?? 'new',
      stability: snap.stability ?? 0,
      difficulty: snap.difficulty ?? 5.0,
      ease_factor: snap.ease_factor ?? 2.5,
      interval_days: snap.interval_days ?? 0,
      due_ms: snap.due_ms ?? 0,
      scheduled_new_ms: snap.scheduled_new_ms ?? 0,
      last_review_ms: snap.last_review_ms ?? 0,
      fsrs_updated_at_ms: Math.max(nowMs, Number(card.fsrs_updated_at_ms || 0) + 1),
      reps: snap.reps ?? 0,
      lapses: snap.lapses ?? 0,
      leeched: snap.leeched ?? 0,
    });
    if (snap.prevRevlogSnapshot && typeof snap.prevRevlogSnapshot === 'object') {
      const targetRev = state.revlog.find((r) => r.id === snap.prevRevlogSnapshot.id);
      if (targetRev) {
        targetRev.rating = snap.prevRevlogSnapshot.rating;
        targetRev.correct = snap.prevRevlogSnapshot.correct;
        targetRev.xp_earned = snap.prevRevlogSnapshot.xp_earned;
        targetRev.response_time_ms = snap.prevRevlogSnapshot.response_time_ms;
      }
    }
    if (snap.revlogId) {
      const targetRev = state.revlog.find((r) => r.id === snap.revlogId);
      const revTs = targetRev?.reviewed_at_ms || snap.reviewedAtMs;
      if (revTs) {
        state.deletedRevlogSigs[`${card.id}:${revTs}`] = nowMs;
      }
      if (snap.revUid) {
        state.deletedRevlogSigs[snap.revUid] = nowMs;
      }
      state.revlog = state.revlog.filter((r) => r.id !== snap.revlogId && (!snap.revUid || r.rev_uid !== snap.revUid));
    }
    if (Array.isArray(snap.autoBuriedSiblingIds) && snap.autoBuriedSiblingIds.length > 0) {
      const siblingSet = new Set(snap.autoBuriedSiblingIds.map(Number));
      for (const sCard of state.cards) {
        if (siblingSet.has(sCard.id)) {
          sCard.buried_until_day = '';
          sCard.fsrs_updated_at_ms = nowMs;
        }
      }
    }
    if (snap.prevProfileState && typeof snap.prevProfileState === 'object') {
      state.profile.xp_total = Math.max(0, Number(snap.prevProfileState.xp_total ?? state.profile.xp_total ?? 0));
      state.profile.xp_today = Math.max(0, Number(snap.prevProfileState.xp_today ?? state.profile.xp_today ?? 0));
      state.profile.streak_days = Math.max(
        0,
        Number(snap.prevProfileState.streak_days ?? state.profile.streak_days ?? 0),
      );
      if (snap.prevProfileState.last_study_date !== undefined) {
        state.profile.last_study_date = snap.prevProfileState.last_study_date;
      }
      state.profile.updated_at_ms = nowMs;
      state.profile.xp_undo_at_ms = nowMs;
    } else {
      const xpDelta = Math.max(0, Number(snap.xpAwarded || 0));
      if (xpDelta > 0) {
        state.profile.xp_total = Math.max(0, (state.profile.xp_total || 0) - xpDelta);
        state.profile.xp_today = Math.max(0, (state.profile.xp_today || 0) - xpDelta);
        state.profile.updated_at_ms = nowMs;
        state.profile.xp_undo_at_ms = nowMs;
      }
    }
    if (deckObj && snap.prevDeckCrowns !== undefined) {
      deckObj.crowns = Math.max(0, Number(snap.prevDeckCrowns || 0));
    }
    await saveStateAsync(state);
    return jsonResponse({ ok: true, card: hydrateLocalCard(card, nowMs, desiredRetention) });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/bonus-xp' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const rawXp = Number(body?.xp ?? 20);
    if (!Number.isFinite(rawXp) || rawXp <= 0) {
      return jsonResponse({ error: 'Valor de bônus XP inválido.' }, 400);
    }
    const xp = Math.max(1, Math.min(50, Math.round(rawXp)));
    const sessionKey = String(body?.sessionKey || '').trim();
    if (sessionKey) {
      if (!Array.isArray(state.profile.claimedBonusSessions)) {
        state.profile.claimedBonusSessions = [];
      }
      if (state.profile.claimedBonusSessions.includes(sessionKey)) {
        return jsonResponse({
          ok: true,
          alreadyClaimed: true,
          xpAdded: 0,
          streakDays: state.profile.streak_days || 0,
        });
      }
      state.profile.claimedBonusSessions = [
        ...state.profile.claimedBonusSessions.slice(-39),
        sessionKey,
      ];
    }
    const nextProf = recordStudyOnProfile(state.profile, xp, nowMs);
    Object.assign(state.profile, nextProf, { hearts: 5, updated_at_ms: nowMs });
    await saveStateAsync(state);
    return jsonResponse({ ok: true, xpAdded: xp, streakDays: nextProf.streak_days });
  },
);
