import { moveCardsToTrash } from '../../core/trash-bin.js';
import { addRoute } from '../router.js';
import { jsonResponse, saveStateAsync } from '../storage.js';

addRoute(
  ({ pathname, method }) =>
    pathname.startsWith('/api/cards/') &&
    !pathname.startsWith('/api/cards/batch') &&
    method === 'DELETE',
  async ({ pathname, nowMs, state }) => {
    const cardId = Number(pathname.split('/')[3]);
    const moved = moveCardsToTrash(state, [cardId], nowMs);
    await saveStateAsync(state);
    return jsonResponse({ ok: true, movedToTrash: moved > 0 });
  },
);
