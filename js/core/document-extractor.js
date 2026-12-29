/**
 * ============================================================================
 * FAROLINGO — Extrator Local de Documentos (PDF, Word, Slides, TXT/MD)
 * Arquivo: js/core/document-extractor.js
 * ============================================================================
 *
 * Extrai o texto de apostilas, slides e resumos 100% no navegador (sem servidor
 * pago e sem enviar arquivos privados para fora):
 *   - `.docx` (Word): lê `word/document.xml` via JSZip preservando títulos e parágrafos
 *   - `.pptx` (PowerPoint/Slides): lê `ppt/slides/slide1..N.xml` separando por slide
 *   - `.pdf`: descompacta streams `FlateDecode` via `DecompressionStream` nativo e
 *             interpreta operadores de texto (`Tj`, `TJ`, UTF-16BE e escapes PDF)
 *   - `.txt` / `.md` / `.csv`: divide automaticamente por capítulos ou tópicos
 */

import { getJSZip, registerOnAG } from '../env.js';

/** Decodifica entidades XML básicas. */
function decodeXmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

/**
 * Extrai seções organizadas de um arquivo `.docx` (Word).
 */
const MAX_DOC_FILE_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_DOCX_XML_CHARS = 24 * 1024 * 1024;
const MAX_PPTX_SLIDES = 300;

export async function extractDocxSections(arrayBuffer, baseTitle = 'Documento') {
  if (arrayBuffer?.byteLength > MAX_DOC_FILE_BYTES) {
    throw new Error('O documento excede o limite máximo de 50 MB.');
  }
  const JSZip = getJSZip();
  if (!JSZip) throw new Error('Leitor ZIP indisponível.');
  const zip = await JSZip.loadAsync(arrayBuffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('Arquivo .docx inválido (word/document.xml não encontrado).');

  const xml = await docFile.async('string');
  if (xml.length > MAX_DOCX_XML_CHARS) {
    throw new Error('O texto XML interno do .docx excede o limite de segurança de 24 MB.');
  }
  const paragraphs = [...xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)];

  const sections = [];
  let current = { title: `${baseTitle} — Parte 1`, lines: [] };

  for (const pMatch of paragraphs) {
    const inner = pMatch[1];
    const isHeading = /<w:pStyle\s+w:val="(?:Heading|Ttulo|Titulo|Title)[1-3]?"/i.test(inner);
    const texts = [...inner.matchAll(/<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>/g)]
      .map((m) => decodeXmlEntities(m[1]))
      .join('');
    const line = texts.replace(/\s+/g, ' ').trim();
    if (!line) continue;

    if (isHeading && line.length <= 90) {
      if (current.lines.length > 0) sections.push(current);
      current = { title: line, lines: [] };
    } else {
      current.lines.push(line);
      if (current.lines.join('\n').length > 2800) {
        sections.push(current);
        current = { title: `${baseTitle} — Parte ${sections.length + 1}`, lines: [] };
      }
    }
  }
  if (current.lines.length > 0) sections.push(current);

  return finalizeSections(sections, baseTitle);
}

/**
 * Extrai slides organizados de uma apresentação `.pptx` (PowerPoint / Google Slides).
 */
export async function extractPptxSections(arrayBuffer, baseTitle = 'Apresentação') {
  const JSZip = getJSZip();
  if (!JSZip) throw new Error('Leitor ZIP indisponível.');
  const zip = await JSZip.loadAsync(arrayBuffer);

  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number((a.match(/slide(\d+)\.xml/i) || [])[1] || 0);
      const nb = Number((b.match(/slide(\d+)\.xml/i) || [])[1] || 0);
      return na - nb;
    });

  if (slideNames.length === 0) {
    throw new Error('Nenhum slide encontrado neste arquivo .pptx.');
  }
  const cappedSlides = slideNames.slice(0, MAX_PPTX_SLIDES);

  const rawSlides = [];
  for (let i = 0; i < cappedSlides.length; i++) {
    const xml = await zip.file(cappedSlides[i]).async('string');
    const paras = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
      .map((pm) =>
        [...pm[1].matchAll(/<a:t(?:\s+[^>]*)?>([\s\S]*?)<\/a:t>/g)]
          .map((tm) => decodeXmlEntities(tm[1]))
          .join('')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .filter(Boolean);

    if (paras.length === 0) continue;
    const heading = paras[0].length <= 85 ? paras[0] : `Slide ${i + 1}`;
    const bodyLines = paras[0].length <= 85 && paras.length > 1 ? paras.slice(1) : paras;
    rawSlides.push({
      title: heading,
      lines: bodyLines,
    });
  }

  // Agrupa slides muito curtos em blocos temáticos de até ~8 slides para não criar dezenas de micro-baralhos
  const grouped = [];
  let bucket = null;
  for (const sl of rawSlides) {
    if (!bucket || bucket.lines.length >= 14) {
      if (bucket) grouped.push(bucket);
      bucket = { title: sl.title, lines: [] };
    }
    if (sl.lines.length === 1) {
      bucket.lines.push(`${sl.title}: ${sl.lines[0]}`);
    } else {
      sl.lines.forEach((l) => {
        bucket.lines.push(l.includes(':') ? l : `${sl.title} — ${l}`);
      });
    }
  }
  if (bucket && bucket.lines.length > 0) grouped.push(bucket);

  return finalizeSections(grouped, baseTitle);
}

/**
 * Descompacta um buffer zlib/deflate no navegador ou Node.
 */
async function inflatePdfStream(bytes) {
  if (typeof DecompressionStream !== 'undefined') {
    for (const fmt of ['deflate', 'deflate-raw']) {
      try {
        const ds = new DecompressionStream(fmt);
        const writer = ds.writable.getWriter();
        writer.write(bytes);
        writer.close();
        const out = await new Response(ds.readable).arrayBuffer();
        return new Uint8Array(out);
      } catch {
        // Tenta o próximo formato
      }
    }
  }
  return null;
}

function decodePdfLiteralString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += ' ';
    else if (/[0-7]/.test(next)) {
      let oct = next;
      if (/[0-7]/.test(raw[i + 1] || '')) oct += raw[++i];
      if (/[0-7]/.test(raw[i + 1] || '')) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function decodePdfHexString(hex) {
  const clean = hex.replace(/\s+/g, '');
  if (/^feff/i.test(clean)) {
    let out = '';
    for (let i = 4; i + 3 < clean.length; i += 4) {
      out += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16));
    }
    return out;
  }
  let out = '';
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const code = parseInt(clean.slice(i, i + 2), 16);
    if (code >= 32 || code === 10 || code === 9) out += String.fromCharCode(code);
  }
  return out;
}

function extractTextFromPdfContentStream(contentStr) {
  const lines = [];
  const btBlocks = [...contentStr.matchAll(/BT\b([\s\S]*?)\bET/g)];
  const targets = btBlocks.length > 0 ? btBlocks.map((m) => m[1]) : [contentStr];

  for (const block of targets) {
    let currentLine = '';
    const tokenRegex =
      /\(((?:\\.|[^\\()])*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj|\[([\s\S]*?)\]\s*TJ|\b(T\*|Td|TD)\b/g;
    let m;
    while ((m = tokenRegex.exec(block)) !== null) {
      if (m[1] !== undefined) {
        currentLine += decodePdfLiteralString(m[1]);
      } else if (m[2] !== undefined) {
        currentLine += decodePdfHexString(m[2]);
      } else if (m[3] !== undefined) {
        const arr = m[3];
        for (const sub of arr.matchAll(/\(((?:\\.|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/g)) {
          if (sub[1] !== undefined) currentLine += decodePdfLiteralString(sub[1]);
          else if (sub[2] !== undefined) currentLine += decodePdfHexString(sub[2]);
          else if (sub[3] !== undefined && Number(sub[3]) < -180) currentLine += ' ';
        }
      } else if (m[4]) {
        if (currentLine.trim()) {
          lines.push(currentLine.replace(/\s+/g, ' ').trim());
          currentLine = '';
        }
      }
    }
    if (currentLine.trim()) {
      lines.push(currentLine.replace(/\s+/g, ' ').trim());
    }
  }
  return lines;
}

let localPdfJsPromise = null;

async function ensureLocalPdfJsEngine() {
  if (typeof window === 'undefined') return null;
  if (window.pdfjsLib) return window.pdfjsLib;
  if (typeof document === 'undefined' || typeof HTMLScriptElement === 'undefined') return null;
  if (localPdfJsPromise) return localPdfJsPromise;

  const loadScript = (src) =>
    new Promise((resolve, reject) => {
      const s = document.createElement('script');
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Timeout ao carregar ${src}`));
        }
      }, 5000);
      if (typeof timer?.unref === 'function') timer.unref();
      s.src = src;
      s.async = true;
      s.onload = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };
      s.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Falha ao carregar ${src}`));
        }
      };
      document.head.appendChild(s);
    });

  localPdfJsPromise = (async () => {
    await loadScript('js/vendor/pdfjs/pdf.worker.min.js');
    await loadScript('js/vendor/pdfjs/pdf.min.js');
    return window.pdfjsLib || null;
  })().catch(() => {
    localPdfJsPromise = null;
    return null;
  });

  return localPdfJsPromise;
}

async function extractPdfTextPagesViaPdfJs(arrayBuffer) {
  const pdfjsLib = await ensureLocalPdfJsEngine();
  if (!pdfjsLib || typeof pdfjsLib.getDocument !== 'function') return null;

  const loadingTask = pdfjsLib.getDocument({
    data: arrayBuffer.slice(0),
    disableWorker: true,
  });
  const pdf = await loadingTask.promise;
  try {
    const pageBlocks = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const items = Array.isArray(tc?.items) ? tc.items : [];
      let lines = [];
      let currentLine = '';
      let prevY = null;

      for (const it of items) {
        const str = String(it?.str ?? '');
        const y = Array.isArray(it?.transform) ? Number(it.transform[5] || 0) : null;
        if (prevY !== null && y !== null && Math.abs(y - prevY) > 4.5) {
          if (currentLine.trim()) lines.push(currentLine.replace(/\s+/g, ' ').trim());
          currentLine = str;
        } else {
          currentLine += (currentLine && str && !/\s$/.test(currentLine) && !/^\s/.test(str) ? ' ' : '') + str;
        }
        if (it?.hasEOL) {
          if (currentLine.trim()) lines.push(currentLine.replace(/\s+/g, ' ').trim());
          currentLine = '';
          prevY = null;
        } else if (y !== null) {
          prevY = y;
        }
      }
      if (currentLine.trim()) {
        lines.push(currentLine.replace(/\s+/g, ' ').trim());
      }
      if (lines.length > 0) {
        pageBlocks.push(lines.join('\n'));
      }
      if (typeof page.cleanup === 'function') page.cleanup();
    }
    return pageBlocks;
  } finally {
    if (typeof pdf.destroy === 'function') {
      await pdf.destroy().catch(() => {});
    }
  }
}

/**
 * Extrai texto de um PDF 100% localmente no navegador (usando o motor PDF.js local com suporte
 * completo a ToUnicode/CID e fallback direto para streams FlateDecode em ambiente headless).
 */
export async function extractPdfSections(arrayBuffer, baseTitle = 'Apostila PDF') {
  try {
    const pdfJsPages = await extractPdfTextPagesViaPdfJs(arrayBuffer);
    if (Array.isArray(pdfJsPages) && pdfJsPages.length > 0) {
      return splitPlainTextIntoSections(pdfJsPages.join('\n\n'), baseTitle);
    }
  } catch {
    // Continua para o parser leve de fluxos PDF caso esteja em ambiente Node sem DOM
  }

  const bytes = new Uint8Array(arrayBuffer);
  const latin1 = new TextDecoder('latin1').decode(bytes);

  const collectedLines = [];
  const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n/g;
  let match;

  while ((match = streamRegex.exec(latin1)) !== null) {
    const dict = match[1];
    if (/\/Subtype\s*\/Image|\/FontFile/i.test(dict)) continue;

    const dataStart = match.index + match[0].length;
    const endIdx = latin1.indexOf('endstream', dataStart);
    if (endIdx === -1) continue;

    let sliceEnd = endIdx;
    if (latin1[sliceEnd - 1] === '\n') sliceEnd -= 1;
    if (latin1[sliceEnd - 1] === '\r') sliceEnd -= 1;

    const rawSlice = bytes.subarray(dataStart, sliceEnd);
    let decodedText = '';

    if (/\/FlateDecode\b/.test(dict)) {
      const inflated = await inflatePdfStream(rawSlice);
      if (inflated) decodedText = new TextDecoder('latin1').decode(inflated);
    } else if (!/\/Filter\b/.test(dict)) {
      decodedText = new TextDecoder('latin1').decode(rawSlice);
    }

    if (decodedText && /\b(?:Tj|TJ)\b/.test(decodedText)) {
      const lines = extractTextFromPdfContentStream(decodedText);
      if (lines.length > 0) collectedLines.push(...lines);
    }
  }

  if (collectedLines.length === 0) {
    throw new Error(
      'Este PDF parece ser composto apenas por imagens escaneadas (sem texto selecionável). Use o recurso de colar imagem ou foto no Estúdio Visual.',
    );
  }

  return splitPlainTextIntoSections(collectedLines.join('\n'), baseTitle);
}

/**
 * Divide texto puro / Markdown em capítulos ou tópicos limpos.
 */
export function splitPlainTextIntoSections(rawText = '', baseTitle = 'Resumo') {
  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const sections = [];
  let current = { title: `${baseTitle} — Tópico 1`, lines: [] };

  for (const line of lines) {
    const mdHeading = /^#{1,3}\s+(.+)$/.exec(line);
    const chapterHeading = /^(?:cap[ií]tulo|aula|m[óo]dulo|unidade|parte|tema)\s+\d+[:\s-]*(.*)$/i.exec(line);

    if (mdHeading) {
      if (current.lines.length > 0) sections.push(current);
      current = { title: mdHeading[1].trim(), lines: [] };
      continue;
    }
    if (chapterHeading && line.length <= 85) {
      if (current.lines.length > 0) sections.push(current);
      current = { title: line, lines: [] };
      continue;
    }

    current.lines.push(line);
    if (current.lines.join('\n').length > 2600) {
      sections.push(current);
      current = { title: `${baseTitle} — Tópico ${sections.length + 1}`, lines: [] };
    }
  }

  if (current.lines.length > 0) sections.push(current);
  return finalizeSections(sections, baseTitle);
}

function finalizeSections(sections, baseTitle) {
  return sections
    .map((sec, idx) => {
      const text = sec.lines.join('\n').trim();
      const suggestedPairs = buildQuickPairsFromSection(sec.title, sec.lines);
      return {
        id: `sec-${idx + 1}`,
        title: sec.title || `${baseTitle} — Parte ${idx + 1}`,
        text,
        charCount: text.length,
        suggestedPairsCount: suggestedPairs.length,
        suggestedPairsText: suggestedPairs.map((p) => `${p.front}: ${p.back}`).join('\n'),
      };
    })
    .filter((s) => s.text.length > 0);
}

/**
 * Converte linhas de um capítulo/slide em pares `Pergunta: Resposta` diretos
 * para quem quiser criar os cartões na hora, sem depender de IA externa!
 */
export function buildQuickPairsFromSection(sectionTitle, lines = []) {
  const pairs = [];
  for (const raw of lines) {
    const clean = raw.replace(/^[-*•]\s*/, '').trim();
    if (clean.length < 8) continue;

    // 1) Já está no formato Conceito: Definição ou Conceito — Definição
    const sepMatch = /^([^:–—-]{3,80})\s*(?::|—|–|\s-\s)\s*(.{5,400})$/.exec(clean);
    if (sepMatch) {
      pairs.push({
        front: sepMatch[1].trim(),
        back: sepMatch[2].trim(),
      });
      continue;
    }

    // 2) Frase afirmativa com verbo "é / são / significa / consiste em"
    const verbMatch = /^(.{4,75}?)\s+(?:é|são|significa|consiste em|corresponde a|define-se como)\s+(.{8,350})$/i.exec(
      clean,
    );
    if (verbMatch) {
      pairs.push({
        front: `O que é ${verbMatch[1].trim()}?`,
        back: verbMatch[2].trim(),
      });
      continue;
    }
  }

  // Se o texto for corrido sem marcadores explícitos, cria cartões-resumo por parágrafo chave
  if (pairs.length === 0) {
    const meaningful = lines.filter((l) => l.length >= 25).slice(0, 10);
    meaningful.forEach((sentence, idx) => {
      pairs.push({
        front: `${sectionTitle} — Ideia-chave ${idx + 1}`,
        back: sentence,
      });
    });
  }

  return pairs.slice(0, 40);
}

/**
 * Ponto único de entrada: recebe um `File` do navegador e devolve os capítulos/tópicos extraídos.
 */
export async function extractSectionsFromFile(file) {
  if (!file) throw new Error('Nenhum arquivo selecionado.');
  if (Number(file.size || 0) > MAX_DOC_FILE_BYTES) {
    throw new Error('Arquivo muito grande (máximo suportado: 50 MB). Divida o documento em partes menores.');
  }
  const name = String(file.name || 'Documento');
  const lower = name.toLowerCase();
  const baseTitle = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Material';

  if (lower.endsWith('.docx')) {
    return {
      baseTitle,
      fileType: 'docx',
      sections: await extractDocxSections(await file.arrayBuffer(), baseTitle),
    };
  }
  if (lower.endsWith('.pptx')) {
    return {
      baseTitle,
      fileType: 'pptx',
      sections: await extractPptxSections(await file.arrayBuffer(), baseTitle),
    };
  }
  if (lower.endsWith('.pdf')) {
    return {
      baseTitle,
      fileType: 'pdf',
      sections: await extractPdfSections(await file.arrayBuffer(), baseTitle),
    };
  }
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.csv')) {
    return {
      baseTitle,
      fileType: 'text',
      sections: splitPlainTextIntoSections(await file.text(), baseTitle),
    };
  }

  throw new Error('Formato não suportado. Escolha um arquivo .pdf, .docx, .pptx, .txt ou .md.');
}

registerOnAG({
  buildQuickPairsFromSection,
  extractDocxSections,
  extractPdfSections,
  extractPptxSections,
  extractSectionsFromFile,
  splitPlainTextIntoSections,
});
