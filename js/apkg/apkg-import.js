import { getJSZip, registerOnAG } from '../env.js';
import { buildAnkiWebviewDocument } from '../core/anki-compat.js';
import {
  parseClozeSegments,
  splitPreservingMath,
  truncatePreservingMath,
  unwrapAllClozeText,
} from '../core/math-text.js';
import { compressDataUriToWebp } from '../utils/image.js';
import { sanitizeSvgMarkup } from '../utils/html-sanitizer.js';
import {
  FIELD_SEPARATOR,
  getSqlEngine,
  guessMime,
  maybeDecompress,
  parseProtobufFields,
  preserveStructuredHtmlIfPresent,
  queryObjects,
  stripHtml,
  uint8ToBase64,
} from './apkg-utils.js';

function guessAudioOrImageMime(filename = '') {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) return 'audio/mp4';
  if (lower.endsWith('.webm')) return 'audio/webm';
  return guessMime(filename);
}

const MAX_APKG_FILE_BYTES = 180 * 1024 * 1024; // 180 MB
const MAX_ZIP_ENTRIES = 12_000;
const MAX_SQLITE_BYTES = 128 * 1024 * 1024;
const MAX_SINGLE_MEDIA_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_MEDIA_BYTES = 160 * 1024 * 1024;
const MAX_MEDIA_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_APKG_CARD_ROWS = 15_000;

function getDeclaredZipEntrySize(entry) {
  const size = Number(entry?._data?.uncompressedSize);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

function getDeclaredZipEntryCompressedSize(entry) {
  const size = Number(entry?._data?.compressedSize);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

async function importApkgInBrowser(arrayBuffer, fallbackTitle = 'Baralho Importado (.apkg)') {
  if (!arrayBuffer || arrayBuffer.byteLength > MAX_APKG_FILE_BYTES) {
    throw new Error('Arquivo .apkg excede o limite de segurança de 180 MB.');
  }
  const SQL = await getSqlEngine();
  const zip = await getJSZip().loadAsync(arrayBuffer);

  const zipEntryNames = Object.keys(zip.files || {});
  if (zipEntryNames.length > MAX_ZIP_ENTRIES) {
    throw new Error(
      `Pacote .apkg contém entradas demais (${zipEntryNames.length} > limite de ${MAX_ZIP_ENTRIES}).`,
    );
  }

  const chosen =
    zip.file('collection.anki21b') ||
    zip.file('collection.anki21') ||
    zip.file('collection.anki2');

  if (!chosen) {
    throw new Error('Arquivo .apkg inválido: banco interno não encontrado.');
  }

  const declaredChosenSize = getDeclaredZipEntrySize(chosen);
  const declaredChosenCompressedSize = getDeclaredZipEntryCompressedSize(chosen);
  if (
    declaredChosenSize === null ||
    declaredChosenSize > MAX_SQLITE_BYTES ||
    (declaredChosenCompressedSize !== null && declaredChosenCompressedSize > MAX_SQLITE_BYTES)
  ) {
    // Sem metadados confiáveis não extraímos um banco potencialmente perigoso.
    throw new Error('Banco interno do .apkg excede o limite de segurança ou não tem tamanho declarado.');
  }
  const rawChosenBytes = await chosen.async('uint8array');
  if (rawChosenBytes.byteLength > MAX_SQLITE_BYTES) {
    throw new Error('Banco interno do .apkg excede o limite de segurança de 128 MB.');
  }
  const sqliteBytes = maybeDecompress(rawChosenBytes);
  if (sqliteBytes.byteLength > MAX_SQLITE_BYTES) {
    throw new Error('Banco SQLite descompactado excede o limite de segurança de 128 MB.');
  }
  const db = new SQL.Database(sqliteBytes);

  // Extrai imagens (otimizadas p/ WebP) e áudios (`[sound:arquivo.mp3]`) com proteção contra zip-bomb
  const mediaUrlMap = {};
  let totalUnpackedMediaBytes = 0;
  let skippedLargeMediaCount = 0;
  const mediaEntry = zip.file('media');
  if (mediaEntry) {
    try {
      const declaredManifestSize = getDeclaredZipEntrySize(mediaEntry);
      const declaredManifestCompressedSize = getDeclaredZipEntryCompressedSize(mediaEntry);
      if (
        declaredManifestSize === null ||
        declaredManifestSize > MAX_MEDIA_MANIFEST_BYTES ||
        (declaredManifestCompressedSize !== null &&
          declaredManifestCompressedSize > MAX_MEDIA_MANIFEST_BYTES)
      ) {
        skippedLargeMediaCount += 1;
      } else {
        const rawManifest = maybeDecompress(await mediaEntry.async('uint8array'));
        if (rawManifest.byteLength <= MAX_MEDIA_MANIFEST_BYTES) {
          const text = new TextDecoder().decode(rawManifest).trim();
          let manifest = {};
          if (text.startsWith('{')) {
            manifest = JSON.parse(text);
          } else {
            const top = parseProtobufFields(rawManifest);
            (top[1] || []).forEach((entryBuf, idx) => {
              const sub = parseProtobufFields(entryBuf);
              if (sub[1]?.[0]) {
                manifest[String(idx)] = new TextDecoder().decode(sub[1][0]);
              }
            });
          }

          for (const [k, filename] of Object.entries(manifest)) {
            const mf = zip.file(String(k));
            if (!mf || !filename) continue;
            const declaredMediaSize = getDeclaredZipEntrySize(mf);
            const declaredMediaCompressedSize = getDeclaredZipEntryCompressedSize(mf);
            if (
              declaredMediaSize === null ||
              declaredMediaSize > MAX_SINGLE_MEDIA_BYTES ||
              totalUnpackedMediaBytes + declaredMediaSize > MAX_TOTAL_MEDIA_BYTES ||
              (declaredMediaCompressedSize !== null &&
                declaredMediaCompressedSize > MAX_SINGLE_MEDIA_BYTES)
            ) {
              skippedLargeMediaCount++;
              continue;
            }
            const compressedChunk = await mf.async('uint8array');
            if (compressedChunk.byteLength > MAX_SINGLE_MEDIA_BYTES) {
              skippedLargeMediaCount++;
              continue;
            }
            const bytes = maybeDecompress(compressedChunk);
            if (
              bytes.byteLength > MAX_SINGLE_MEDIA_BYTES ||
              totalUnpackedMediaBytes + bytes.byteLength > MAX_TOTAL_MEDIA_BYTES
            ) {
              skippedLargeMediaCount++;
              continue;
            }
            totalUnpackedMediaBytes += bytes.byteLength;
            const mime = guessAudioOrImageMime(filename);
            if (mime === 'image/svg+xml') {
              const rawSvg = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
              const cleanSvg = sanitizeSvgMarkup(rawSvg);
              const cleanBytes = new TextEncoder().encode(cleanSvg);
              mediaUrlMap[filename] = `data:image/svg+xml;base64,${uint8ToBase64(cleanBytes)}`;
            } else {
              const rawDataUri = `data:${mime};base64,${uint8ToBase64(bytes)}`;
              if (mime.startsWith('image/')) {
                mediaUrlMap[filename] = await compressDataUriToWebp(rawDataUri, 1100, 0.82);
              } else if (mime.startsWith('audio/')) {
                mediaUrlMap[filename] = rawDataUri;
              }
            }
          }
        } else {
          skippedLargeMediaCount += 1;
        }
      }
    } catch (err) {
      skippedLargeMediaCount += 1;
      console.warn('Farolingo: mídia APKG ignorada após falha de leitura/validação.', err);
    }
  }

  try {
    const importNowMs = Date.now();
    let colCrtSec = Math.floor(importNowMs / 1000);
    let decks = {};
    let models = {};
    const colRows = queryObjects(db, 'SELECT crt, models, decks FROM col LIMIT 1');
    if (colRows[0]?.crt && Number(colRows[0].crt) > 0) {
      colCrtSec = Number(colRows[0].crt);
    }
    if (colRows[0]?.decks && String(colRows[0].decks).trim().length > 2) {
      try {
        decks = JSON.parse(colRows[0].decks);
      } catch {}
    }
    if (colRows[0]?.models && String(colRows[0].models).trim().length > 2) {
      try {
        models = JSON.parse(colRows[0].models);
      } catch {}
    }
    if (Object.keys(decks).length === 0) {
      for (const d of queryObjects(db, 'SELECT id, name FROM decks')) {
        decks[String(d.id)] = {
          id: d.id,
          name: String(d.name || '')
            .replace(/\x1f/g, '::')
            .replace(/\s*::\s*/g, '::'),
        };
      }
    }

    const deckNames = Object.values(decks).filter(
      (d) => d.name && !['default', 'padrão'].includes(String(d.name).toLowerCase()),
    );
    const deckTitle = String(deckNames[0]?.name || fallbackTitle).replace(/\s*::\s*/g, '::');

    const rowCount = Number(
      queryObjects(
        db,
        'SELECT COUNT(*) AS total FROM cards c JOIN notes n ON c.nid = n.id',
      )[0]?.total || 0,
    );
    if (!Number.isSafeInteger(rowCount) || rowCount < 0) {
      throw new Error('Não foi possível validar a quantidade de cartões do .apkg.');
    }
    if (rowCount > MAX_APKG_CARD_ROWS) {
      throw new Error(
        `Pacote .apkg contém ${rowCount} cartões; o limite seguro é ${MAX_APKG_CARD_ROWS}. Nenhuma importação parcial foi aplicada.`,
      );
    }
    const rows = queryObjects(
      db,
      `SELECT c.id as cid, c.nid, c.did, c.ord, c.type, c.queue, c.due, c.flags, c.ivl, c.factor, c.reps, c.lapses, c.data as cdata,
            n.mid, n.flds, n.tags
     FROM cards c JOIN notes n ON c.nid = n.id`,
    );

    const parsed = rows.map((r) => {
      let primaryImageUrl = '';
      let primaryAudioUri = '';

      const flds = String(r.flds || '')
        .split(FIELD_SEPARATOR)
        .map((fld) =>
          fld
            .replace(/<img\b[^>]*?\bsrc=(["'])([^"']+)\1[^>]*>/gi, (m, q, src) => {
              const clean = decodeURIComponent(src.trim());
              const resolved = mediaUrlMap[clean] || mediaUrlMap[src.trim()] || src;
              if (!primaryImageUrl && resolved) primaryImageUrl = resolved;
              return `<img src="${resolved}" style="max-width:100%;border-radius:12px" />`;
            })
            .replace(/\[sound:([^\]]+)\]/gi, (_, soundFile) => {
              const clean = soundFile.trim();
              const resolved = mediaUrlMap[clean] || mediaUrlMap[decodeURIComponent(clean)] || '';
              if (resolved && !primaryAudioUri) primaryAudioUri = resolved;
              return resolved
                ? `<audio controls preload="none" src="${resolved}" style="height:34px;max-width:240px;vertical-align:middle"></audio>`
                : '';
            }),
        );

      const model = models[String(r.mid)] || null;
      const ordNum = Number(r.ord || 0);
      const tmpl = model?.tmpls?.[ordNum] || model?.tmpls?.[0] || null;

      // Suporte a Basic & Reversed (quando o template 2 inverte {{Back}} na frente)
      const isReversedTemplate = Boolean(
        tmpl &&
          ordNum > 0 &&
          /\{\{\s*Back\s*\}\}/i.test(tmpl.qfmt || '') &&
          !/\{\{\s*Front\s*\}\}/i.test(tmpl.qfmt || ''),
      );

      const rawFront = isReversedTemplate ? flds[1] || flds[0] || 'Pergunta' : flds[0] || 'Pergunta';
      const rawBack = isReversedTemplate ? flds[0] || 'Resposta' : flds[1] || flds[0] || 'Resposta';

      const modelHasScript = Boolean(
        tmpl &&
          /<(script|canvas|input|button)\b|pycmd|onShownHook/i.test(
            `${tmpl.qfmt || ''}${tmpl.afmt || ''}`,
          ),
      );

      const hasInteractiveDom =
        modelHasScript ||
        /<(script|svg|canvas|input|button|select|iframe)\b/i.test(rawFront) ||
        /<(script|svg|canvas|input|button|select)\b/i.test(rawBack);

      let customHtml = '';
      if (modelHasScript && model && tmpl) {
        const fieldDict = {};
        (model.flds || []).forEach((fDef, idx) => {
          fieldDict[fDef.name || `Field${idx}`] = flds[idx] || '';
        });
        customHtml = buildAnkiWebviewDocument({
          qfmt: tmpl.qfmt,
          afmt: tmpl.afmt,
          css: model.css || '',
          fields: fieldDict,
          ord: ordNum,
        });
      } else if (hasInteractiveDom) {
        customHtml = `<div class="anki-imported-template"><div>${rawFront}</div><details style="margin-top:14px"><summary style="cursor:pointer;font-weight:700;padding:8px 12px;background:#eef2ff;border-radius:10px;display:inline-block">Mostrar resposta</summary><div style="margin-top:10px">${rawBack}</div></details></div>`;
      }

      let frontClean = stripHtml(rawFront);
      let backClean = stripHtml(rawBack);
      let displayBack = preserveStructuredHtmlIfPresent(rawBack, backClean);
      let clozeSentence = '';
      let preserveBackMultiSteps = false;

      // Preserva cartões de resolução em etapas (`{{c1::...}}` + `{{c2::...}}`) no verso
      const backClozeNums = new Set(
        [...String(rawBack || '').matchAll(/\{\{c(\d+)::/gi)].map((m) => Number(m[1])),
      );
      if (backClozeNums.size >= 2) {
        preserveBackMultiSteps = true;
        displayBack = stripHtml(rawBack);
        backClean = unwrapAllClozeText(displayBack);
      }

      // Cloze Note Type do Anki (respeita `ord` para c1, c2, c3...)
      const clozeSegs = parseClozeSegments(rawFront);
      const targetClozeNum = ordNum + 1;
      const matchingClozes = clozeSegs.filter(
        (s) => s.type === 'cloze' && Number(s.clozeNum || 1) === targetClozeNum,
      );
      const activeClozes =
        matchingClozes.length > 0 ? matchingClozes : clozeSegs.filter((s) => s.type === 'cloze').slice(0, 1);

      if (activeClozes.length > 0) {
        const activeNum = Number(activeClozes[0].clozeNum || 1);
        backClean = activeClozes.map((s) => stripHtml(s.answer)).join(' · ');
        displayBack = preserveBackMultiSteps ? displayBack : backClean;
        frontClean = stripHtml(
          clozeSegs
            .map((s) => {
              if (s.type !== 'cloze') return s.value;
              return Number(s.clozeNum || 1) === activeNum
                ? `[ ${s.hint ? stripHtml(s.hint) : '______'} ]`
                : stripHtml(s.answer);
            })
            .join(''),
        );
        clozeSentence = stripHtml(
          clozeSegs
            .map((s) => {
              if (s.type !== 'cloze') return s.value;
              return Number(s.clozeNum || 1) === activeNum
                ? `{{c1::${stripHtml(s.answer)}}}`
                : stripHtml(s.answer);
            })
            .join(''),
        );
      }

      const extra = flds
        .slice(2)
        .map((x) => stripHtml(x))
        .filter(Boolean)
        .join(' | ');

      const rawSub = String(decks[String(r.did)]?.name || '')
        .replace(/\x1f/g, '::')
        .replace(/\s*::\s*/g, '::')
        .trim();
      const subPath =
        rawSub && !['default', 'padrão'].includes(rawSub.toLowerCase()) ? rawSub : deckTitle;

      // Preserva estabilidade/dificuldade do FSRS nativo do Anki 23.10+ (`c.data` JSON)
      let ankiStability = 0;
      let ankiDifficulty = 5;
      if (r.cdata && String(r.cdata).trim().startsWith('{')) {
        try {
          const cd = JSON.parse(r.cdata);
          if (cd.s) ankiStability = Number(cd.s);
          if (cd.d) ankiDifficulty = Math.min(10, Math.max(1, Number(cd.d)));
        } catch {}
      }

      const flagNum = Number(r.flags || 0) & 7;
      const baseTags = String(r.tags || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (flagNum > 0) baseTags.push(`flag-${flagNum}`);

      const cardTypeNum = Number(r.type || 0);
      const queueNum = Number(r.queue || 0);
      const rawDue = Number(r.due || 0);
      const ivlNum = Math.max(0, Number(r.ivl || 0));
      let dueMs = importNowMs;
      let lastReviewMs = 0;

      if (cardTypeNum === 2) {
        // Anki review cards: `c.due` = dias inteiros desde `col.crt`
        dueMs = (colCrtSec + rawDue * 86_400) * 1000;
        lastReviewMs = Math.max(0, dueMs - Math.max(1, ivlNum) * 86_400_000);
      } else if (cardTypeNum === 1 || cardTypeNum === 3) {
        if (rawDue > 100_000_000) {
          dueMs = rawDue * 1000;
        } else if (rawDue > 0) {
          dueMs = (colCrtSec + rawDue * 86_400) * 1000;
        }
        lastReviewMs = Math.min(importNowMs, Math.max(0, dueMs - 10 * 60_000));
      }

      return {
        deck_path: subPath,
        note_id: r.nid ? String(r.nid) : '',
        card_ord: ordNum,
        front: frontClean || 'Observe a imagem e responda:',
        back: backClean || 'Verificado',
        displayBack: displayBack || backClean || 'Verificado',
        preserveBackMultiSteps,
        isClozeNote: activeClozes.length > 0,
        hasInteractiveDom,
        customHtml,
        modelCss: model?.css || '',
        extra,
        clozeSentence: clozeSentence || `${frontClean}: {{c1::${backClean}}}`,
        primaryImageUrl,
        primaryAudioUri,
        ivl: ivlNum,
        dueMs,
        lastReviewMs,
        ankiStability,
        ankiDifficulty,
        factor: Number(r.factor || 2500) / 1000,
        reps: Number(r.reps || 0),
        lapses: Number(r.lapses || 0),
        type: cardTypeNum,
        suspended: queueNum === -1,
        flag: flagNum,
        tags: baseTags,
      };
    });

    const uniqueBacks = Array.from(
      new Set(parsed.map((p) => p.back).filter((b) => b && b.length <= 120)),
    );
    const backsByDeck = new Map();
    for (const p of parsed) {
      if (!p.back || p.back.length > 120) continue;
      const arr = backsByDeck.get(p.deck_path) || [];
      if (!arr.includes(p.back)) arr.push(p.back);
      backsByDeck.set(p.deck_path, arr);
    }

    const deckVocabularyTokens = Array.from(
      new Set(
        parsed
          .flatMap((p) => splitPreservingMath(p.back || ''))
          .map((t) => String(t || '').trim())
          .filter((t) => t.length >= 3 && t.length <= 36),
      ),
    );

    const cards = parsed.map((item, idx) => {
      const localPool = (backsByDeck.get(item.deck_path) || []).filter((b) => b !== item.back);
      const globalPool = uniqueBacks.filter(
        (b) => b !== item.back && !localPool.includes(b),
      );
      const candidateBacks = [...localPool, ...globalPool];
      const distractors = [];
      if (candidateBacks.length > 0) {
        const len = candidateBacks.length;
        const startOffset = (idx * 7 + (item.front?.length || 0) * 3) % len;
        const step = len > 3 && len % 2 === 0 ? 3 : len > 5 ? 2 : 1;
        for (let k = 0; k < len && distractors.length < 3; k++) {
          const cand = candidateBacks[(startOffset + k * step) % len];
          if (cand && !distractors.includes(cand)) distractors.push(cand);
        }
      }
      while (distractors.length < 3) {
        distractors.push(`Alternativa complementar #${distractors.length + 1}`);
      }
      const blocks = splitPreservingMath(item.back);
      const blockLowerSet = new Set(blocks.map((b) => String(b).toLowerCase()));
      const distractorBlocks = [];
      if (deckVocabularyTokens.length > 0) {
        const vLen = deckVocabularyTokens.length;
        const vStart = (idx * 11 + blocks.length * 5) % vLen;
        for (let k = 0; k < vLen && distractorBlocks.length < 4; k++) {
          const tok = deckVocabularyTokens[(vStart + k * 3) % vLen];
          if (tok && !blockLowerSet.has(tok.toLowerCase()) && !distractorBlocks.includes(tok)) {
            distractorBlocks.push(tok);
          }
        }
      }

      const finalBack = item.preserveBackMultiSteps
        ? item.displayBack
        : unwrapAllClozeText(item.displayBack || item.back);

      return {
        deck_path: item.deck_path || deckTitle,
        note_id: item.note_id || '',
        card_ord: item.card_ord || 0,
        card_type: item.hasInteractiveDom
          ? 'html_interactive'
          : item.isClozeNote
            ? 'cloze'
            : 'guided_concept',
        title: truncatePreservingMath(item.front, 50),
        front: unwrapAllClozeText(item.front),
        back: finalBack,
        image_url: item.primaryImageUrl || '',
        image_caption: '',
        audio_data_uri: item.primaryAudioUri || '',
        match_left: unwrapAllClozeText(item.front),
        match_right: unwrapAllClozeText(item.back),
        explanation:
          item.extra ||
          `Importado de "${deckTitle}": relacione "${truncatePreservingMath(item.front, 45)}" a "${truncatePreservingMath(item.back, 55)}".`,
        mnemonic: `Foco: "${blocks.slice(0, 3).join(' ')}"`,
        hint: /[$\\]/.test(item.back)
          ? 'Lembre da expressão matemática principal!'
          : `Começa com "${item.back.slice(0, 3)}..."`,
        cloze_sentence: item.clozeSentence,
        cloze_target: item.back,
        distractors,
        word_bank: { correctBlocks: blocks, distractorBlocks },
        html_content: item.customHtml || '',
        css_content: item.hasInteractiveDom ? '' : item.modelCss || '',
        js_content: '',
        suspended: Boolean(item.suspended),
        flag: item.flag || 0,
        taught: item.reps > 0 || item.type > 0,
        note_type: item.isClozeNote ? 'cloze' : 'basic',
        state:
          item.type === 2
            ? 'review'
            : item.type === 3
              ? 'relearning'
              : item.type === 1
                ? 'learning'
                : 'new',
        stability: item.ankiStability > 0 ? item.ankiStability : item.ivl > 0 ? item.ivl : 0,
        difficulty: item.ankiDifficulty || 5,
        ease_factor: item.factor || 2.5,
        interval_days: item.ivl,
        due_ms: item.dueMs,
        last_review_ms: item.lastReviewMs,
        reps: item.reps,
        lapses: item.lapses,
        leeched: item.lapses >= 6 ? 1 : 0,
        tags: Array.from(
          new Set([...item.tags, 'anki-original', ...(item.isClozeNote ? ['modo-cloze'] : [])]),
        ),
      };
    });

    return {
      title: deckTitle,
      description: `Importado do Anki com ${cards.length} cartões.`,
      cards,
      stats: {
        totalRowsInDb: rowCount,
        importedCardsCount: cards.length,
        skippedEmptyRows: Math.max(0, rowCount - cards.length),
        mediaImportedCount: Object.keys(mediaUrlMap).length,
        skippedLargeMediaCount,
        hitRowCap: false,
      },
    };
  } finally {
    db.close();
  }
}

registerOnAG({ importApkgInBrowser });
export { importApkgInBrowser };
