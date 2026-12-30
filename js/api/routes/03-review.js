import { buryNoteSiblingsToday, isCardBuriedToday } from '../../core/anki-power-features.js';
import { autoGradePerformance, recordStudyOnProfile, scheduleCard } from '../../core/fsrs.js';
import { generateUniqueStableId } from '../../core/identity.js';
import { addRoute } from '../router.js';
import { hydrateLocalCard, jsonResponse, saveStateAsync } from '../storage.js';

function rememberReviewSnapshot(state, key, cardId, snapshot) {
  if (!key) return;
  if (!state.reviewSnapshots || typeof state.reviewSnapshots !== 'object') {
    state.reviewSnapshots = {};
  }
  state.reviewSnapshots[String(key)] = { cardId: Number(cardId), snapshot };
  const keys = Object.keys(state.reviewSnapshots);
  if (keys.length > 200) delete state.reviewSnapshots[keys[0]];
}

function validManualRating(value) {
  if (value === null || value === undefined || value === '') return true;
  const rating = Number(value);
  return Number.isInteger(rating) && rating >= 1 && rating <= 4;
}

function nextRevlogEntryId(state) {
  const used = new Set(
    (state.revlog || [])
      .map((entry) => Number(entry?.id))
      .filter((id) => Number.isSafeInteger(id) && id >= 0),
  );
  const persistedNext = Number(state.nextRevlogId || 0);
  let candidate = Math.max(Number.isSafeInteger(persistedNext) ? persistedNext : 0, 1);
  for (const id of used) candidate = Math.max(candidate, id + 1);
  while (used.has(candidate)) candidate += 1;
  state.nextRevlogId = candidate + 1;
  return candidate;
}

addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') && pathname.endsWith('/taught') && method === 'POST',
  async ({ pathname, body, nowMs, state }) => {
    if (body?.freeReview) {
      return jsonResponse({ ok: true, xpEarned: 0, freeReview: true });
    }
    const id = Number(pathname.split('/')[3]);
    const target = state.cards.find((c) => c.id === id);
    if (!target) return jsonResponse({ error: 'Cartão não encontrado.' }, 404);
    if (state.profile?.auto_grade_enabled === false) {
      return jsonResponse({ error: 'Avaliação automática desativada; rating manual é obrigatório.' }, 400);
    }
    if (!state.taughtReceipts || typeof state.taughtReceipts !== 'object') {
      state.taughtReceipts = {};
    }
    const receiptKey = String(target.uid || target.id);
    if (target.taught || state.taughtReceipts[receiptKey]) {
      return jsonResponse({ ok: true, xpEarned: 0, alreadyTaught: true });
    }
    target.taught = true;
    target.fsrs_updated_at_ms = nowMs;
    state.taughtReceipts[receiptKey] = nowMs;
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
    if (!validManualRating(body.manualRating)) {
      return jsonResponse({ error: 'Rating deve ser um número inteiro entre 1 e 4.' }, 400);
    }

    if (!state.reviewReceipts || typeof state.reviewReceipts !== 'object') {
      state.reviewReceipts = {};
    }
    if (!body.freeReview && state.profile?.auto_grade_enabled === false && !body.manualRating) {
      return jsonResponse({ error: 'Avaliação automática desativada; rating manual é obrigatório.' }, 400);
    }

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

    const requestKey = typeof body.reviewId === 'string' ? body.reviewId.slice(0, 180) : '';
    if (requestKey && state.reviewReceipts?.[requestKey]?.response) {
      const receipt = state.reviewReceipts[requestKey];
      if (Number(receipt.cardId) !== card.id) {
        return jsonResponse({ error: 'reviewId já foi usado para outro cartão.' }, 409);
      }
      return jsonResponse(receipt.response);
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
    const previousProfile = { ...state.profile };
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
      const consolidationKey = String(
        body.visitId ||
          (recentRevIdx >= 0
            ? `card:${card.id}:rev:${state.revlog[recentRevIdx].rev_uid || state.revlog[recentRevIdx].id}`
            : `card:${card.id}:visit:${body.visitId || 'unknown'}`),
      );
      if (!state.consolidationReceipts || typeof state.consolidationReceipts !== 'object') {
        state.consolidationReceipts = {};
      }
      if (state.consolidationReceipts[consolidationKey]?.response) {
        const receipt = state.consolidationReceipts[consolidationKey];
        if (Number(receipt.cardId) !== card.id) {
          return jsonResponse({ error: 'visitId já foi usado para outro cartão.' }, 409);
        }
        return jsonResponse(receipt.response);
      }
      const prevRevlogSnapshot =
        recentRevIdx >= 0 ? { ...state.revlog[recentRevIdx], index: recentRevIdx } : null;
      const previousRevlog = recentRevIdx >= 0 ? {
        id: state.revlog[recentRevIdx].id,
        rating: state.revlog[recentRevIdx].rating,
        correct: state.revlog[recentRevIdx].correct,
        xp_earned: state.revlog[recentRevIdx].xp_earned,
        response_time_ms: state.revlog[recentRevIdx].response_time_ms,
      } : null;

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
      const consolidationSnapshot = {
        ...prevCardState,
        cardId: card.id,
        consolidationOnly: true,
        consolidationKey,
        xpAwarded: xpDelta,
        revlogId: null,
        revUid: undefined,
        prevRevlogSnapshot,
        previousRevlog,
        previousProfile,
        previousDeckCrowns: prevDeckCrowns,
        autoBuriedSiblingIds: [],
      };
      rememberReviewSnapshot(state, consolidationKey, card.id, consolidationSnapshot);
      const responseBody = {
        ok: true,
        evaluation: { ...autoEval, xpAwarded: xpDelta },
        scheduled: sched,
        card: hydrateLocalCard(card, nowMs, desiredRetention),
        buriedSiblingsCount: 0,
        prevSnapshot: consolidationSnapshot,
      };
      state.consolidationReceipts[consolidationKey] = {
        response: responseBody,
        cardId: card.id,
      };
      if (requestKey) {
        state.reviewReceipts[requestKey] = {
          response: responseBody,
          snapshotKey: consolidationKey,
          cardId: card.id,
        };
      }
      await saveStateAsync(state);
      return jsonResponse(responseBody);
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
    const revEntryId = nextRevlogEntryId(state);
    const revUid = generateUniqueStableId('rev', state.revlog, 'rev_uid');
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

    const reviewSnapshot = {
      ...prevCardState,
      cardId: card.id,
      xpAwarded: autoEval.xpAwarded,
      revlogId: revEntryId,
      revUid,
      reviewedAtMs: nowMs,
      previousProfile,
      previousDeckCrowns: prevDeckCrowns,
      autoBuriedSiblingIds,
    };
    rememberReviewSnapshot(state, revUid, card.id, reviewSnapshot);
    const responseBody = {
      ok: true,
      evaluation: autoEval,
      scheduled: sched,
      card: hydrateLocalCard(card, nowMs, desiredRetention),
      buriedSiblingsCount: autoBuriedSiblingIds.length,
      prevSnapshot: reviewSnapshot,
    };
    if (requestKey) {
      state.reviewReceipts[requestKey] = {
        response: responseBody,
        snapshotKey: revUid,
        cardId: card.id,
      };
    }
    await saveStateAsync(state);
    return jsonResponse(responseBody);
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/review/undo' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const card = state.cards.find((c) => c.id === Number(body.cardId));
    const clientSnapshot = body.prevSnapshot;
    const requestedKey = String(
      body.reviewUid || clientSnapshot?.revUid || clientSnapshot?.consolidationKey || '',
    );
    const requestedUndoGuardKey =
      requestedKey || (clientSnapshot?.revlogId ? `revid:${clientSnapshot.revlogId}` : '');

    // O tombstone permanece após o primeiro undo. Assim uma replay não depende
    // do snapshot, que já foi removido, para ser reconhecido como já desfeito.
    if (
      requestedUndoGuardKey &&
      state.deletedRevlogSigs?.[`undo_done:${requestedUndoGuardKey}`]
    ) {
      return jsonResponse({ error: 'Esta resposta já foi desfeita.' }, 409);
    }

    const serverReceipt = requestedKey ? state.reviewSnapshots?.[requestedKey] : null;
    if (!card || !clientSnapshot || !serverReceipt?.snapshot) {
      return jsonResponse({ error: 'Snapshot de desfazer não encontrado ou inválido.' }, 400);
    }
    if (Number(serverReceipt.cardId) !== card.id) {
      return jsonResponse({ error: 'Snapshot não corresponde ao cartão informado.' }, 400);
    }

    // O estado anterior é recuperado exclusivamente do registro do servidor; campos
    // prevProfileState/prevDeckCrowns enviados pelo cliente são ignorados.
    const snap = serverReceipt.snapshot;
    const previousProfile = snap.previousProfile;
    if (!previousProfile || typeof previousProfile !== 'object' || Array.isArray(previousProfile)) {
      return jsonResponse({ error: 'Snapshot não contém o perfil anterior válido.' }, 400);
    }
    const allowedProfileFields = [
      'xp_total', 'xp_today', 'xp_week', 'xp_month', 'streak_days',
      'study_minutes_today', 'cards_reviewed_today', 'consecutive_days', 'best_streak',
    ];
    const restoredProfile = {};
    for (const key of allowedProfileFields) {
      if (previousProfile[key] === undefined) continue;
      const value = Number(previousProfile[key]);
      if (Number.isFinite(value)) restoredProfile[key] = Math.max(0, value);
    }
    if (previousProfile.last_study_date !== undefined) {
      const date = previousProfile.last_study_date;
      if (date === '' || (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))) {
        restoredProfile.last_study_date = date;
      }
    }

    if (!state.deletedRevlogSigs || typeof state.deletedRevlogSigs !== 'object') {
      state.deletedRevlogSigs = {};
    }
    const undoGuardKey =
      requestedKey || snap.revUid || (snap.revlogId ? `revid:${snap.revlogId}` : '');
    if (undoGuardKey && state.deletedRevlogSigs[`undo_done:${undoGuardKey}`]) {
      return jsonResponse({ error: 'Esta resposta já foi desfeita.' }, 409);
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
    if (snap.previousRevlog && typeof snap.previousRevlog === 'object') {
      const targetRev = state.revlog.find((r) => r.id === snap.previousRevlog.id);
      if (targetRev) {
        for (const key of ['rating', 'correct', 'xp_earned', 'response_time_ms']) {
          if (snap.previousRevlog[key] !== undefined) targetRev[key] = snap.previousRevlog[key];
        }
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
      state.revlog = state.revlog.filter(
        (r) => r.id !== snap.revlogId && (!snap.revUid || r.rev_uid !== snap.revUid),
      );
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
    Object.assign(state.profile, restoredProfile, {
      updated_at_ms: nowMs,
      xp_undo_at_ms: nowMs,
    });
    if (deckObj) {
      const previousCrowns = Number(snap.previousDeckCrowns);
      if (Number.isFinite(previousCrowns)) deckObj.crowns = Math.max(0, previousCrowns);
    }
    if (undoGuardKey) {
      state.deletedRevlogSigs[`undo_done:${undoGuardKey}`] = nowMs;
    }
    delete state.reviewSnapshots[requestedKey];
    if (state.reviewReceipts) {
      for (const [key, receipt] of Object.entries(state.reviewReceipts)) {
        if (receipt?.snapshotKey === requestedKey) delete state.reviewReceipts[key];
      }
    }
    if (state.consolidationReceipts) delete state.consolidationReceipts[requestedKey];
    await saveStateAsync(state);
    return jsonResponse({ ok: true, card: hydrateLocalCard(card, nowMs, desiredRetention) });
  },
);
