import { moveDecksToTrash } from '../../core/trash-bin.js';
import { addRoute } from '../router.js';
import { jsonResponse, saveStateAsync } from '../storage.js';

addRoute(
  ({ pathname, method }) => pathname.startsWith('/api/decks/') && method === 'DELETE',
  async ({ pathname, nowMs, state }) => {
    const deckId = Number(pathname.split('/')[3]);
    const moved = moveDecksToTrash(state, [deckId], nowMs);
    await saveStateAsync(state);
    return jsonResponse({ ok: true, movedToTrash: moved > 0 });
  },
);
