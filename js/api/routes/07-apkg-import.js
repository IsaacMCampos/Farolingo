import { importApkgInBrowser } from '../../apkg/apkg-import.js';
import { generateUniqueStableId } from '../../core/identity.js';
import { findDecksByExactPath, normDeckPath } from '../helpers.js';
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

      const deckIdByPath = new Map();
      let createdDecksCount = 0;
      let reusedDecksCount = 0;

      function getOrMakeSubdeck(rawPath) {
        const cleanPath = normDeckPath(rawPath || parsed.title || 'Importado Anki');
        if (deckIdByPath.has(cleanPath)) return deckIdByPath.get(cleanPath);
        const exactMatches = findDecksByExactPath(state.decks, cleanPath);
        if (exactMatches.length > 1) {
          const error = new Error(`Caminho de baralho ambíguo no APKG: ${cleanPath}.`);
          error.code = 'STATE_INTEGRITY_ERROR';
          throw error;
        }
        const existing = exactMatches[0] || null;
        if (existing) {
          existing.updated_at_ms = nowMs;
          deckIdByPath.set(cleanPath, existing.id);
          reusedDecksCount++;
          return existing.id;
        }
        const id = state.nextDeckId++;
        const uid = generateUniqueStableId('deck', state.decks, 'uid');
        const slug = generateUniqueStableId('deck', state.decks, 'slug');
        state.decks.push({
          id,
          uid,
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
        deckIdByPath.set(cleanPath, id);
        createdDecksCount++;
        return id;
      }

      // Valida todos os caminhos e UIDs antes de qualquer escrita no estado.
      const seenApkgCardUids = new Set();
      for (const card of parsed.cards || []) {
        const cleanPath = normDeckPath(card?.deck_path || parsed.title || 'Importado Anki');
        if (findDecksByExactPath(state.decks, cleanPath).length > 1) {
          const error = new Error(`Caminho de baralho ambíguo no APKG: ${cleanPath}.`);
          error.code = 'STATE_INTEGRITY_ERROR';
          throw error;
        }
        const uid = String(card?.uid || '').trim();
        if (uid) {
          if (seenApkgCardUids.has(uid)) {
            const error = new Error(`UID de cartão duplicado no APKG: ${uid}.`);
            error.code = 'STATE_INTEGRITY_ERROR';
            throw error;
          }
          seenApkgCardUids.add(uid);
        }
      }
      const safetySnapshot = await createSafetySnapshot(`Antes de importar ${file.name || '.apkg'}`).catch(
        () => null,
      );

      const existingCardByUid = new Map();
      for (const card of state.cards || []) {
        if (!card?.uid) continue;
        const uid = String(card.uid);
        existingCardByUid.set(uid, existingCardByUid.has(uid) ? null : card);
      }
      for (const card of parsed.cards || []) {
        const uid = String(card?.uid || '').trim();
        if (uid && existingCardByUid.get(uid) === null) {
          const error = new Error(`UID de cartão ambíguo no estado: ${uid}.`);
          error.code = 'STATE_INTEGRITY_ERROR';
          throw error;
        }
      }
      const existingCardSigs = new Set(
        (state.cards || []).filter((c) => !c.uid).map(
          (c) => `${c.deck_id}:::${String(c.front || '').trim()}:::${String(c.back || '').trim()}`,
        ),
      );

      let addedCount = 0;
      let skippedDuplicatesCount = 0;

      for (const c of parsed.cards) {
        const importedUid = String(c.uid || '').trim();
        const existingUidCard = importedUid ? existingCardByUid.get(importedUid) || null : null;
        const targetId = getOrMakeSubdeck(c.deck_path || parsed.title);
        if (existingUidCard) {
          existingUidCard.deck_id = targetId;
          existingUidCard.updated_at_ms = nowMs;
          continue;
        }
        const sig = `${targetId}:::${String(c.front || '').trim()}:::${String(c.back || '').trim()}`;
        if (!importedUid && existingCardSigs.has(sig)) {
          skippedDuplicatesCount++;
          continue;
        }
        if (!importedUid) existingCardSigs.add(sig);
        const hasReviewHistory = Number(c.reps || 0) > 0 || (c.state && c.state !== 'new');
        const newCardId = state.nextCardId++;
        const uid = importedUid || generateUniqueStableId('card', state.cards, 'uid');
        const inserted = {
          ...c,
          id: newCardId,
          uid,
          deck_id: targetId,
          suspended: Boolean(c.suspended),
          taught: c.taught !== undefined ? Boolean(c.taught) : hasReviewHistory,
          due_ms: Number.isFinite(Number(c.due_ms)) && Number(c.due_ms) > 0 ? Number(c.due_ms) : nowMs,
          last_review_ms: Number(c.last_review_ms || 0),
          leeched: c.leeched !== undefined ? c.leeched : Number(c.lapses || 0) >= 6 ? 1 : 0,
          created_at_ms: nowMs,
          updated_at_ms: nowMs,
          fsrs_updated_at_ms: nowMs,
        };
        state.cards.push(inserted);
        if (importedUid) existingCardByUid.set(importedUid, inserted);
        addedCount++;
      }
      await saveStateAsync(state);
      return jsonResponse({
        ok: true,
        deckId: deckIdByPath.values().next().value || null,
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
