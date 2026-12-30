/**
 * ============================================================================
 * FAROLINGO — Recursos Avançados de Power-User (Paridade Total com Anki)
 * Arquivo: js/core/anki-power-features.js
 * ============================================================================
 *
 * Reúne os recursos clássicos avançados do Anki Desktop + add-ons essenciais:
 *   1) Bandeiras Coloridas (`flag: 0..7` — Vermelha, Laranja, Verde, Azul...)
 *   2) Cartões Irmãos (`note_id`), Reversos Automáticos (`Frente ↔ Verso`),
 *      Cloze Múltiplo (`c1`, `c2`, `c3` em cartões irmãos separados) e
 *      Ocultação até Amanhã (*Bury Card* / *Auto-Bury Siblings* no mesmo dia)
 *   3) Motor Booleano Completo de Busca estilo Anki Browser:
 *      `deck:"[Matemática]*"`, `tag:none`, `is:due`, `is:new`, `is:review`,
 *      `is:learn`, `is:suspended`, `is:buried`, `is:leech`, `flag:1..4`,
 *      `prop:ivl>=21`, `prop:lapses>2`, `prop:reps>=5`, `prop:d>=7`,
 *      `rated:7:1`, `added:7`, `front:"..."`, `back:"..."`, `-negação` e `OR`
 *   4) Estatísticas Completas + *Review Heatmap* Anual de 365 dias, Previsão
 *      de 30 dias (*Future Due*), Maturidade, Intervalos, Retenção Real
 *      (*True Retention*) e Desempenho por Horário
 */

import { registerOnAG } from '../env.js';
import { generateUniqueStableId } from './identity.js';
import { getLocalDateKey } from './fsrs.js';
import {
  maskClozeAsBlank,
  parseClozeSegments,
  stripHtmlKeepMath,
  truncatePreservingMath,
  unwrapAllClozeText,
} from './math-text.js';

const DAY_MS = 86_400_000;

export const ANKI_FLAGS = [
  { id: 0, label: 'Sem bandeira', short: 'Nenhuma', dotBg: 'bg-slate-300', badgeCls: 'bg-slate-100 text-slate-600 border-slate-200' },
  { id: 1, label: 'Bandeira Vermelha', short: 'Vermelha', shortcut: 'Ctrl+1', dotBg: 'bg-rose-500', badgeCls: 'bg-rose-100 text-rose-800 border-rose-300' },
  { id: 2, label: 'Bandeira Laranja', short: 'Laranja', shortcut: 'Ctrl+2', dotBg: 'bg-amber-500', badgeCls: 'bg-amber-100 text-amber-900 border-amber-300' },
  { id: 3, label: 'Bandeira Verde', short: 'Verde', shortcut: 'Ctrl+3', dotBg: 'bg-emerald-500', badgeCls: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  { id: 4, label: 'Bandeira Azul', short: 'Azul', shortcut: 'Ctrl+4', dotBg: 'bg-sky-600', badgeCls: 'bg-sky-100 text-sky-800 border-sky-200' },
  { id: 5, label: 'Bandeira Rosa', short: 'Rosa', shortcut: 'Ctrl+5', dotBg: 'bg-rose-600', badgeCls: 'bg-pink-100 text-pink-700 border-pink-200' },
  { id: 6, label: 'Bandeira Violeta', short: 'Violeta', shortcut: 'Ctrl+6', dotBg: 'bg-violet-600', badgeCls: 'bg-violet-100 text-violet-800 border-violet-200' },
];

export function getFlagMeta(flagNum = 0) {
  const n = Number(flagNum || 0);
  return ANKI_FLAGS.find((f) => f.id === n) || ANKI_FLAGS[0];
}

/**
 * Verifica se um cartão está oculto até amanhã (*Buried*).
 */
export function isCardBuriedToday(card, nowMs = Date.now()) {
  if (!card || !card.buried_until_day) return false;
  return String(card.buried_until_day) === getLocalDateKey(nowMs);
}

/**
 * Oculta um cartão apenas até o fim do dia local atual (*Bury Card*).
 */
export function buryCardToday(card, nowMs = Date.now()) {
  if (!card) return false;
  card.buried_until_day = getLocalDateKey(nowMs);
  card.updated_at_ms = nowMs;
  return true;
}

/**
 * Oculta automaticamente até amanhã todos os cartões irmãos (`note_id` idêntico)
 * quando um cartão daquela nota acaba de ser revisado (*Auto-Bury Related Siblings*).
 */
export function buryNoteSiblingsToday(allCards = [], reviewedCard, nowMs = Date.now()) {
  if (!reviewedCard || !reviewedCard.note_id) return 0;
  const todayKey = getLocalDateKey(nowMs);
  let buriedCount = 0;
  for (const c of allCards) {
    if (
      c &&
      c.id !== reviewedCard.id &&
      c.note_id &&
      String(c.note_id) === String(reviewedCard.note_id) &&
      !c.suspended &&
      c.buried_until_day !== todayKey
    ) {
      c.buried_until_day = todayKey;
      c.updated_at_ms = nowMs;
      buriedCount++;
    }
  }
  return buriedCount;
}

/**
 * Reexibe imediatamente todos os cartões ocultos hoje (*Unbury*), globalmente ou por baralhos.
 */
export function unburyCards(allCards = [], deckIdSet = null, nowMs = Date.now()) {
  let count = 0;
  for (const c of allCards) {
    if (!c || !c.buried_until_day) continue;
    if (deckIdSet && !deckIdSet.has(c.deck_id)) continue;
    c.buried_until_day = '';
    c.updated_at_ms = nowMs;
    count++;
  }
  return count;
}

/**
 * Constrói o cartão irmão Reverso (`Verso → Frente`) vinculado pelo mesmo `note_id`.
 * Se `sourceCard` ainda não possuir `note_id`, atribui um `note_id` estável a ambos.
 */
export function buildReverseSiblingCard(sourceCard, allCardsInDeck = [], nowMs = Date.now()) {
  if (!sourceCard || !sourceCard.front || !sourceCard.back) return null;
  const noteId = sourceCard.note_id || generateUniqueStableId('note', allCardsInDeck, 'note_id');
  sourceCard.note_id = noteId;
  if (sourceCard.card_ord === undefined) sourceCard.card_ord = 0;

  const alreadyExists = (allCardsInDeck || []).some(
    (c) =>
      c.id !== sourceCard.id &&
      ((c.note_id && String(c.note_id) === String(noteId) && Number(c.card_ord) === 1) ||
        (String(c.front || '').trim() === String(sourceCard.back || '').trim() &&
          String(c.back || '').trim() === String(sourceCard.front || '').trim())),
  );
  if (alreadyExists) return null;

  const revFront = String(sourceCard.back || '').trim();
  const revBack = String(sourceCard.front || '').trim();
  const revTitle = truncatePreservingMath(stripHtmlKeepMath(revFront) || revFront, 54);
  const nextTags = Array.from(new Set([...(sourceCard.tags || []), 'reverso']));

  return {
    ...sourceCard,
    id: undefined,
    uid: undefined,
    note_id: noteId,
    note_type: 'basic_reversed',
    card_ord: 1,
    is_reversed_sibling: true,
    title: revTitle,
    front: revFront,
    back: revBack,
    match_left: revFront,
    match_right: stripHtmlKeepMath(revBack) || revBack,
    cloze_sentence: `${revTitle}: {{c1::${stripHtmlKeepMath(revBack) || revBack}}}`,
    cloze_target: stripHtmlKeepMath(revBack) || revBack,
    state: 'new',
    taught: false,
    stability: 0,
    difficulty: 5.0,
    ease_factor: 2.5,
    interval_days: 0,
    reps: 0,
    lapses: 0,
    due_ms: nowMs,
    scheduled_new_ms: 0,
    last_review_ms: 0,
    buried_until_day: '',
    suspended: false,
    leeched: false,
    flag: Number(sourceCard.flag || 0),
    tags: nextTags,
    updated_at_ms: nowMs,
  };
}

/**
 * Expande uma nota Cloze com múltiplas lacunas (`{{c1::A}} ... {{c2::B}} ... {{c3::C}}`)
 * em cartões irmãos separados compartilhando `note_id` — exatamente como o tipo Cloze do Anki!
 * Na lacuna ativa `cK`, mantém `{{c1::alvo}}` e nas demais lacunas `cJ (J != K)` revela o texto limpo.
 */
export function expandMultiClozeSiblings(cardTemplate, nowMs = Date.now(), existingCards = []) {
  const tpl =
    typeof cardTemplate === 'string'
      ? { front: cardTemplate, cloze_sentence: cardTemplate }
      : cardTemplate || {};
  const sourceSentence = String(tpl.cloze_sentence || tpl.front || '');
  if (!/\{\{c\d+::/i.test(sourceSentence)) {
    return [tpl];
  }

  const segs = parseClozeSegments(sourceSentence);
  const ordinals = new Set(
    segs.filter((s) => s.type === 'cloze').map((s) => Number(s.clozeNum || 1)),
  );
  const sortedOrds = Array.from(ordinals).filter((n) => n >= 1).sort((a, b) => a - b);
  if (sortedOrds.length <= 1) {
    return [tpl];
  }

  const sharedNoteId = tpl.note_id || generateUniqueStableId('note', existingCards, 'note_id');
  const sourceCardUid = String(tpl.uid || tpl.cardUid || tpl.card_uid || '').trim();

  return sortedOrds.map((ord, idx) => {
    const activeAnswers = [];
    const tailoredSentence = segs
      .map((seg) => {
        if (seg.type !== 'cloze') return seg.value;
        if (Number(seg.clozeNum || 1) === ord) {
          activeAnswers.push(seg.answer);
          return seg.hint ? `{{c1::${seg.answer}::${seg.hint}}}` : `{{c1::${seg.answer}}}`;
        }
        return seg.answer;
      })
      .join('');

    const promptWithBlank = maskClozeAsBlank(sourceSentence, ord);
    const joinedTarget = activeAnswers.join(' · ') || tpl.cloze_target || '';
    const tags = Array.from(new Set([...(tpl.tags || []), 'modo-cloze', `c${ord}`]));

    const sibling = {
      ...tpl,
      note_id: sharedNoteId,
      note_type: 'cloze',
      note_raw_cloze: sourceSentence,
      card_ord: idx,
      cloze_ord: ord,
      title: `${truncatePreservingMath(unwrapAllClozeText(sourceSentence), 44)} (c${ord})`,
      front: promptWithBlank,
      back: joinedTarget,
      cloze_sentence: tailoredSentence,
      cloze_target: stripHtmlKeepMath(joinedTarget) || joinedTarget,
      tags,
    };
    if (sourceCardUid) sibling.uid = `${sourceCardUid}::cloze-${ord}`;
    return sibling;
  });
}

// ============================================================================
// MOTOR BOOLEANO DE BUSCA AVANÇADA ESTILO ANKI BROWSER
// ============================================================================

const ANKI_OPERATOR_REGEX =
  /(?:^|\s)(-?(?:deck|tag|is|flag|prop|rated|added|front|back|nid|cid):|\bOR\b)/i;

export function hasAnkiQuerySyntax(query = '') {
  return ANKI_OPERATOR_REGEX.test(String(query || '').trim());
}

/**
 * Tokeniza uma consulta estilo Anki respeitando aspas `"..."` (ex: `deck:"[Matemática]*" -is:suspended`).
 */
function tokenizeAnkiQuery(query = '') {
  const tokens = [];
  const src = String(query || '').trim();
  let i = 0;
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (i >= src.length) break;
    if (src[i] === '(' || src[i] === ')') {
      tokens.push(src[i]);
      i++;
      continue;
    }
    let tok = '';
    let inQuotes = false;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
        i++;
        continue;
      }
      if (!inQuotes && (/\s/.test(ch) || ch === '(' || ch === ')')) {
        break;
      }
      tok += ch;
      i++;
    }
    if (tok) tokens.push(tok);
  }
  return tokens;
}

function matchWildcardPattern(value = '', pattern = '') {
  const v = String(value || '').toLowerCase();
  const p = String(pattern || '').toLowerCase();
  if (!p) return true;
  if (!p.includes('*')) return v.includes(p);
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(v);
}

function compareNumeric(actual, op, target) {
  if (!Number.isFinite(actual) || !Number.isFinite(target)) return false;
  switch (op) {
    case '>=':
      return actual >= target;
    case '<=':
      return actual <= target;
    case '!=':
      return actual !== target;
    case '>':
      return actual > target;
    case '<':
      return actual < target;
    case '=':
    case '==':
      return Math.abs(actual - target) < 1e-6;
    default:
      return false;
  }
}

function evaluateSingleAnkiAtom(card, rawAtom, ctx) {
  let atom = String(rawAtom || '').trim();
  if (!atom) return true;
  let negated = false;
  if (atom.startsWith('-') && atom.length > 1) {
    negated = true;
    atom = atom.slice(1);
  }

  const colonIdx = atom.indexOf(':');
  const opName = colonIdx > 0 ? atom.slice(0, colonIdx).toLowerCase() : '';
  const opVal = colonIdx > 0 ? atom.slice(colonIdx + 1) : '';

  let matched = false;
  const stateStr =
    card.state === 0 || card.state === 'new' || (!card.reps && !card.taught)
      ? 'new'
      : card.state === 'learning' || card.state === 'relearning' || card.state === 1 || card.state === 3
        ? 'learn'
        : 'review';
  const isBuried = isCardBuriedToday(card, ctx.nowMs);
  const isDue =
    !card.suspended &&
    !isBuried &&
    (stateStr === 'new'
      ? Number(card.scheduled_new_ms || 0) <= ctx.nowMs
      : Number(card.due_ms || 0) <= ctx.nowMs);

  switch (opName) {
    case 'deck': {
      const deckTitle = String(card.deck_title || '').toLowerCase();
      const target = opVal.toLowerCase();
      if (target.includes('*')) {
        matched = matchWildcardPattern(deckTitle, target);
      } else {
        matched =
          deckTitle === target ||
          deckTitle.startsWith(`${target}::`) ||
          deckTitle.includes(target);
      }
      break;
    }
    case 'tag': {
      const tags = Array.isArray(card.tags) ? card.tags.map((t) => String(t).toLowerCase()) : [];
      const target = opVal.toLowerCase().replace(/^#+/, '');
      if (target === 'none') {
        matched = tags.length === 0;
      } else {
        matched = tags.some((t) =>
          target.includes('*') ? matchWildcardPattern(t, target) : t === target || t.includes(target),
        );
      }
      break;
    }
    case 'flag': {
      const f = Number(card.flag || 0);
      if (opVal.toLowerCase() === 'any') matched = f > 0;
      else if (opVal.toLowerCase() === 'none') matched = f === 0;
      else matched = f === Number(opVal);
      break;
    }
    case 'is': {
      const kind = opVal.toLowerCase();
      if (kind === 'new') matched = stateStr === 'new';
      else if (kind === 'learn' || kind === 'learning') matched = stateStr === 'learn';
      else if (kind === 'review') matched = stateStr === 'review';
      else if (kind === 'due') matched = isDue;
      else if (kind === 'suspended') matched = Boolean(card.suspended);
      else if (kind === 'buried') matched = isBuried;
      else if (kind === 'leech') matched = Boolean(card.leeched) || Number(card.lapses || 0) >= 4;
      else if (kind === 'reversed') {
        matched =
          Boolean(card.is_reversed_sibling) ||
          (Array.isArray(card.tags) ? card.tags : []).includes('reverso');
      }
      break;
    }
    case 'prop': {
      const m = opVal.match(/^([a-z_]+)(>=|<=|!=|==|>|<|=)(-?\d+(?:\.\d+)?)$/i);
      if (m) {
        const [, propKeyRaw, cmpOp, numStr] = m;
        const propKey = propKeyRaw.toLowerCase();
        const numVal = Number(numStr);
        let actual = NaN;
        if (propKey === 'ivl' || propKey === 'interval') {
          actual = Number(card.interval_days || card.stability || 0);
        } else if (propKey === 'lapses') {
          actual = Number(card.lapses || 0);
        } else if (propKey === 'reps') {
          actual = Number(card.reps || 0);
        } else if (propKey === 'd' || propKey === 'difficulty') {
          actual = Number(card.difficulty || 5);
        } else if (propKey === 's' || propKey === 'stability') {
          actual = Number(card.stability || 0);
        } else if (propKey === 'due') {
          actual = Math.round((Number(card.due_ms || ctx.nowMs) - ctx.nowMs) / DAY_MS);
        }
        matched = compareNumeric(actual, cmpOp, numVal);
      }
      break;
    }
    case 'rated': {
      // `rated:7` (revisado últimos 7 dias) ou `rated:7:1` (nota 1 nos últimos 7 dias)
      const parts = opVal.split(':');
      const days = Math.max(1, Number(parts[0] || 1));
      const ratingFilter = parts[1] !== undefined ? Number(parts[1]) : null;
      const cutoff = ctx.nowMs - days * DAY_MS;
      const entries = ctx.revlogByCard.get(Number(card.id)) || [];
      matched = entries.some(
        (r) =>
          Number(r.reviewed_at_ms || 0) >= cutoff &&
          (ratingFilter === null || Number(r.rating) === ratingFilter),
      );
      break;
    }
    case 'added': {
      const days = Math.max(1, Number(opVal || 1));
      const cutoff = ctx.nowMs - days * DAY_MS;
      const createdGuess = Number(card.created_at || card.id || 0);
      matched = createdGuess >= cutoff;
      break;
    }
    case 'front': {
      matched = matchWildcardPattern(card.front || '', opVal);
      break;
    }
    case 'back': {
      matched = matchWildcardPattern(card.back || '', opVal);
      break;
    }
    case 'nid': {
      matched = String(card.note_id || '') === opVal;
      break;
    }
    case 'cid': {
      matched = String(card.id || '') === opVal;
      break;
    }
    default: {
      const haystack = [
        card.title,
        card.front,
        card.back,
        card.explanation,
        card.mnemonic,
        card.hint,
        card.deck_title,
        ...(card.tags || []),
      ]
        .join(' ')
        .toLowerCase();
      matched = haystack.includes(atom.toLowerCase());
    }
  }

  return negated ? !matched : matched;
}

/**
 * Filtra uma lista de cartões usando sintaxe completa estilo Anki Browser
 * (com suporte a `OR`, `-negação`, parênteses e busca textual comum).
 */
export function filterCardsByAnkiQuery(cards = [], query = '', { revlog = [], nowMs = Date.now() } = {}) {
  const trimmed = String(query || '').trim();
  if (!trimmed) return cards;

  const rawTokens = tokenizeAnkiQuery(trimmed).filter((t) => t !== '(' && t !== ')');
  if (rawTokens.length === 0) return cards;

  // Divide em cláusulas separadas por `OR` (onde dentro de cada cláusula os termos são `AND`)
  const orGroups = [[]];
  for (const tok of rawTokens) {
    if (tok.toUpperCase() === 'OR') {
      if (orGroups[orGroups.length - 1].length > 0) {
        orGroups.push([]);
      }
    } else {
      orGroups[orGroups.length - 1].push(tok);
    }
  }
  const cleanGroups = orGroups.filter((g) => g.length > 0);
  if (cleanGroups.length === 0) return cards;

  const revlogByCard = new Map();
  for (const r of revlog || []) {
    const cid = Number(r.card_id);
    if (!revlogByCard.has(cid)) revlogByCard.set(cid, []);
    revlogByCard.get(cid).push(r);
  }
  const ctx = { nowMs, revlogByCard };

  return cards.filter((card) =>
    cleanGroups.some((andAtoms) =>
      andAtoms.every((atom) => evaluateSingleAnkiAtom(card, atom, ctx)),
    ),
  );
}

// ============================================================================
// ESTATÍSTICAS COMPLETAS ESTILO ANKI + REVIEW HEATMAP ANUAL (365 DIAS)
// ============================================================================

export function buildAnkiFullStats(
  cards = [],
  decks = [],
  revlog = [],
  nowMs = Date.now(),
  targetYear = null,
) {
  const currentYear = new Date(nowMs).getFullYear();
  const year = Number(targetYear || currentYear);

  // 1) Agrupa revisões por dia local (`YYYY-MM-DD`) e descobre anos disponíveis
  const reviewsByDay = new Map();
  const yearsSet = new Set([currentYear]);
  let totalTimeMs = 0;
  const ratingCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const hourlyBuckets = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    total: 0,
    correct: 0,
  }));

  const cardById = new Map((cards || []).map((c) => [Number(c.id), c]));
  let youngPass = 0;
  let youngTotal = 0;
  let maturePass = 0;
  let matureTotal = 0;

  for (const entry of revlog || []) {
    const ts = Number(entry.reviewed_at_ms || 0);
    if (!ts) continue;
    const dObj = new Date(ts);
    yearsSet.add(dObj.getFullYear());
    const dayKey = getLocalDateKey(ts);
    reviewsByDay.set(dayKey, (reviewsByDay.get(dayKey) || 0) + 1);

    const rating = Math.min(4, Math.max(1, Number(entry.rating || (entry.correct ? 3 : 1))));
    ratingCounts[rating] = (ratingCounts[rating] || 0) + 1;
    totalTimeMs += Math.min(120_000, Math.max(0, Number(entry.response_time_ms || 0)));

    const hr = dObj.getHours();
    if (hourlyBuckets[hr]) {
      hourlyBuckets[hr].total += 1;
      if (rating >= 2 && entry.correct !== false) hourlyBuckets[hr].correct += 1;
    }

    const refCard = cardById.get(Number(entry.card_id));
    const ivl = Number(refCard?.interval_days || refCard?.stability || 0);
    const passed = rating >= 2 && entry.correct !== false;
    if (ivl >= 21) {
      matureTotal += 1;
      if (passed) maturePass += 1;
    } else {
      youngTotal += 1;
      if (passed) youngPass += 1;
    }
  }

  // 2) Constrói grade anual completa (1º de janeiro a 31 de dezembro do `year`)
  const startOfYear = new Date(year, 0, 1, 12, 0, 0);
  const endOfYear = new Date(year, 11, 31, 12, 0, 0);
  const startWeekday = startOfYear.getDay(); // 0 = Domingo
  const gridStart = new Date(startOfYear.getTime() - startWeekday * DAY_MS);

  const heatmapDays = [];
  let activeDaysInYear = 0;
  let totalDaysInYear = 0;
  let totalReviewsInYear = 0;
  let maxReviewsInDay = 0;

  for (let t = gridStart.getTime(); t <= endOfYear.getTime(); t += DAY_MS) {
    const dt = new Date(t);
    const inTargetYear = dt.getFullYear() === year;
    const dateKey = getLocalDateKey(t);
    const count = inTargetYear ? reviewsByDay.get(dateKey) || 0 : 0;
    if (inTargetYear) {
      totalDaysInYear += 1;
      totalReviewsInYear += count;
      if (count > 0) activeDaysInYear += 1;
      if (count > maxReviewsInDay) maxReviewsInDay = count;
    }
    const level =
      !inTargetYear
        ? -1
        : count === 0
          ? 0
          : count < 10
            ? 1
            : count < 25
              ? 2
              : count < 50
                ? 3
                : 4;
    heatmapDays.push({
      date: dateKey,
      inYear: inTargetYear,
      reviews: count,
      level,
      label: dt.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' }),
    });
  }

  // Recorde histórico de dias seguidos (longest streak) e ofensiva atual
  const sortedActiveKeys = Array.from(reviewsByDay.entries())
    .filter(([, cnt]) => cnt > 0)
    .map(([k]) => k)
    .sort();
  let longestStreak = 0;
  let run = 0;
  let prevDayMs = null;
  for (const k of sortedActiveKeys) {
    const [yy, mm, dd] = k.split('-').map(Number);
    const curMs = new Date(yy, mm - 1, dd, 12, 0, 0).getTime();
    if (prevDayMs !== null && Math.round((curMs - prevDayMs) / DAY_MS) === 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestStreak) longestStreak = run;
    prevDayMs = curMs;
  }

  let currentStreak = 0;
  const todayNoon = new Date(nowMs);
  todayNoon.setHours(12, 0, 0, 0);
  let cursorMs = todayNoon.getTime();
  if (!reviewsByDay.get(getLocalDateKey(cursorMs))) {
    cursorMs -= DAY_MS;
  }
  while (reviewsByDay.get(getLocalDateKey(cursorMs)) > 0) {
    currentStreak += 1;
    cursorMs -= DAY_MS;
  }

  // 3) Maturidade da Coleção + Previsão de 30 Dias (Future Due) + Histograma de Intervalos
  let newCount = 0;
  let learningCount = 0;
  let youngCount = 0;
  let matureCount = 0;
  let suspendedCount = 0;
  let buriedCount = 0;
  let flaggedCount = 0;

  const forecast30 = Array.from({ length: 30 }, (_, idx) => {
    const dayTs = todayNoon.getTime() + idx * DAY_MS;
    const dt = new Date(dayTs);
    return {
      dayOffset: idx,
      date: getLocalDateKey(dayTs),
      shortLabel: idx === 0 ? 'Hoje' : idx === 1 ? 'Amanhã' : dt.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
      young: 0,
      mature: 0,
      total: 0,
    };
  });

  const intervalBuckets = [
    { label: '1–3d', count: 0 },
    { label: '4–7d', count: 0 },
    { label: '8–14d', count: 0 },
    { label: '15–20d', count: 0 },
    { label: '21–60d', count: 0 },
    { label: '2–6m', count: 0 },
    { label: '6m+', count: 0 },
  ];
  let intervalSum = 0;
  let intervalCardsCount = 0;
  let maxIntervalDays = 0;

  const startOfTodayMs = new Date(todayNoon.getFullYear(), todayNoon.getMonth(), todayNoon.getDate()).getTime();

  for (const c of cards || []) {
    if (Number(c.flag || 0) > 0) flaggedCount += 1;
    if (c.suspended) {
      suspendedCount += 1;
      continue;
    }
    if (isCardBuriedToday(c, nowMs)) {
      buriedCount += 1;
    }
    const ivl = Number(c.interval_days || c.stability || 0);
    const isNew = c.state === 0 || c.state === 'new' || (!c.reps && !c.taught);
    const isLearn = c.state === 'learning' || c.state === 'relearning' || c.state === 1 || c.state === 3;

    if (isNew) {
      newCount += 1;
    } else if (isLearn) {
      learningCount += 1;
    } else if (ivl >= 21) {
      matureCount += 1;
    } else {
      youngCount += 1;
    }

    if (!isNew && ivl > 0) {
      intervalSum += ivl;
      intervalCardsCount += 1;
      if (ivl > maxIntervalDays) maxIntervalDays = Math.round(ivl);
      if (ivl <= 3) intervalBuckets[0].count += 1;
      else if (ivl <= 7) intervalBuckets[1].count += 1;
      else if (ivl <= 14) intervalBuckets[2].count += 1;
      else if (ivl <= 20) intervalBuckets[3].count += 1;
      else if (ivl <= 60) intervalBuckets[4].count += 1;
      else if (ivl <= 180) intervalBuckets[5].count += 1;
      else intervalBuckets[6].count += 1;
    }

    if (!isNew && c.due_ms) {
      const diffDays = Math.max(0, Math.floor((Number(c.due_ms) - startOfTodayMs) / DAY_MS));
      if (diffDays < 30) {
        if (ivl >= 21) forecast30[diffDays].mature += 1;
        else forecast30[diffDays].young += 1;
        forecast30[diffDays].total += 1;
      }
    }
  }

  // Resumo por período do dia (Madrugada, Manhã, Tarde, Noite)
  const shiftDefs = [
    { id: 'morning', label: 'Manhã (06h–12h)', hours: [6, 7, 8, 9, 10, 11] },
    { id: 'afternoon', label: 'Tarde (12h–18h)', hours: [12, 13, 14, 15, 16, 17] },
    { id: 'evening', label: 'Noite (18h–24h)', hours: [18, 19, 20, 21, 22, 23] },
    { id: 'night', label: 'Madrugada (00h–06h)', hours: [0, 1, 2, 3, 4, 5] },
  ];
  const shiftBreakdown = shiftDefs.map((s) => {
    const total = s.hours.reduce((acc, h) => acc + hourlyBuckets[h].total, 0);
    const correct = s.hours.reduce((acc, h) => acc + hourlyBuckets[h].correct, 0);
    return {
      id: s.id,
      label: s.label,
      total,
      accuracyPct: total > 0 ? Math.round((correct / total) * 100) : 0,
    };
  });

  const totalRevCount = (revlog || []).length;
  const overallPass = youngPass + maturePass;
  const overallTotal = youngTotal + matureTotal;

  return {
    year,
    availableYears: Array.from(yearsSet).sort((a, b) => b - a),
    heatmap: {
      days: heatmapDays,
      activeDaysInYear,
      totalDaysInYear,
      daysLearnedPct: totalDaysInYear > 0 ? Math.round((activeDaysInYear / totalDaysInYear) * 100) : 0,
      totalReviewsInYear,
      dailyAverageActive: activeDaysInYear > 0 ? Math.round(totalReviewsInYear / activeDaysInYear) : 0,
      maxReviewsInDay,
      currentStreak,
      longestStreak,
    },
    maturity: {
      totalCards: (cards || []).length,
      newCount,
      learningCount,
      youngCount,
      matureCount,
      buriedCount,
      suspendedCount,
      flaggedCount,
      decksCount: (decks || []).length,
    },
    forecast30,
    intervals: {
      buckets: intervalBuckets,
      averageDays: intervalCardsCount > 0 ? Math.round((intervalSum / intervalCardsCount) * 10) / 10 : 0,
      maxDays: maxIntervalDays,
    },
    retention: {
      totalReviews: totalRevCount,
      overallPct: overallTotal > 0 ? Math.round((overallPass / overallTotal) * 1000) / 10 : 0,
      youngPct: youngTotal > 0 ? Math.round((youngPass / youngTotal) * 1000) / 10 : 0,
      maturePct: matureTotal > 0 ? Math.round((maturePass / matureTotal) * 1000) / 10 : 0,
      avgSecondsPerCard:
        totalRevCount > 0 ? Math.round((totalTimeMs / totalRevCount / 1000) * 10) / 10 : 0,
      ratingCounts,
    },
    shiftBreakdown,
  };
}

registerOnAG({
  ANKI_FLAGS,
  buildAnkiFullStats,
  buildReverseSiblingCard,
  buryCardToday,
  buryNoteSiblingsToday,
  expandMultiClozeSiblings,
  filterCardsByAnkiQuery,
  getFlagMeta,
  hasAnkiQuerySyntax,
  isCardBuriedToday,
  unburyCards,
});
