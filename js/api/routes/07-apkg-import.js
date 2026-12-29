import { importApkgInBrowser } from '../../apkg/apkg-import.js';
import { addRoute } from '../router.js';
import { createSafetySnapshot, jsonResponse, saveStateAsync } from '../storage.js';

// Importação .apkg 100% no navegador via SQLite WebAssembly (com snapshot de segurança e resumo)!
addRoute(
  ({ pathname, method }) => pathname === '/api/import/apkg' && method === 'POST',
  async ({ options, nowMs, state }) => {
    try {
      const formData = options.body;
      const file = formData?.get ? formData.get('file') : null;
      if (!file) return jsonResponse({ error: 'Arquivo .apkg não encontrado.' }, 400);
      const buf = await file.arrayBuffer();
      const parsed = await importApkgInBrowser(buf, file.name.replace(/\.apkg$/i, ''));

      const safetySnapshot = await createSafetySnapshot(`Antes de importar ${file.name || '.apkg'}`).catch(
        () => null,
      );

      const deckIdByPath = {};
      let createdDecksCount = 0;
      let reusedDecksCount = 0;

      function getOrMakeSubdeck(rawPath) {
        const cleanPath = String(rawPath || parsed.title || 'Importado Anki')
          .split('::')
          .map((s) => s.trim())
          .filter(Boolean)
          .join('::');
        if (deckIdByPath[cleanPath]) return deckIdByPath[cleanPath];
        const existing = (state.decks || []).find(
          (d) =>
            String(d.title || '')
              .split('::')
              .map((s) => s.trim())
              .filter(Boolean)
              .join('::')
              .toLowerCase() === cleanPath.toLowerCase(),
        );
        if (existing) {
          existing.updated_at_ms = nowMs;
          deckIdByPath[cleanPath] = existing.id;
          reusedDecksCount++;
          return existing.id;
        }
        const id = state.nextDeckId++;
        const slug = `apkg-${nowMs}-${Object.keys(deckIdByPath).length}`;
        state.decks.push({
          id,
          uid: slug,
          slug,
          title: cleanPath,
          description: parsed.description,
          category: cleanPath.includes('::') ? cleanPath.split('::')[0] : 'Importado Anki',
          icon: '📦',
          color: '#0ea5e9',
          unit_order: state.decks.length + 1,
          crowns: 0,
          created_at: nowMs,
          updated_at_ms: nowMs,
        });
        deckIdByPath[cleanPath] = id;
        createdDecksCount++;
        return id;
      }

      const existingCardSigs = new Set(
        (state.cards || []).map(
          (c) => `${c.deck_id}:::${String(c.front || '').trim()}:::${String(c.back || '').trim()}`,
        ),
      );

      let addedCount = 0;
      let skippedDuplicatesCount = 0;

      for (const c of parsed.cards) {
        const targetId = getOrMakeSubdeck(c.deck_path || parsed.title);
        const sig = `${targetId}:::${String(c.front || '').trim()}:::${String(c.back || '').trim()}`;
        if (existingCardSigs.has(sig)) {
          skippedDuplicatesCount++;
          continue;
        }
        existingCardSigs.add(sig);
        const hasReviewHistory = Number(c.reps || 0) > 0 || (c.state && c.state !== 'new');
        const newCardId = state.nextCardId++;
        state.cards.push({
          ...c,
          id: newCardId,
          uid: c.uid || `card-${nowMs}-${newCardId}`,
          deck_id: targetId,
          suspended: Boolean(c.suspended),
          taught: c.taught !== undefined ? Boolean(c.taught) : hasReviewHistory,
          due_ms: Number.isFinite(Number(c.due_ms)) && Number(c.due_ms) > 0 ? Number(c.due_ms) : nowMs,
          last_review_ms: Number(c.last_review_ms || 0),
          leeched: c.leeched !== undefined ? c.leeched : Number(c.lapses || 0) >= 6 ? 1 : 0,
          created_at_ms: nowMs,
          updated_at_ms: nowMs,
          fsrs_updated_at_ms: nowMs,
        });
        addedCount++;
      }
      await saveStateAsync(state);
      return jsonResponse({
        ok: true,
        deckId: Object.values(deckIdByPath)[0] || null,
        title: parsed.title,
        importedCount: addedCount,
        skippedDuplicatesCount,
        createdDecksCount,
        reusedDecksCount,
        stats: parsed.stats || null,
        safetySnapshotId: safetySnapshot?.id || null,
      });
    } catch (err) {
      return jsonResponse({ error: err.message || 'Erro ao abrir .apkg no navegador.' }, 400);
    }
  },
);
