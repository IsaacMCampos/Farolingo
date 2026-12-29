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
  const lowerParent = cleanParent.toLowerCase();
  const lowerChild = cleanChild.toLowerCase();
  if (lowerChild === lowerParent) return cleanChild;
  if (lowerChild.startsWith(`${lowerParent}::`)) return cleanChild;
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
  return pack.cards.map((normCard, idx) => {
    const src = coerced[idx];
    if (src && !src._hadExplicitExplanation) {
      return {
        ...normCard,
        explanation: '',
      };
    }
    return normCard;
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
function parseHierarchicalDecksJson(rawInput, { rootPrefix = '', fallbackDeckTitle = 'Baralho Importado' } = {}) {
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

  function ensureDeckBucket(rawFullPath, meta = {}) {
    const finalPath =
      joinDeckHierarchyPaths(cleanRootPrefix, rawFullPath) ||
      joinDeckHierarchyPaths(cleanRootPrefix, fallbackDeckTitle) ||
      'Baralho Importado';
    const key = finalPath.toLowerCase();
    if (!deckBucketByPath.has(key)) {
      const segments = finalPath.split('::');
      deckBucketByPath.set(key, {
        path: finalPath,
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

    if (directCards.length > 0) {
      const bucket = ensureDeckBucket(currentPath || fallbackDeckTitle, {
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

  // Caso especial 1: Snapshot Relacional (`{ decks: [...], cards: [...] }` onde cartões usam `deck_id`)
  if (
    !Array.isArray(parsed) &&
    Array.isArray(parsed.decks) &&
    Array.isArray(parsed.cards) &&
    parsed.cards.some((c) => c && (c.deck_id !== undefined || c.deckId !== undefined))
  ) {
    const pathByDeckId = new Map();
    for (const d of parsed.decks) {
      if (!d || typeof d !== 'object') continue;
      const dPath = resolveNodeOwnPath(d) || `Baralho ${d.id || ''}`.trim();
      if (d.id !== undefined) pathByDeckId.set(String(d.id), dPath);
      const bucket = ensureDeckBucket(dPath, {
        description: d.description,
        icon: d.icon,
        color: d.color,
        explicitEmptyAllowed: true,
      });
      if (Array.isArray(d.cards) && d.cards.length > 0) {
        bucket.rawCards.push(...d.cards);
      }
    }
    for (const c of parsed.cards) {
      if (!c || typeof c !== 'object') continue;
      const refId = c.deck_id ?? c.deckId;
      const mappedPath =
        (refId !== undefined && pathByDeckId.get(String(refId))) ||
        resolveNodeOwnPath(c) ||
        fallbackDeckTitle;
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
      description: parsed.deck.description,
      icon: parsed.deck.icon,
      color: parsed.deck.color,
    });
    appendCardsWithOptionalSubpath(parsed.cards, baseDeckPath, {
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
    const list = cardsByDeckId.get(c.deck_id) || [];
    list.push({
      front: c.front,
      back: c.back,
      ...(c.is_mental_speed ? { is_mental_speed: true } : {}),
      ...(c.mental_answer ? { mental_answer: c.mental_answer } : {}),
      ...(Array.isArray(c.mental_steps) && c.mental_steps.length > 0
        ? { mental_steps: c.mental_steps }
        : {}),
      ...(c.quiz_answer ? { quiz_answer: c.quiz_answer } : {}),
      ...(c.explanation ? { explanation: c.explanation } : {}),
      ...(c.mnemonic ? { mnemonic: c.mnemonic } : {}),
      ...(c.hint ? { hint: c.hint } : {}),
      ...(c.card_type && c.card_type !== 'guided_concept' ? { card_type: c.card_type } : {}),
      ...(c.cloze_sentence ? { cloze_sentence: c.cloze_sentence } : {}),
      ...(c.cloze_target ? { cloze_target: c.cloze_target } : {}),
      ...(Array.isArray(c.distractors) && c.distractors.length > 0
        ? { distractors: c.distractors }
        : {}),
      ...(c.word_bank ? { word_bank: c.word_bank } : {}),
      ...(Array.isArray(c.variants) && c.variants.length > 0 ? { variants: c.variants } : {}),
      ...(c.mindmap ? { mindmap: c.mindmap } : {}),
      ...(c.molecule_3d ? { molecule_3d: c.molecule_3d } : {}),
      ...(c.image_url ? { image_url: c.image_url } : {}),
      ...(c.image_caption ? { image_caption: c.image_caption } : {}),
      ...(c.html_content ? { html_content: c.html_content } : {}),
      ...(Array.isArray(c.tags) && c.tags.length > 0 ? { tags: c.tags } : {}),
    });
    cardsByDeckId.set(c.deck_id, list);
  }

  // Constrói árvore recursiva legível (`name`, `subfolders`, `cards`)
  const rootMap = new Map();
  for (const d of selectedDecks) {
    const segments = normalizeHierarchyPath(d.title).split('::').filter(Boolean);
    let currentMap = rootMap;
    let currentNode = null;
    for (const seg of segments) {
      const key = seg.toLowerCase();
      if (!currentMap.has(key)) {
        currentMap.set(key, {
          name: seg,
          icon: '📁',
          color: '#6366f1',
          description: '',
          cards: [],
          childrenMap: new Map(),
        });
      }
      currentNode = currentMap.get(key);
      currentMap = currentNode.childrenMap;
    }
    if (currentNode) {
      currentNode.icon = d.icon || currentNode.icon;
      currentNode.color = d.color || currentNode.color;
      currentNode.description = d.description || currentNode.description;
      currentNode.cards = cardsByDeckId.get(d.id) || [];
    }
  }

  function serializeNode(node) {
    const subfolders = Array.from(node.childrenMap.values())
      .map(serializeNode)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' }));
    const out = {
      name: node.name,
    };
    if (node.description) out.description = node.description;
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
