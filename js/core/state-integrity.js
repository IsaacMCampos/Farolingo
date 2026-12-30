function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function hasRef(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function uniqueIndex(items, getKey) {
  const result = new Map();
  for (const item of items) {
    const key = getKey(item);
    if (!hasRef(key)) continue;
    const normalized = String(key);
    if (result.has(normalized)) result.set(normalized, null);
    else result.set(normalized, item);
  }
  return result;
}

function quarantineRecord(value, reason) {
  return isRecord(value)
    ? { ...value, quarantineReason: reason, quarantinedAtMs: Date.now() }
    : { value: value ?? null, quarantineReason: reason, quarantinedAtMs: Date.now() };
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => key !== 'quarantineReason' && key !== 'quarantinedAtMs')
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function quarantineIdentity(entry) {
  if (!isRecord(entry)) return `value:${stableStringify(entry)}`;
  if (entry.rev_uid) return `rev:${entry.rev_uid}`;
  if (entry.uid && (entry.deck_id !== undefined || entry.front !== undefined)) {
    return `card:${entry.uid}`;
  }
  return `record:${stableStringify(entry)}`;
}

export function mergeQuarantineRecords(...groups) {
  const merged = [];
  const seen = new Set();
  for (const group of groups) {
    for (const entry of asArray(group)) {
      const key = `${quarantineIdentity(entry)}|${entry?.quarantineReason || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged;
}

function appendQuarantine(target, entry) {
  const merged = mergeQuarantineRecords(target, [entry]);
  target.splice(0, target.length, ...merged);
}

/**
 * Valida invariantes que não devem ser corrigidas silenciosamente durante uma
 * mutação. Retorna erros em vez de apagar cartões ou histórico.
 */
export function validateStateIntegrity(state) {
  const errors = [];
  if (!isRecord(state)) return ['Estado inválido.'];
  for (const field of ['decks', 'cards', 'revlog', 'materials']) {
    if (field in state && !Array.isArray(state[field])) {
      errors.push(`Campo ${field} deve ser uma lista.`);
    }
  }

  const decks = asArray(state.decks);
  const cards = asArray(state.cards);
  const deckIds = new Map();
  const deckUids = new Map();
  const deckSlugs = new Set();
  for (const deck of decks) {
    if (!isRecord(deck)) {
      errors.push('Baralho inválido.');
      continue;
    }
    if (!hasRef(deck.id)) errors.push('Baralho sem ID numérico.');
    else if (deckIds.has(String(deck.id))) errors.push(`ID de baralho duplicado: ${deck.id}`);
    else deckIds.set(String(deck.id), deck);
    if (hasRef(deck.uid)) {
      if (deckUids.has(String(deck.uid))) errors.push(`UID de baralho duplicado: ${deck.uid}`);
      else deckUids.set(String(deck.uid), deck);
    }
    if (hasRef(deck.slug)) {
      if (deckSlugs.has(String(deck.slug))) errors.push(`Slug de baralho duplicado: ${deck.slug}`);
      deckSlugs.add(String(deck.slug));
    }
  }

  const cardUids = new Map();
  const cardIds = new Map();
  for (const card of cards) {
    if (!isRecord(card)) {
      errors.push('Cartão inválido.');
      continue;
    }
    if (!hasRef(card.id)) errors.push('Cartão sem ID numérico.');
    else if (cardIds.has(String(card.id))) errors.push(`ID de cartão duplicado: ${card.id}`);
    else cardIds.set(String(card.id), card);
    if (!hasRef(card.deck_id) || !deckIds.has(String(card.deck_id))) {
      errors.push(`Cartão ${card.id ?? card.uid ?? '?'} referencia baralho inexistente: ${card.deck_id ?? 'sem referência'}`);
    }
    if (hasRef(card.uid)) {
      if (cardUids.has(String(card.uid))) errors.push(`UID de cartão duplicado: ${card.uid}`);
      else cardUids.set(String(card.uid), card);
    }
  }

  const revUids = new Set();
  for (const entry of asArray(state.revlog)) {
    if (!isRecord(entry)) {
      errors.push('Revisão inválida no histórico.');
      continue;
    }
    const hasUidRef = hasRef(entry.card_uid);
    const hasIdRef = hasRef(entry.card_id);
    const uidCard = hasUidRef ? cardUids.get(String(entry.card_uid)) : null;
    const idCard = hasIdRef ? cardIds.get(String(entry.card_id)) : null;
    if (!hasUidRef && !hasIdRef) {
      errors.push('Revisão sem referência a cartão.');
    } else {
      if (hasUidRef && !uidCard) {
        errors.push(`Revisão referencia UID de cartão inexistente: ${entry.card_uid}`);
      }
      if (hasIdRef && !idCard) {
        errors.push(`Revisão referencia ID de cartão inexistente: ${entry.card_id}`);
      }
      if (hasUidRef && hasIdRef && uidCard !== idCard) {
        errors.push(`Revisão tem card_id e card_uid apontando para cartões diferentes.`);
      }
    }
    if (hasRef(entry.rev_uid)) {
      if (revUids.has(String(entry.rev_uid))) errors.push(`rev_uid duplicado: ${entry.rev_uid}`);
      revUids.add(String(entry.rev_uid));
    }
  }
  return errors;
}

export function quarantineOrphanRevlog(state) {
  if (!isRecord(state)) return state;
  const cards = asArray(state.cards);
  const byId = uniqueIndex(cards.filter(isRecord), (card) => card.id);
  const byUid = uniqueIndex(cards.filter(isRecord), (card) => card.uid);
  const kept = [];
  const quarantined = asArray(state.quarantinedRevlog).slice();

  for (const entry of asArray(state.revlog)) {
    if (!isRecord(entry)) {
      appendQuarantine(quarantined, quarantineRecord(entry, 'malformed_review'));
      continue;
    }
    const hasUidRef = hasRef(entry.card_uid);
    const hasIdRef = hasRef(entry.card_id);
    const uidCard = hasUidRef ? byUid.get(String(entry.card_uid)) : null;
    const idCard = hasIdRef ? byId.get(String(entry.card_id)) : null;
    let card = null;
    let reason = '';
    if (!hasUidRef && !hasIdRef) reason = 'missing_card_reference';
    else if (hasUidRef && !uidCard) reason = 'card_uid_not_found';
    else if (hasIdRef && !idCard) reason = 'card_id_not_found';
    else if (hasUidRef && hasIdRef && uidCard !== idCard) reason = 'conflicting_card_references';
    else card = uidCard || idCard;

    if (reason || !card) {
      appendQuarantine(quarantined, quarantineRecord(entry, reason || 'card_not_found'));
      continue;
    }
    // Preenche somente a referência ausente; nunca troca uma referência existente
    // por outro cartão durante a normalização.
    if (!hasUidRef && hasRef(card.uid)) entry.card_uid = card.uid;
    if (!hasIdRef && hasRef(card.id)) entry.card_id = card.id;
    kept.push(entry);
  }
  state.revlog = kept;
  if (quarantined.length) state.quarantinedRevlog = quarantined;
  return state;
}

/** Preserva da coleção ativa apenas órfãos já presentes em dados legados. */
export function quarantineOrphanCards(state) {
  if (!isRecord(state)) return state;
  const decks = asArray(state.decks).filter(isRecord);
  const ids = new Set(decks.filter((deck) => hasRef(deck.id)).map((deck) => String(deck.id)));
  const kept = [];
  const quarantined = asArray(state.quarantinedCards).slice();
  for (const card of asArray(state.cards)) {
    if (isRecord(card) && hasRef(card.deck_id) && ids.has(String(card.deck_id))) {
      kept.push(card);
    } else {
      appendQuarantine(quarantined, quarantineRecord(card, 'deck_not_found'));
    }
  }
  state.cards = kept;
  if (quarantined.length) state.quarantinedCards = quarantined;
  quarantineOrphanRevlog(state);
  return state;
}

