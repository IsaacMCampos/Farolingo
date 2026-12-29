import { redistributeWorkloadAcrossDays, releaseDeferredCardsForDeck, undoLastWorkloadRedistribution } from '../../core/workload-balancer.js';
import { addRoute } from '../router.js';
import { jsonResponse, saveStateAsync } from '../storage.js';

/**
 * ============================================================================
 * FAROLINGO — Rotas de Redistribuição de Carga de Estudo
 * Arquivo: js/api/routes/13-workload.js
 * ============================================================================
 *
 * Endpoints locais (processados em memória + IndexedDB):
 *   - POST /api/workload/redistribute  -> Distribui o excesso nos próximos dias
 *   - POST /api/workload/undo          -> Desfaz a última distribuição
 *   - POST /api/workload/release-deck  -> Adianta cartões agendados de um baralho
 *   - POST /api/workload/budget        -> Ajusta o limite confortável por dia
 */
addRoute(
  ({ pathname, method }) => pathname === '/api/workload/redistribute' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const result = redistributeWorkloadAcrossDays(
      state,
      {
        days: body?.days || 5,
        keepToday: body?.keepToday ?? null,
      },
      nowMs,
    );
    await saveStateAsync(state);
    return jsonResponse({ ok: true, ...result });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/workload/undo' && method === 'POST',
  async ({ nowMs, state }) => {
    const result = undoLastWorkloadRedistribution(state, nowMs);
    await saveStateAsync(state);
    return jsonResponse({ ok: true, ...result });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/workload/release-deck' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const result = releaseDeferredCardsForDeck(
      state,
      body?.deckId,
      body?.maxCards || null,
      nowMs,
    );
    await saveStateAsync(state);
    return jsonResponse({ ok: true, ...result });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/workload/budget' && method === 'POST',
  async ({ body, nowMs, state }) => {
    if (body?.dailyCardLimit !== undefined) {
      const val = Number(body.dailyCardLimit);
      state.profile.daily_card_limit = val >= 10 ? Math.min(300, Math.round(val)) : 0;
    }
    if (body?.autoPaceWorkload !== undefined) {
      state.profile.auto_pace_workload = Boolean(body.autoPaceWorkload);
    }
    state.profile.updated_at_ms = nowMs;
    await saveStateAsync(state);
    return jsonResponse({ ok: true, profile: state.profile });
  },
);
