/**
 * ============================================================================
 * FAROLINGO — Caderno de Erros ("Pontos Fracos"), Quebra de Cartões e Evolução
 * Arquivo: js/core/study-analytics.js
 * ============================================================================
 *
 * Reúne três inteligências pedagógicas limpas:
 *   1) Caderno Automático de Erros (cartões errados nos últimos 7 dias em qualquer pasta)
 *   2) Sugestão automática para dividir um cartão longo/difícil em 2 menores
 *   3) Resumo visual calmo de Evolução Pessoal (constância + firmeza por pasta)
 */

import { registerOnAG } from '../env.js';
import { calculateRetrievability, getLocalDateKey } from './fsrs.js';
import { stripHtmlKeepMath, truncatePreservingMath } from './math-text.js';

const DAY_MS = 86_400_000;

/**
 * Monta o Caderno Automático de Erros ("Pontos Fracos") cruzando todas as pastas:
 * prioriza cartões com erros nos últimos 7 dias ou com ≥ 2 lapsos acumulados.
 */
export function buildWeakNotebookSummary(cards = [], decks = [], revlog = [], nowMs = Date.now()) {
  const cutoff7d = nowMs - 7 * DAY_MS;
  const recentMissCountByCard = {};
  const lastMissAtByCard = {};

  for (const entry of revlog || []) {
    const ts = Number(entry.reviewed_at_ms || 0);
    if (ts < cutoff7d) continue;
    if (entry.rating === 1 || entry.correct === false) {
      const cid = Number(entry.card_id);
      recentMissCountByCard[cid] = (recentMissCountByCard[cid] || 0) + 1;
      lastMissAtByCard[cid] = Math.max(lastMissAtByCard[cid] || 0, ts);
    }
  }

  const deckMap = Object.fromEntries((decks || []).map((d) => [d.id, d]));

  const weakCards = (cards || [])
    .filter((c) => !c.suspended)
    .map((c) => {
      const recentMisses = recentMissCountByCard[c.id] || 0;
      const totalLapses = Number(c.lapses || 0);
      const isFragile = recentMisses >= 1 || totalLapses >= 2 || Boolean(c.leeched);
      if (!isFragile) return null;

      const urgencyScore =
        recentMisses * 10 +
        totalLapses * 4 +
        Number(c.difficulty || 5) +
        (1 - calculateRetrievability(c, nowMs)) * 10;

      return {
        id: c.id,
        deckId: c.deck_id,
        deckTitle: deckMap[c.deck_id]?.title || 'Baralho',
        front: c.front,
        back: c.back,
        recentMisses,
        totalLapses,
        needsSplitSuggestion: recentMisses >= 3 || totalLapses >= 3,
        lastMissAt: lastMissAtByCard[c.id] || Number(c.last_review_ms || 0),
        urgencyScore,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.urgencyScore - a.urgencyScore);

  const folderCounts = {};
  for (const wc of weakCards) {
    const topFolder = String(wc.deckTitle || 'Geral').split('::')[0].trim() || 'Geral';
    folderCounts[topFolder] = (folderCounts[topFolder] || 0) + 1;
  }

  return {
    totalWeakCount: weakCards.length,
    recent7dErrorCount: weakCards.filter((w) => w.recentMisses > 0).length,
    chronicCount: weakCards.filter((w) => w.needsSplitSuggestion).length,
    cardIds: weakCards.map((w) => w.id),
    topCards: weakCards.slice(0, 8),
    folderBreakdown: Object.entries(folderCounts)
      .map(([folder, count]) => ({ folder, count }))
      .sort((a, b) => b.count - a.count),
  };
}

/**
 * Propõe dividir um cartão longo ou difícil em 2 cartões menores e mais diretos.
 * Cartões curtos e atômicos reduzem drasticamente esquecimentos repetidos!
 */
export function proposeCardSplit(card) {
  if (!card) return null;
  const cleanFront = stripHtmlKeepMath(card.front || card.title || '').trim();
  const rawBack = String(card.back || '').trim();
  const cleanBack = stripHtmlKeepMath(rawBack).trim();

  // Tenta dividir o verso por linhas, tópicos, ponto-e-vírgula ou períodos
  let parts = rawBack
    .split(/<br\s*\/?>|\n+|•|;\s+/i)
    .map((s) => stripHtmlKeepMath(s).trim())
    .filter((s) => s.length >= 3);

  if (parts.length < 2) {
    parts = cleanBack
      .split(/\.\s+(?=[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ0-9])/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4);
  }

  if (parts.length >= 2) {
    const mid = Math.ceil(parts.length / 2);
    const firstBack = parts.slice(0, mid).join(' · ');
    const secondBack = parts.slice(mid).join(' · ');
    return [
      {
        title: `${truncatePreservingMath(cleanFront, 38)} (Parte 1)`,
        front: `${cleanFront} — Parte 1 (ideia inicial)`,
        back: firstBack,
        hint: card.hint || '',
      },
      {
        title: `${truncatePreservingMath(cleanFront, 38)} (Parte 2)`,
        front: `${cleanFront} — Parte 2 (complemento)`,
        back: secondBack,
        hint: `Complementa: ${truncatePreservingMath(firstBack, 45)}`,
      },
    ];
  }

  // Fallback para cartões curtos: 1 cartão direto (Frente → Verso) + 1 cartão inverso (Verso → Frente)
  return [
    {
      title: `${truncatePreservingMath(cleanFront, 40)} (Conceito)`,
      front: cleanFront,
      back: cleanBack,
      hint: card.hint || '',
    },
    {
      title: `${truncatePreservingMath(cleanBack, 40)} (Reconhecimento)`,
      front: `Qual conceito corresponde a: "${truncatePreservingMath(cleanBack, 90)}"?`,
      back: cleanFront,
      hint: card.mnemonic || card.hint || '',
    },
  ];
}

/**
 * Monta o Painel Simples de Evolução Pessoal (sem excesso de números):
 *   - Grade limpa de constância (últimas `weeks` semanas, estilo calendário visual)
 *   - Saúde real da memória por pasta principal (Sólido / Consolidando / Pede atenção)
 */
export function buildPersonalEvolutionSummary(
  cards = [],
  decks = [],
  revlog = [],
  nowMs = Date.now(),
  weeks = 16,
) {
  const totalDays = Math.max(28, weeks * 7);
  const baseDate = new Date(nowMs);

  // Contagem diária rápida a partir do histórico
  const countByDate = {};
  const correctByDate = {};
  for (const r of revlog || []) {
    const key = getLocalDateKey(Number(r.reviewed_at_ms || 0));
    countByDate[key] = (countByDate[key] || 0) + 1;
    if (r.correct !== false && Number(r.rating || 3) >= 2) {
      correctByDate[key] = (correctByDate[key] || 0) + 1;
    }
  }

  const heatmapDays = [];
  let activeDaysCount = 0;
  for (let i = totalDays - 1; i >= 0; i--) {
    const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() - i);
    const key = getLocalDateKey(d.getTime());
    const reviews = countByDate[key] || 0;
    if (reviews > 0) activeDaysCount += 1;
    const level = reviews === 0 ? 0 : reviews < 10 ? 1 : reviews < 25 ? 2 : reviews < 50 ? 3 : 4;
    heatmapDays.push({
      date: key,
      label: d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
      reviews,
      level,
    });
  }

  // Agrupa cartões ativos por pasta raiz para mostrar a firmeza por matéria
  const deckRootMap = {};
  for (const d of decks || []) {
    const rootFolder = String(d.title || 'Geral').split('::')[0].trim() || 'Geral';
    deckRootMap[d.id] = rootFolder;
  }

  const cardAccuracyMap = {};
  const cutoff30d = nowMs - 30 * DAY_MS;
  for (const r of revlog || []) {
    if (Number(r.reviewed_at_ms || 0) < cutoff30d) continue;
    const cid = Number(r.card_id);
    if (!cardAccuracyMap[cid]) cardAccuracyMap[cid] = { total: 0, ok: 0 };
    cardAccuracyMap[cid].total += 1;
    if (r.correct !== false && Number(r.rating || 3) >= 2) {
      cardAccuracyMap[cid].ok += 1;
    }
  }

  const folderGroups = {};
  for (const c of cards || []) {
    if (c.suspended) continue;
    const folder = deckRootMap[c.deck_id];
    if (!folder) continue;
    if (!folderGroups[folder]) {
      folderGroups[folder] = {
        folder,
        totalCards: 0,
        matureCards: 0,
        studiedCards: 0,
        retentionSum: 0,
        recentTotal: 0,
        recentOk: 0,
      };
    }
    const g = folderGroups[folder];
    g.totalCards += 1;
    if (c.state !== 'new' || Number(c.reps || 0) > 0) {
      g.studiedCards += 1;
      g.retentionSum += calculateRetrievability(c, nowMs);
    }
    if (c.state === 'review' && Number(c.stability || c.interval_days || 0) >= 7) {
      g.matureCards += 1;
    }
    const acc = cardAccuracyMap[c.id];
    if (acc) {
      g.recentTotal += acc.total;
      g.recentOk += acc.ok;
    }
  }

  const subjectHealth = Object.values(folderGroups)
    .map((g) => {
      const avgRetention =
        g.studiedCards > 0 ? Math.round((g.retentionSum / g.studiedCards) * 100) : null;
      const accuracyPct =
        g.recentTotal > 0 ? Math.round((g.recentOk / g.recentTotal) * 100) : avgRetention;
      const coveragePct = g.totalCards > 0 ? Math.round((g.studiedCards / g.totalCards) * 100) : 0;

      let stage = 'consolidating';
      let stageLabel = 'Consolidando';
      if (g.studiedCards === 0) {
        stage = 'new';
        stageLabel = 'Ainda não iniciado';
      } else if ((accuracyPct !== null && accuracyPct < 75) || (avgRetention !== null && avgRetention < 75)) {
        stage = 'attention';
        stageLabel = 'Pede atenção';
      } else if (coveragePct >= 60 && (accuracyPct ?? 85) >= 85) {
        stage = 'solid';
        stageLabel = 'Sólido';
      }

      return {
        folder: g.folder,
        totalCards: g.totalCards,
        studiedCards: g.studiedCards,
        coveragePct,
        accuracyPct: accuracyPct ?? 0,
        stage,
        stageLabel,
      };
    })
    .sort((a, b) => {
      const order = { attention: 0, consolidating: 1, new: 2, solid: 3 };
      return (order[a.stage] ?? 2) - (order[b.stage] ?? 2);
    });

  return {
    activeDaysCount,
    totalWindowDays: totalDays,
    heatmapDays,
    subjectHealth,
  };
}

registerOnAG({
  buildPersonalEvolutionSummary,
  buildWeakNotebookSummary,
  proposeCardSplit,
});
