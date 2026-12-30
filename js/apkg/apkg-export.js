import { getJSZip, registerOnAG } from '../env.js';
import { generateStableId } from '../core/identity.js';
import { FIELD_SEPARATOR, getSqlEngine, stripHtml } from './apkg-utils.js';

function dataUriToBytes(dataUri = '') {
  const m = String(dataUri || '').match(/^data:([^;,]+);base64,([\s\S]+)$/i);
  if (!m) return null;
  const mime = m[1].toLowerCase();
  const b64 = m[2].replace(/\s+/g, '');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ext = mime.includes('webp')
    ? 'webp'
    : mime.includes('png')
      ? 'png'
      : mime.includes('jpeg') || mime.includes('jpg')
        ? 'jpg'
        : mime.includes('mpeg')
          ? 'mp3'
          : mime.includes('ogg')
            ? 'ogg'
            : mime.includes('wav')
              ? 'wav'
              : 'bin';
  return { mime, ext, bytes };
}

/**
 * Exporta um baralho (e eventuais subbaralhos `::`) para um arquivo binário `.apkg`
 * 100% compatível com Anki Desktop / AnkiDroid / AnkiMobile, preservando:
 *   - Mídia externa e inline (`data:image/...` extraídos para arquivos reais no ZIP)
 *   - Hierarquia completa de pastas/subbaralhos `Pai::Filho::Neto` em `col.decks`
 *   - Vínculo de cartões irmãos (`note_id` compartilhando o mesmo `nid` no Anki para
 *     pares Frente↔Verso e lacunas Cloze múltiplas `c1, c2, ...`)
 *   - Suspensão, bandeiras coloridas (`flags`) e parâmetros FSRS (`stability`, `difficulty`)
 */
async function exportDeckToApkgInBrowser(deck, cards = [], subdecks = []) {
  const SQL = await getSqlEngine();
  const db = new SQL.Database();
  const mediaManifest = {};
  const mediaFiles = [];
  const mediaNameByDataUri = new Map();

  function registerMediaDataUri(dataUri, prefix = 'farolingo_media') {
    const raw = String(dataUri || '').trim();
    if (!raw) return null;
    if (mediaNameByDataUri.has(raw)) return mediaNameByDataUri.get(raw);
    const parsed = dataUriToBytes(raw);
    if (!parsed) return null;
    const idx = mediaFiles.length;
    const filename = `${prefix}_${idx}.${parsed.ext}`;
    mediaManifest[String(idx)] = filename;
    mediaFiles.push({ key: String(idx), bytes: parsed.bytes });
    mediaNameByDataUri.set(raw, filename);
    return filename;
  }

  /** Extrai `<img src="data:image/...">` ou strings data:image cruas para arquivos de mídia Anki. */
  function extractInlineDataUrisInField(html = '') {
    const str = String(html || '');
    if (!str.includes('data:')) return str;
    return str
      .replace(/src=(["'])(data:(?:image|audio)\/[^"']+)\1/gi, (full, quote, uri) => {
        const prefix = /^data:audio\//i.test(uri) ? 'aud' : 'img';
        const fname = registerMediaDataUri(uri, prefix);
        return fname ? `src=${quote}${fname}${quote}` : full;
      })
      .replace(/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+$/i, (uri) => {
        const fname = registerMediaDataUri(uri, 'img');
        return fname ? `<img src="${fname}">` : uri;
      });
  }

  try {
    db.run(`
    CREATE TABLE col (id integer PRIMARY KEY, crt integer NOT NULL, mod integer NOT NULL, scm integer NOT NULL, ver integer NOT NULL, dty integer NOT NULL, usn integer NOT NULL, ls integer NOT NULL, conf text NOT NULL, models text NOT NULL, decks text NOT NULL, dconf text NOT NULL, tags text NOT NULL);
    CREATE TABLE notes (id integer PRIMARY KEY, guid text NOT NULL, mid integer NOT NULL, mod integer NOT NULL, usn integer NOT NULL, tags text NOT NULL, flds text NOT NULL, sfld integer NOT NULL, csum integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
    CREATE TABLE cards (id integer PRIMARY KEY, nid integer NOT NULL, did integer NOT NULL, ord integer NOT NULL, mod integer NOT NULL, usn integer NOT NULL, type integer NOT NULL, queue integer NOT NULL, due integer NOT NULL, ivl integer NOT NULL, factor integer NOT NULL, reps integer NOT NULL, lapses integer NOT NULL, left integer NOT NULL, odue integer NOT NULL, odid integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
    CREATE TABLE revlog (id integer PRIMARY KEY, cid integer NOT NULL, usn integer NOT NULL, ease integer NOT NULL, ivl integer NOT NULL, lastIvl integer NOT NULL, factor integer NOT NULL, time integer NOT NULL, type integer NOT NULL);
    CREATE TABLE graves (usn integer NOT NULL, oid integer NOT NULL, type integer NOT NULL);
  `);

    const nowSec = Math.floor(Date.now() / 1000);
    const nowMs = Date.now();
    const rootDeckTitle = String(deck?.title || 'Farolingo')
      .split('::')
      .map((s) => s.trim())
      .filter(Boolean)
      .join('::') || 'Farolingo';

    let nextDeckIdSeq = nowMs;
    const deckIdByPath = {};
    const decks = {
      1: {
        id: 1,
        name: 'Default',
        mod: nowSec,
        usn: -1,
        lrnToday: [0, 0],
        revToday: [0, 0],
        newToday: [0, 0],
        timeToday: [0, 0],
        collapsed: false,
        desc: '',
        dyn: 0,
        conf: 1,
      },
    };

    function ensureAnkiDeckPath(rawPath, description = '') {
      const segments = String(rawPath || rootDeckTitle)
        .split('::')
        .map((s) => s.trim())
        .filter(Boolean);
      const cleanFull = segments.join('::') || rootDeckTitle;
      if (deckIdByPath[cleanFull]) return deckIdByPath[cleanFull];

      // Anki exige que todos os ancestrais `A`, `A::B` também existam em `col.decks`
      let acc = '';
      for (let i = 0; i < segments.length; i++) {
        acc = i === 0 ? segments[0] : `${acc}::${segments[i]}`;
        if (!deckIdByPath[acc]) {
          const did = nextDeckIdSeq++;
          deckIdByPath[acc] = did;
          decks[did] = {
            id: did,
            name: acc,
            mod: nowSec,
            usn: -1,
            lrnToday: [0, 0],
            revToday: [0, 0],
            newToday: [0, 0],
            timeToday: [0, 0],
            collapsed: false,
            desc: i === segments.length - 1 ? description || '' : '',
            dyn: 0,
            conf: 1,
          };
        }
      }
      return deckIdByPath[cleanFull];
    }

    const rootDeckId = ensureAnkiDeckPath(rootDeckTitle, deck?.description || '');
    for (const sd of subdecks || []) {
      if (sd?.title) ensureAnkiDeckPath(sd.title, sd.description || '');
    }
    for (const c of cards || []) {
      if (c?._deckTitle) ensureAnkiDeckPath(c._deckTitle, '');
    }

    const modelBaseId = nextDeckIdSeq + 10;
    const modelId = modelBaseId;
    const clozeModelId = modelBaseId + 1;
    const basicReversedModelId = modelBaseId + 2;

    const sharedCss =
      '.card { font-family: sans-serif; font-size: 18px; text-align: center; padding: 20px; } .front { font-weight: 700; } .back { color: #059669; font-weight: 600; margin-top: 12px; } .cloze { font-weight: 700; color: #2563eb; } .explain { margin-top: 14px; font-size: 15px; color: #475569; }';

    const basicFields = [
      { name: 'Front', ord: 0, sticky: false, rtl: false, font: 'Inter', size: 20 },
      { name: 'Back', ord: 1, sticky: false, rtl: false, font: 'Inter', size: 18 },
      { name: 'Explanation', ord: 2, sticky: false, rtl: false, font: 'Inter', size: 15 },
    ];

    const models = {
      [modelId]: {
        id: modelId,
        name: `${rootDeckTitle} (Farolingo)`,
        type: 0,
        mod: nowSec,
        usn: -1,
        sortf: 0,
        did: rootDeckId,
        tmpls: [
          {
            name: 'Card 1',
            ord: 0,
            qfmt: '<div class="front">{{Front}}</div>',
            afmt: '{{FrontSide}}<hr id="answer"><div class="back">{{Back}}</div>{{#Explanation}}<div class="explain">{{Explanation}}</div>{{/Explanation}}',
            bqfmt: '',
            bafmt: '',
            did: null,
          },
        ],
        flds: basicFields,
        css: sharedCss,
        latexPre: '',
        latexPost: '',
        tags: [],
        vers: [],
      },
      [basicReversedModelId]: {
        id: basicReversedModelId,
        name: `${rootDeckTitle} — Frente e Reverso (Farolingo)`,
        type: 0,
        mod: nowSec,
        usn: -1,
        sortf: 0,
        did: rootDeckId,
        tmpls: [
          {
            name: 'Card 1 (Frente → Verso)',
            ord: 0,
            qfmt: '<div class="front">{{Front}}</div>',
            afmt: '{{FrontSide}}<hr id="answer"><div class="back">{{Back}}</div>{{#Explanation}}<div class="explain">{{Explanation}}</div>{{/Explanation}}',
            bqfmt: '',
            bafmt: '',
            did: null,
          },
          {
            name: 'Card 2 (Verso → Frente)',
            ord: 1,
            qfmt: '<div class="front">{{Back}}</div>',
            afmt: '{{FrontSide}}<hr id="answer"><div class="back">{{Front}}</div>{{#Explanation}}<div class="explain">{{Explanation}}</div>{{/Explanation}}',
            bqfmt: '',
            bafmt: '',
            did: null,
          },
        ],
        flds: basicFields,
        css: sharedCss,
        latexPre: '',
        latexPost: '',
        tags: [],
        vers: [],
      },
      [clozeModelId]: {
        id: clozeModelId,
        name: `${rootDeckTitle} — Omissão Cloze (Farolingo)`,
        type: 1,
        mod: nowSec,
        usn: -1,
        sortf: 0,
        did: rootDeckId,
        tmpls: [
          {
            name: 'Cloze',
            ord: 0,
            qfmt: '<div class="front">{{cloze:Text}}</div>',
            afmt: '<div class="front">{{cloze:Text}}</div><hr id="answer">{{#Extra}}<div class="explain">{{Extra}}</div>{{/Extra}}',
            bqfmt: '',
            bafmt: '',
            did: null,
          },
        ],
        flds: [
          { name: 'Text', ord: 0, sticky: false, rtl: false, font: 'Inter', size: 20 },
          { name: 'Extra', ord: 1, sticky: false, rtl: false, font: 'Inter', size: 15 },
        ],
        css: sharedCss,
        latexPre: '',
        latexPost: '',
        tags: [],
        vers: [],
      },
    };

    const conf = {
      nextPos: 1,
      estTimes: true,
      activeDecks: Object.values(deckIdByPath),
      sortType: 'noteFld',
      timeLim: 0,
      sortBackwards: false,
      addToCur: true,
      curDeck: rootDeckId,
      newBury: true,
      newSpread: 0,
      dueCounts: true,
      curModel: String(modelId),
      collapseTime: 1200,
    };
    const dconf = {
      1: {
        id: 1,
        name: 'Default',
        replayq: true,
        lapse: { leechFails: 8, minInt: 1, delays: [10], leechAction: 0, mult: 0 },
        rev: {
          perDay: 200,
          fuzz: 0.05,
          ivlFct: 1,
          maxIvl: 36500,
          ease4: 1.3,
          bury: true,
          minSpace: 1,
        },
        timer: 0,
        maxTaken: 60,
        usn: 0,
        new: {
          perDay: 20,
          delays: [1, 10],
          separate: true,
          ints: [1, 4, 7],
          initialFactor: 2500,
          bury: true,
          order: 1,
        },
        mod: 0,
        autoplay: true,
      },
    };

    db.run('INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, "{}")', [
      nowSec,
      nowSec,
      nowMs,
      JSON.stringify(conf),
      JSON.stringify(models),
      JSON.stringify(decks),
      JSON.stringify(dconf),
    ]);

    // Agrupa cartões irmãos que compartilham o mesmo `note_id` sob uma única Nota Anki (`nid`)
    const noteGroups = [];
    const groupByNoteId = new Map();

    for (const c of cards || []) {
      const noteKey = c?.note_id ? String(c.note_id).trim() : '';
      if (noteKey) {
        if (!groupByNoteId.has(noteKey)) {
          const grp = { noteKey, cards: [] };
          groupByNoteId.set(noteKey, grp);
          noteGroups.push(grp);
        }
        groupByNoteId.get(noteKey).cards.push(c);
      } else {
        noteGroups.push({ noteKey: '', cards: [c] });
      }
    }

    let noteIdx = 0;
    let cardSeqIdx = 0;

    for (const grp of noteGroups) {
      const nid = noteIdx + 1;
      noteIdx += 1;
      const guid = generateStableId('anki');
      const groupCards = grp.cards;

      const isClozeGroup = groupCards.some((c) =>
        Boolean(
          c.note_type === 'cloze' ||
            c.card_type === 'cloze' ||
            /\{\{c\d+::/i.test(c.note_raw_cloze || '') ||
            /\{\{c\d+::/i.test(c.front || '') ||
            (Array.isArray(c.tags) && c.tags.includes('modo-cloze')),
        ),
      );
      const hasReverseSibling =
        !isClozeGroup &&
        groupCards.length > 1 &&
        groupCards.some((c) => Boolean(c.is_reversed_sibling) || Number(c.card_ord) === 1);

      const primary =
        groupCards.find((c) => !c.is_reversed_sibling && Number(c.card_ord || 0) === 0) ||
        groupCards[0];

      let mediaSuffix = '';
      if (primary.image_url && primary.image_url.startsWith('data:image/')) {
        const imgName = registerMediaDataUri(primary.image_url, 'img');
        if (imgName && !(primary.front || '').includes(imgName)) {
          mediaSuffix += `<br><img src="${imgName}">`;
        }
      }
      if (primary.audio_data_uri && primary.audio_data_uri.startsWith('data:audio/')) {
        const audName = registerMediaDataUri(primary.audio_data_uri, 'aud');
        if (audName) {
          mediaSuffix += ` [sound:${audName}]`;
        }
      }

      const mergedTags = Array.from(
        new Set(
          groupCards
            .flatMap((c) => c.tags || [])
            .filter((t) => !/^c\d+$/i.test(t) && t !== 'reverso'),
        ),
      );

      let targetModelId = modelId;
      let flds = '';
      let sfldText = '';

      if (isClozeGroup) {
        targetModelId = clozeModelId;
        let rawCloze =
          groupCards.map((c) => c.note_raw_cloze).find((s) => /\{\{c\d+::/i.test(s || '')) || '';
        if (!rawCloze) {
          if (groupCards.length > 1) {
            // Reconstrói texto multi-cloze caso `note_raw_cloze` não estivesse gravado em cartões legados
            let accText = String(primary.cloze_sentence || primary.front || '');
            accText = accText.replace(
              /\{\{c\d+::([\s\S]*?)\}\}/i,
              `{{c${Number(primary.cloze_ord || 1)}::$1}}`,
            );
            for (const sib of groupCards) {
              if (sib === primary) continue;
              const ord = Number(sib.cloze_ord || Number(sib.card_ord || 0) + 1);
              const ans = String(sib.back || sib.cloze_target || '').trim();
              if (ans && accText.includes(ans)) {
                accText = accText.replace(ans, `{{c${ord}::${ans}}}`);
              }
            }
            rawCloze = accText;
          } else {
            rawCloze = /\{\{c\d+::/i.test(primary.front || '')
              ? primary.front
              : /\{\{c\d+::/i.test(primary.cloze_sentence || '')
                ? primary.cloze_sentence
                : `${primary.front || ''}: {{c1::${primary.back || ''}}}`;
          }
        }
        const cleanClozeField = extractInlineDataUrisInField(rawCloze) + mediaSuffix;
        const cleanExtra = extractInlineDataUrisInField(primary.explanation || '');
        flds = [cleanClozeField, cleanExtra].join(FIELD_SEPARATOR);
        sfldText = stripHtml(cleanClozeField).slice(0, 60);
      } else {
        targetModelId = hasReverseSibling ? basicReversedModelId : modelId;
        const frontClean = extractInlineDataUrisInField(primary.front || '') + mediaSuffix;
        const rawBack =
          primary.card_type === 'html_interactive' && primary.html_content
            ? primary.html_content
            : primary.back || '';
        const backClean = extractInlineDataUrisInField(rawBack);
        const explainClean = extractInlineDataUrisInField(primary.explanation || '');
        flds = [frontClean, backClean, explainClean].join(FIELD_SEPARATOR);
        sfldText = stripHtml(frontClean).slice(0, 60);
      }

      db.run('INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, 0, 0, "")', [
        nid,
        guid,
        targetModelId,
        nowSec,
        ` ${mergedTags.join(' ')} `,
        flds,
        sfldText,
      ]);

      const usedOrds = new Set();
      groupCards.forEach((c, localIdx) => {
        const cid = cardSeqIdx + 1;
        cardSeqIdx += 1;
        const cardDid = c._deckTitle ? ensureAnkiDeckPath(c._deckTitle) : rootDeckId;

        let cardOrd = 0;
        if (isClozeGroup) {
          const clozeMatch = String(c.note_raw_cloze || c.front || c.cloze_sentence || '').match(
            /\{\{c(\d+)::/i,
          );
          cardOrd =
            c.cloze_ord !== undefined
              ? Math.max(0, Number(c.cloze_ord) - 1)
              : c.card_ord !== undefined
                ? Math.max(0, Number(c.card_ord))
                : clozeMatch
                  ? Math.max(0, Number(clozeMatch[1]) - 1)
                  : localIdx;
        } else if (hasReverseSibling) {
          cardOrd = c.is_reversed_sibling || Number(c.card_ord) === 1 ? 1 : 0;
        }
        while (usedOrds.has(cardOrd)) cardOrd += 1;
        usedOrds.add(cardOrd);

        const stateType =
          c.state === 'review' ? 2 : c.state === 'relearning' ? 3 : c.state === 'learning' ? 1 : 0;
        const queueVal = c.suspended ? -1 : stateType === 3 ? 1 : stateType;
        const ivl = Math.max(0, Math.round(c.interval_days || 0));
        const factor = Math.round((c.ease_factor || 2.5) * 1000);
        const fsrsData = JSON.stringify({ s: c.stability || 0, d: c.difficulty || 5 });

        let ankiDue = cardSeqIdx;
        if (stateType === 2) {
          const dueDeltaDays = c.due_ms
            ? Math.round((Number(c.due_ms) - nowMs) / 86_400_000)
            : ivl;
          ankiDue = Math.max(0, dueDeltaDays);
        } else if (stateType === 1 || stateType === 3) {
          ankiDue = c.due_ms ? Math.floor(Number(c.due_ms) / 1000) : nowSec + 600;
        }

        const flagTag = (c.tags || []).find((t) => /^flag-[1-7]$/.test(String(t)));
        const flagVal = Number(c.flag || (flagTag ? Number(flagTag.split('-')[1]) : 0)) & 7;

        db.run('INSERT INTO cards VALUES (?, ?, ?, ?, ?, -1, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?)', [
          cid,
          nid,
          cardDid,
          cardOrd,
          nowSec,
          stateType,
          queueVal,
          ankiDue,
          ivl,
          factor,
          c.reps || 0,
          c.lapses || 0,
          flagVal,
          fsrsData,
        ]);
      });
    }

    const sqliteBytes = db.export();
    const zip = new getJSZip()();
    zip.file('collection.anki2', sqliteBytes);
    zip.file('media', JSON.stringify(mediaManifest));
    for (const mf of mediaFiles) {
      zip.file(mf.key, mf.bytes);
    }
    return await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  } finally {
    db.close();
  }
}

registerOnAG({ exportDeckToApkgInBrowser });
export { exportDeckToApkgInBrowser };
