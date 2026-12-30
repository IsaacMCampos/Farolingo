/**
 * ============================================================================
 * FAROLINGO — Importador e Exportador Hierárquico de Baralhos JSON (Pastas e Subpastas)
 * Arquivo: js/core/json-deck-importer.js
 * ============================================================================
 *
 * Permite importar coleções inteiras de baralhos JSON preservando 100% da
 * organização em pastas, subpastas e sub-subpastas (estilo Anki `A::B::C::D`),
 * reconhecendo automaticamente múltiplos formatos:
 *   1) Árvore aninhada recursiva (`folders` / `subfolders` / `children` / `subdecks` / `decks`)
 *   2) Exportações CrowdAnki do Anki (`__type__: "Deck"`, `children`, `notes[].fields`)
 *   3) Lista de baralhos com caminho `::` (`{ "decks": [{ "title": "Pasta::Sub::Deck", "cards": [...] }] }`)
 *   4) Cartões com campo individual `deck` / `deckName` / `folder` / `path`
 *   5) Snapshot relacional (`{ "decks": [...], "cards": [...] }` ligados por `deck_id`)
 *   6) Pacote único `farolingo-pack-v1` com pasta/subpasta
 */

import { registerOnAG } from '../env.js';
import {
  describeJsonSyntaxError,
  sanitizeUnescapedLatexInJson,
  tryParseAiGeneratedPack,
} from './ai-pack-parser.js';
import { parseClozeSegments, stripHtmlKeepMath, unwrapAllClozeText } from './math-text.js';

/**
 * Converte string ou array de caminho em segmentos limpos `Pasta::Subpasta::Baralho`.
 * Se `allowSlashSplit` for verdadeiro (usado apenas em campos explícitos de pasta como `folder`/`path`),
 * também aceita `/` como separador de pastas.
 */
function normalizeHierarchyPath(rawPath, { allowSlashSplit = false } = {}) {
  if (Array.isArray(rawPath)) {
    return rawPath
      .flatMap((seg) =>
        normalizeHierarchyPath(seg, { allowSlashSplit }).split('::').filter(Boolean),
      )
      .join('::');
  }
  let text = String(rawPath ?? '').trim();
  if (!text) return '';

  // Suporta separadores `::` (padrão Anki/Farolingo) e setas de trilha ` › `
  text = text.replace(/\s*›\s*/g, '::');
  if (allowSlashSplit && !text.includes('::') && text.includes('/')) {
    text = text.replace(/\s*\/\s*/g, '::');
  }

  return text
    .split('::')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('::');
}

/**
 * Une `parentPath` e `childPath` sem duplicar prefixo quando formatos como CrowdAnki
 * já trazem o caminho completo do pai repetido no nome do filho (`Pai::Filho`).
 */
function joinDeckHierarchyPaths(parentPath = '', childPath = '') {
  const cleanParent = normalizeHierarchyPath(parentPath);
  const cleanChild = normalizeHierarchyPath(childPath);
  if (!cleanParent) return cleanChild;
  if (!cleanChild) return cleanParent;
  // Não use lowerCase para decidir se o filho já contém o pai: "Foo" e
  // "foo" podem ser baralhos distintos. Só reutilizamos o prefixo quando a
  // grafia exata indica que ele foi repetido pelo formato de entrada.
  if (cleanChild === cleanParent) return cleanChild;
  if (cleanChild.startsWith(`${cleanParent}::`)) return cleanChild;
  return `${cleanParent}::${cleanChild}`;
}

/**
 * Identifica se um objeto se parece com um cartão/nota individual (e não uma pasta/baralho).
 */
function looksLikeCardItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  if (
    Array.isArray(item.cards) ||
    Array.isArray(item.notes) ||
    Array.isArray(item.children) ||
    Array.isArray(item.subfolders) ||
    Array.isArray(item.folders) ||
    Array.isArray(item.subdecks) ||
    Array.isArray(item.decks)
  ) {
    return false;
  }
  return Boolean(
    item.front !== undefined ||
      item.frente !== undefined ||
      item.pergunta !== undefined ||
      item.question !== undefined ||
      item.prompt !== undefined ||
      item.term !== undefined ||
      item.back !== undefined ||
      item.verso !== undefined ||
      item.resposta !== undefined ||
      item.answer !== undefined ||
      item.html_content !== undefined ||
      item.html !== undefined ||
      (Array.isArray(item.fields) && item.fields.length > 0),
  );
}

/**
 * Extrai e padroniza um objeto bruto de cartão (incluindo notas CrowdAnki `fields: [Front, Back]`,
 * chaves em português `frente`/`verso`/`pergunta`/`resposta` e Cloze do Anki) antes de passar
 * pelo normalizador guiado do Farolingo.
 */
function coerceRawCardAliases(rawCard, idx = 0) {
  if (!rawCard || typeof rawCard !== 'object') return null;

  const fieldsArr = Array.isArray(rawCard.fields) ? rawCard.fields : null;
  let rawFront =
    rawCard.front ??
    rawCard.frente ??
    rawCard.pergunta ??
    rawCard.question ??
    rawCard.prompt ??
    rawCard.term ??
    (fieldsArr ? fieldsArr[0] : undefined) ??
    rawCard.title ??
    '';

  let rawBack =
    rawCard.back ??
    rawCard.verso ??
    rawCard.resposta ??
    rawCard.answer ??
    rawCard.solution ??
    rawCard.definition ??
    (fieldsArr && fieldsArr.length > 1 ? fieldsArr[1] : undefined) ??
    '';

  rawFront = String(rawFront ?? '').trim();
  rawBack = String(rawBack ?? '').trim();

  const hasExplicitExplanation = Boolean(
    (rawCard.explanation && String(rawCard.explanation).trim()) ||
      (rawCard.explicacao && String(rawCard.explicacao).trim()) ||
      (rawCard.extra && String(rawCard.extra).trim()),
  );
  let explicitExplanation = String(
    rawCard.explanation || rawCard.explicacao || rawCard.extra || '',
  ).trim();

  let clozeSentence = String(rawCard.cloze_sentence || '').trim();
  let clozeTarget = String(rawCard.cloze_target || '').trim();
  let bestMode = rawCard.best_mode || rawCard.preferred_mode || '';

  // Suporte nativo a notas Cloze vindas do Anki/CrowdAnki (`{{c1::resposta}}` no Front)
  if (/\{\{c\d+::/i.test(rawFront)) {
    if (!clozeSentence) clozeSentence = rawFront;
    const clozes = parseClozeSegments(rawFront).filter((s) => s.type === 'cloze');
    if (clozes.length > 0 && !clozeTarget) {
      clozeTarget = stripHtmlKeepMath(clozes[0].answer || '');
    }
    if (!rawBack) {
      rawBack = clozes.map((s) => s.answer).join(' · ') || unwrapAllClozeText(rawFront);
    } else if (fieldsArr && fieldsArr.length > 1 && !explicitExplanation) {
      // No modelo Cloze do Anki, fields[1] é o campo "Back Extra"
      explicitExplanation = rawBack;
      rawBack = clozes.map((s) => s.answer).join(' · ') || unwrapAllClozeText(rawFront);
    }
    if (!bestMode) bestMode = 'cloze';
  }

  const rawHtml =
    rawCard.html_content ||
    rawCard.html ||
    rawCard.interactive_html ||
    rawCard.content_html ||
    '';

  if (!rawFront && !rawHtml) return null;

  return {
    ...rawCard,
    front: rawFront || `Cartão #${idx + 1}`,
    back: rawBack || unwrapAllClozeText(rawFront),
    cloze_sentence: clozeSentence || rawCard.cloze_sentence,
    cloze_target: clozeTarget || rawCard.cloze_target,
    best_mode: bestMode || rawCard.best_mode || 'flashcard',
    explanation: explicitExplanation,
    mnemonic: String(rawCard.mnemonic || rawCard.macete || '').trim(),
    hint: String(rawCard.hint || rawCard.dica || '').trim(),
    tags: Array.isArray(rawCard.tags)
      ? rawCard.tags
      : typeof rawCard.tags === 'string' && rawCard.tags.trim()
        ? rawCard.tags.trim().split(/[\s,;]+/).filter(Boolean)
        : ['importado-json'],
    _hadExplicitExplanation: hasExplicitExplanation || Boolean(explicitExplanation),
  };
}

/**
 * Converte uma lista de cartões brutos de um baralho para cartões completos do Farolingo.
 */
function normalizeDeckCardList(rawCards = [], deckTitle = '') {
  if (!Array.isArray(rawCards) || rawCards.length === 0) return [];
  const coerced = rawCards.map((c, idx) => coerceRawCardAliases(c, idx)).filter(Boolean);
  if (coerced.length === 0) return [];

  const pack = tryParseAiGeneratedPack(
    JSON.stringify({
      deck: { title: deckTitle },
      cards: coerced,
    }),
  );
  if (!pack || !Array.isArray(pack.cards)) return [];

  // Mantém `explanation` vazia se o JSON original era um flashcard puro Frente/Verso sem explicação extra,
  // evitando repetir a resposta inteira num bloco redundante!
  const preservedFields = [
    'uid', 'cardUid', 'card_uid', 'note_id', 'deck_id', 'deckUid', 'deck_uid',
    'legacyDeckId', 'sourceDeckId', 'state', 'stability', 'difficulty', 'ease_factor', 'interval_days',
    'due_ms', 'scheduled_new_ms', 'last_review_ms', 'fsrs_updated_at_ms', 'reps', 'lapses',
    'leeched', 'taught', 'suspended', 'buried_until_day', 'flag', 'card_ord', 'cloze_ord',
    'is_reversed_sibling', 'created_at_ms', 'updated_at_ms',
  ];
  return pack.cards.map((normCard, idx) => {
    const src = pack.cards.length === coerced.length ? coerced[idx] : null;
    const preserved = {};
    if (src) {
      for (const key of preservedFields) {
        if (src[key] !== undefined) preserved[key] = src[key];
      }
    }
    const normalized = { ...normCard, ...preserved };
    if (src && !src._hadExplicitExplanation) normalized.explanation = '';
    return normalized;
  });
}

/**
 * Extrai o caminho de pasta/baralho declarado em um objeto de baralho ou cartão.
 */
function resolveNodeOwnPath(node = {}) {
  const folderPart = normalizeHierarchyPath(
    node.folder ?? node.folderPath ?? node.folder_path ?? node.parent ?? '',
    { allowSlashSplit: true },
  );
  if (node.deck && typeof node.deck === 'object' && !Array.isArray(node.deck)) {
    const nestedDeckPath = resolveNodeOwnPath(node.deck);
    if (nestedDeckPath) {
      return joinDeckHierarchyPaths(folderPart, nestedDeckPath);
    }
  }
  const pathField = normalizeHierarchyPath(
    node.deck_path ?? node.deckPath ?? node.fullPath ?? node.full_path ?? '',
    { allowSlashSplit: false },
  );
  if (pathField) {
    return joinDeckHierarchyPaths(folderPart, pathField);
  }
  const stringDeckProp = typeof node.deck === 'string' ? node.deck : '';
  const rawName = normalizeHierarchyPath(
    node.title ??
      node.name ??
      stringDeckProp ??
      node.deckTitle ??
      node.deck_title ??
      node.deckName ??
      node.label ??
      '',
    { allowSlashSplit: false },
  );
  const fallbackPath =
    !rawName && typeof node.path === 'string'
      ? normalizeHierarchyPath(node.path, { allowSlashSplit: true })
      : '';
  return joinDeckHierarchyPaths(folderPart, rawName || fallbackPath);
}

/**
 * Faz o parse de qualquer JSON de baralhos (string ou objeto) e devolve a lista estruturada
 * de baralhos/subpastas preservando toda a hierarquia `Pasta::Subpasta::Baralho`.
 */
function parseHierarchicalDecksJson(
  rawInput,
  { rootPrefix = '', fallbackDeckTitle = 'Baralho Importado', validateReferences = false } = {},
) {
  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { ok: false, error: 'O conteúdo JSON está vazio.' };
    }
    let candidate = trimmed;
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      candidate = fenceMatch[1].trim();
    } else if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      const firstBrace = trimmed.indexOf('{');
      const lastBrace = trimmed.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        candidate = trimmed.slice(firstBrace, lastBrace + 1);
      }
    }

    try {
      parsed = JSON.parse(sanitizeUnescapedLatexInJson(candidate));
    } catch {
      try {
        parsed = JSON.parse(candidate);
      } catch (err) {
        return {
          ok: false,
          error: describeJsonSyntaxError(candidate, err),
        };
      }
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Formato JSON não reconhecido.' };
  }

  const cleanRootPrefix = normalizeHierarchyPath(rootPrefix, { allowSlashSplit: true });
  const deckBucketByPath = new Map();
  const caseInsensitivePaths = new Map();
  const deckIdentityPaths = new Map();
  const warnings = [];
  const referenceErrors = [];
  const addReferenceError = (message) => {
    if (!referenceErrors.includes(message)) referenceErrors.push(message);
  };

  function ensureDeckBucket(rawFullPath, meta = {}) {
    const finalPath =
      joinDeckHierarchyPaths(cleanRootPrefix, rawFullPath) ||
      joinDeckHierarchyPaths(cleanRootPrefix, fallbackDeckTitle) ||
      'Baralho Importado';
    // UID é a identidade canônica quando está presente. O caminho exato é o
    // fallback para JSON legado; nunca se usa capitalização como identidade.
    const importedUid = String(meta.uid || meta.deckUid || meta.deck_uid || '').trim();
    const legacyDeckId = String(meta.legacyDeckId || meta.sourceDeckId || '').trim();
    const identity = importedUid
      ? `uid:${importedUid}`
      : legacyDeckId
        ? `legacy:${legacyDeckId}`
        : '';
    // O caminho faz parte da chave interna para não concatenar dois nós que
    // declaram o mesmo UID em caminhos diferentes. A API estrita rejeita
    // esse conflito; o parser não destrói nenhum dos registros.
    const key = identity ? `${identity}::path:${finalPath}` : `path:${finalPath}`;
    if (identity) {
      const paths = deckIdentityPaths.get(identity) || new Set();
      paths.add(finalPath);
      deckIdentityPaths.set(identity, paths);
      if (paths.size > 1) {
        addReferenceError(`Identidade ${identity} aparece em caminhos conflitantes.`);
      }
    }
    const foldedKey = finalPath.toLocaleLowerCase('pt-BR');
    const previousPath = caseInsensitivePaths.get(foldedKey);
    if (previousPath && previousPath !== finalPath) {
      const warning = `Caminhos ${previousPath} e ${finalPath} diferem apenas por capitalização; ambos foram preservados.`;
      if (!warnings.includes(warning)) warnings.push(warning);
    } else {
      caseInsensitivePaths.set(foldedKey, finalPath);
    }
    if (!deckBucketByPath.has(key)) {
      const segments = finalPath.split('::');
      deckBucketByPath.set(key, {
        path: finalPath,
        ...(importedUid ? { uid: importedUid } : {}),
        ...(legacyDeckId ? { legacyDeckId } : {}),
        leafName: segments[segments.length - 1] || finalPath,
        folderSegments: segments.slice(0, -1),
        description: String(meta.description || meta.desc || '').trim(),
        icon: String(meta.icon || '').trim() || (segments.length > 1 ? '📘' : '📁'),
        color: String(meta.color || '').trim() || '#6366f1',
        rawCards: [],
        explicitEmptyAllowed: Boolean(meta.explicitEmptyAllowed),
      });
    } else {
      const existing = deckBucketByPath.get(key);
      if (meta.description && !existing.description) existing.description = String(meta.description).trim();
      if (meta.icon && (!existing.icon || existing.icon === '📘' || existing.icon === '📁')) {
        existing.icon = String(meta.icon).trim();
      }
      if (meta.color && existing.color === '#6366f1') existing.color = String(meta.color).trim();
      if (meta.explicitEmptyAllowed) existing.explicitEmptyAllowed = true;
    }
    return deckBucketByPath.get(key);
  }

  function appendCardsWithOptionalSubpath(cardsArray, defaultParentPath = '', defaultMeta = {}) {
    for (const c of cardsArray) {
      if (!c || typeof c !== 'object') continue;
      const perCardPath = normalizeHierarchyPath(
        c.deck ??
          c.deck_path ??
          c.deckPath ??
          c.deck_title ??
          c.deckTitle ??
          c.deckName ??
          c.subdeck ??
          c.folder ??
          c.path ??
          '',
        { allowSlashSplit: Boolean(c.folder || c.path) },
      );
      const targetPath = perCardPath
        ? joinDeckHierarchyPaths(defaultParentPath, perCardPath)
        : defaultParentPath || fallbackDeckTitle;
      const bucket = ensureDeckBucket(targetPath, defaultMeta);
      bucket.rawCards.push(c);
    }
  }

  function walkHierarchyNode(node, inheritedPath = '') {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      if (node.length > 0 && node.every(looksLikeCardItem)) {
        appendCardsWithOptionalSubpath(node, inheritedPath || fallbackDeckTitle);
        return;
      }
      for (const entry of node) {
        walkHierarchyNode(entry, inheritedPath);
      }
      return;
    }

    if (looksLikeCardItem(node)) {
      appendCardsWithOptionalSubpath([node], inheritedPath || fallbackDeckTitle);
      return;
    }

    const ownSegment = resolveNodeOwnPath(node);
    const currentPath = joinDeckHierarchyPaths(inheritedPath, ownSegment);

    // Cartões diretos neste nó (`cards` ou `notes` no CrowdAnki, ou `items` quando são cartões)
    const directCards = Array.isArray(node.cards)
      ? node.cards
      : Array.isArray(node.notes)
        ? node.notes
        : Array.isArray(node.items) && node.items.every(looksLikeCardItem)
          ? node.items
          : [];

    // Subpastas / sub-baralhos / arrays de packs `farolingo-pack-v1`
    const childCollections = [
      node.packs,
      node.folders,
      node.subfolders,
      node.children,
      node.subdecks,
      node.decks,
      Array.isArray(node.items) && !node.items.every(looksLikeCardItem) ? node.items : null,
    ].filter(Array.isArray);

    const hasChildNodes = childCollections.some((arr) => arr.length > 0);
    const nestedMeta =
      node.deck && typeof node.deck === 'object' && !Array.isArray(node.deck) ? node.deck : {};
    const nodeUid = node.uid || node.deckUid || node.deck_uid || nestedMeta.uid || nestedMeta.deckUid || '';
    const nodeLegacyDeckId = node.legacyDeckId || node.sourceDeckId || nestedMeta.legacyDeckId || '';

    if (directCards.length > 0) {
      const bucket = ensureDeckBucket(currentPath || fallbackDeckTitle, {
        uid: nodeUid,
        legacyDeckId: nodeLegacyDeckId,
        description: node.description || node.desc || nestedMeta.description,
        icon: node.icon || nestedMeta.icon,
        color: node.color || nestedMeta.color,
      });
      for (const c of directCards) {
        const subCardPath = normalizeHierarchyPath(
          c?.subdeck ?? c?.deck_path ?? c?.deckPath ?? c?.deck ?? c?.folder ?? '',
          { allowSlashSplit: Boolean(c?.folder) },
        );
        if (subCardPath) {
          const subBucket = ensureDeckBucket(joinDeckHierarchyPaths(currentPath, subCardPath), {
            icon: node.icon,
            color: node.color,
          });
          subBucket.rawCards.push(c);
        } else {
          bucket.rawCards.push(c);
        }
      }
    } else if (!hasChildNodes && currentPath) {
      // Folha explícita na árvore (mesmo com 0 cartões ainda, como pastas preparadas no Anki!)
      ensureDeckBucket(currentPath, {
        uid: nodeUid,
        legacyDeckId: nodeLegacyDeckId,
        description: node.description || node.desc,
        icon: node.icon,
        color: node.color,
        explicitEmptyAllowed: true,
      });
    }

    for (const arr of childCollections) {
      for (const child of arr) {
        if (typeof child === 'string') {
          ensureDeckBucket(joinDeckHierarchyPaths(currentPath, child), {
            explicitEmptyAllowed: true,
          });
        } else {
          walkHierarchyNode(child, currentPath);
        }
      }
    }
  }

  // Caso especial 1: Snapshot Relacional (`{ decks: [...], cards: [...] }`).
  // `deck_id` e `deck_uid` são referências tipadas; nunca se escolhe uma delas
  // por similaridade quando as duas existem.
  const hasDeckIdRef = (card) =>
    card && (card.deck_id !== undefined && card.deck_id !== null || card.deckId !== undefined && card.deckId !== null);
  const hasDeckUidRef = (card) =>
    card && (card.deck_uid !== undefined && card.deck_uid !== null || card.deckUid !== undefined && card.deckUid !== null);
  if (
    !Array.isArray(parsed) &&
    Array.isArray(parsed.decks) &&
    Array.isArray(parsed.cards) &&
    parsed.cards.some((c) => hasDeckIdRef(c) || hasDeckUidRef(c))
  ) {
    const bucketByDeckId = new Map();
    const bucketByDeckUid = new Map();
    const registerReference = (map, ref, bucket, label) => {
      if (ref === undefined || ref === null || String(ref).trim() === '') return;
      const key = String(ref);
      const previous = map.get(key);
      if (previous && previous !== bucket) {
        addReferenceError(`Referência ${label} ambígua: ${key}.`);
      } else {
        map.set(key, bucket);
      }
    };
    for (const d of parsed.decks) {
      if (!d || typeof d !== 'object') continue;
      const dPath = resolveNodeOwnPath(d) || `Baralho ${d.id || ''}`.trim();
      const deckUid = d.uid || d.deckUid || d.deck_uid || '';
      const bucket = ensureDeckBucket(dPath, {
        uid: deckUid,
        description: d.description,
        icon: d.icon,
        color: d.color,
        explicitEmptyAllowed: true,
      });
      if (d.id !== undefined && d.id !== null) registerReference(bucketByDeckId, d.id, bucket, 'deck_id');
      if (deckUid) registerReference(bucketByDeckUid, deckUid, bucket, 'deck_uid');
      if (Array.isArray(d.cards) && d.cards.length > 0) {
        bucket.rawCards.push(...d.cards);
      }
    }
    for (const c of parsed.cards) {
      if (!c || typeof c !== 'object') continue;
      const hasId = hasDeckIdRef(c);
      const hasUid = hasDeckUidRef(c);
      const idRef = c.deck_id ?? c.deckId;
      const uidRef = c.deck_uid ?? c.deckUid;
      const byId = hasId ? bucketByDeckId.get(String(idRef)) : null;
      const byUid = hasUid ? bucketByDeckUid.get(String(uidRef)) : null;
      if (hasId && !byId) addReferenceError(`Cartão referencia deck_id inexistente: ${idRef}.`);
      if (hasUid && !byUid) addReferenceError(`Cartão referencia deck_uid inexistente: ${uidRef}.`);
      if (byId && byUid && byId !== byUid) {
        addReferenceError(`Cartão tem deck_id e deck_uid apontando para baralhos diferentes.`);
      }
      const targetBucket = byId || byUid;
      if (targetBucket) {
        targetBucket.rawCards.push(c);
        continue;
      }
      // Sem validação estrita, mantém o comportamento de migração legada e
      // preserva o cartão em um caminho explícito/fallback. A rota estrita
      // rejeita o documento antes de chamar esta etapa de committing.
      const mappedPath = resolveNodeOwnPath(c) || fallbackDeckTitle;
      ensureDeckBucket(mappedPath).rawCards.push(c);
    }
  } else if (
    // Caso especial 2: Pacote `farolingo-pack-v1` com objeto `deck` + array `cards`
    !Array.isArray(parsed) &&
    parsed.deck &&
    typeof parsed.deck === 'object' &&
    Array.isArray(parsed.cards) &&
    !Array.isArray(parsed.decks) &&
    !Array.isArray(parsed.folders) &&
    !Array.isArray(parsed.children)
  ) {
    const baseDeckPath = resolveNodeOwnPath(parsed.deck) || fallbackDeckTitle;
    ensureDeckBucket(baseDeckPath, {
      uid: parsed.deck.uid || parsed.deck.deckUid || parsed.deck.deck_uid,
      description: parsed.deck.description,
      icon: parsed.deck.icon,
      color: parsed.deck.color,
    });
    appendCardsWithOptionalSubpath(parsed.cards, baseDeckPath, {
      uid: parsed.deck.uid || parsed.deck.deckUid || parsed.deck.deck_uid,
      description: parsed.deck.description,
      icon: parsed.deck.icon,
      color: parsed.deck.color,
    });
  } else if (!Array.isArray(parsed) && Array.isArray(parsed.tree)) {
    walkHierarchyNode(parsed.tree, resolveNodeOwnPath(parsed));
  } else {
    walkHierarchyNode(parsed, '');
  }

  // Normaliza cartões de cada baralho/subpasta encontrado
  const finalizedDecks = [];
  let totalCards = 0;
  const topFoldersSet = new Set();

  for (const bucket of deckBucketByPath.values()) {
    const cards = normalizeDeckCardList(bucket.rawCards, bucket.path);
    if (cards.length === 0 && !bucket.explicitEmptyAllowed) continue;
    totalCards += cards.length;
    const firstSeg = bucket.path.split('::')[0];
    if (firstSeg) topFoldersSet.add(firstSeg);
    finalizedDecks.push({
      path: bucket.path,
      ...(bucket.uid ? { uid: bucket.uid } : {}),
      ...(bucket.legacyDeckId ? { legacyDeckId: bucket.legacyDeckId } : {}),
      leafName: bucket.leafName,
      folderSegments: bucket.folderSegments,
      description:
        bucket.description ||
        (bucket.folderSegments.length > 0
          ? `Organizado em ${bucket.folderSegments.join(' › ')}`
          : 'Baralho importado via JSON'),
      icon: bucket.icon || '📘',
      color: bucket.color || '#6366f1',
      cards,
    });
  }

  // Ordenação natural estilo Anki (`[Matemática]`, `01 - ...`, `02 - ...`, `10 - ...`)
  finalizedDecks.sort((a, b) =>
    a.path.localeCompare(b.path, 'pt-BR', { numeric: true, sensitivity: 'base' }),
  );

  if (validateReferences && referenceErrors.length > 0) {
    return { ok: false, error: referenceErrors[0], details: referenceErrors };
  }
  if (finalizedDecks.length === 0) {
    return {
      ok: false,
      error:
        'Nenhum baralho ou cartão válido foi encontrado neste JSON. Verifique se há campos "front"/"back" (ou "frente"/"verso") ou uma árvore de "folders"/"decks"/"children".',
    };
  }

  return {
    ok: true,
    decks: finalizedDecks,
    totalDecks: finalizedDecks.length,
    totalCards,
    topFolders: Array.from(topFoldersSet),
    warnings,
    ...(referenceErrors.length ? { referenceErrors } : {}),
  };
}

/**
 * Exporta baralhos e cartões (toda a coleção ou uma pasta/subpasta específica) em um JSON
 * hierárquico limpo (`farolingo-hierarchy-v1`), mantendo a árvore exata de pastas e subpastas.
 */
function exportHierarchicalDecksJson(decks = [], cards = [], { folderPrefix = '' } = {}) {
  const cleanPrefix = normalizeHierarchyPath(folderPrefix);
  const selectedDecks = (decks || []).filter((d) => {
    const p = normalizeHierarchyPath(d.title);
    if (!p) return false;
    if (!cleanPrefix) return true;
    return p === cleanPrefix || p.startsWith(`${cleanPrefix}::`);
  });

  const cardsByDeckId = new Map();
  for (const c of cards || []) {
    if (!c || typeof c !== 'object' || c.deck_id === undefined || c.deck_id === null) continue;
    const deckKey = String(c.deck_id);
    const list = cardsByDeckId.get(deckKey) || [];
    // O formato portátil deve transportar UID, note_id e FSRS, não apenas o
    // par frente/verso. O backup completo fica disponível em outro endpoint.
    list.push({ ...c, front: c.front, back: c.back });
    cardsByDeckId.set(deckKey, list);
  }

  // Constrói árvore recursiva legível (`name`, `subfolders`, `cards`).
  // Chaves exatas evitam a fusão de "Foo" e "foo"; IDs são normalizados como
  // strings para não perder cartões quando um importador usar tipo diferente.
  const rootMap = new Map();
  const exportWarnings = [];
  for (const [deckIndex, d] of selectedDecks.entries()) {
    const segments = normalizeHierarchyPath(d.title).split('::').filter(Boolean);
    let currentMap = rootMap;
    let currentNode = null;
    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
      const seg = segments[segmentIndex];
      const isLeaf = segmentIndex === segments.length - 1;
      // Pastas comuns podem ser reutilizadas; folhas são identités independentes.
      // A chave interna não aparece no JSON e permite nós com o mesmo nome.
      const deckIdentity = d.uid ? `uid:${d.uid}` : `item:${deckIndex}`;
      const key = isLeaf ? `${seg}\u0000${deckIdentity}` : seg;
      const foldedKey = seg.toLocaleLowerCase('pt-BR');
      const sibling = Array.from(currentMap.values()).find(
        (node) => node.name.toLocaleLowerCase('pt-BR') === foldedKey,
      );
      if (sibling && sibling.name !== seg) {
        const warning = `Nomes ${sibling.name} e ${seg} diferem apenas por capitalização; ambos foram preservados.`;
        if (!exportWarnings.includes(warning)) exportWarnings.push(warning);
      }
      if (!currentMap.has(key)) {
        currentMap.set(key, {
          name: seg,
          icon: '📁',
          color: '#6366f1',
          description: '',
          cards: [],
          deckIds: [],
          childrenMap: new Map(),
          ...(isLeaf
            ? {
                isDeck: true,
                deckUid: String(d.uid || ''),
                // Sem UID canônico, mantemos uma identidade apenas dentro deste
                // documento para não concatenar dois itens legados.
                legacyDeckId: `export-${deckIndex}`,
              }
            : {}),
        });
      }
      currentNode = currentMap.get(key);
      if (isLeaf) {
        currentNode.isDeck = true;
        currentNode.deckUid = String(d.uid || '');
        currentNode.legacyDeckId = `export-${deckIndex}`;
      }
      currentMap = currentNode.childrenMap;
    }
    if (currentNode?.isDeck) {
      currentNode.icon = d.icon || currentNode.icon;
      currentNode.color = d.color || currentNode.color;
      currentNode.description = d.description || currentNode.description;
      currentNode.deckIds = Array.from(new Set([...(currentNode.deckIds || []), String(d.id)]));
      currentNode.cards.push(...(cardsByDeckId.get(String(d.id)) || []));
    }
  }

  function serializeNode(node) {
    const subfolders = Array.from(node.childrenMap.values())
      .map(serializeNode)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' }));
    const out = {
      name: node.name,
    };
    if (node.deckUid) out.uid = node.deckUid;
    if (node.legacyDeckId) out.legacyDeckId = node.legacyDeckId;
    if (node.description) out.description = node.description;
    if (node.deckIds?.length) out.deckIds = node.deckIds;
    if (node.icon) out.icon = node.icon;
    if (node.color) out.color = node.color;
    if (node.cards.length > 0 || subfolders.length === 0) {
      out.cards = node.cards;
    }
    if (subfolders.length > 0) {
      out.subfolders = subfolders;
    }
    return out;
  }

  const tree = Array.from(rootMap.values())
    .map(serializeNode)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' }));

  return {
    format: 'farolingo-hierarchy-v1',
    exported_at: new Date().toISOString(),
    root_folder: cleanPrefix || null,
    tree,
    warnings: exportWarnings,
  };
}

registerOnAG({
  exportHierarchicalDecksJson,
  joinDeckHierarchyPaths,
  normalizeHierarchyPath,
  parseHierarchicalDecksJson,
});

export {
  exportHierarchicalDecksJson,
  joinDeckHierarchyPaths,
  normalizeHierarchyPath,
  parseHierarchicalDecksJson,
};
