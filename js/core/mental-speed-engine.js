/**
 * ============================================================================
 * FAROLINGO — Motor Universal "Speed Mental" (Inspirado em MatSpeed & Zetamac)
 * Arquivo: js/core/mental-speed-engine.js
 * ============================================================================
 *
 * Permite treinar infinitamente (ou na quantidade exata escolhida) questões
 * rápidas passíveis de fazer de cabeça sobre QUALQUER conteúdo da coleção:
 *   1) Usa prioritariamente cartões `is_mental_speed`, `mental_answer`,
 *      `variants` e `mental_steps` gerados pelo Master Prompt.
 *   2) Adapta automaticamente qualquer baralho já existente (Exatas, Química,
 *      Biologia, Humanas, Linguagens, etc.) em desafios curtos de cabeça.
 *   3) Divide conteúdos complexos / resoluções longas em etapas curtas
 *      encadeadas (`mental_steps`, `---passo---`, `{{c1}}..{{c2}}` ou passos
 *      numerados `1) ... 2) ... 3) ...`).
 *   4) Gera variações infinitas seguras (mutações numéricas redondas verificadas
 *      algebricamente + rotação de ângulo cognitivo direto/lacuna/reverso).
 *   5) Suporta auto-avanço instantâneo ao digitar (estilo Zetamac) + validação
 *      semântica/algébrica completa no Enter + modo de toque rápido (1–4).
 */

import { registerOnAG } from '../env.js';
import { extractCoreAnswerOnly, extractQuizThesisLine } from './card-fields.js';
import {
  maskClozeAsBlank,
  parseClozeSegments,
  stripHtmlKeepMath,
  stripLatexToPlainMath,
  unwrapAllClozeText,
} from './math-text.js';
import {
  buildBalancedQuizSet,
  evaluateSmartTypingRecall,
  tryEvalSafeArithmetic,
} from './smart-hints.js';

function cleanPlainAnswer(raw = '') {
  const unwrapped = unwrapAllClozeText(String(raw || ''));
  const plain = stripLatexToPlainMath(stripHtmlKeepMath(unwrapped))
    .replace(/^[•▪▸‣·\-*]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain;
}

function normalizeForExactCompare(raw = '') {
  let s = cleanPlainAnswer(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  // Converte R$ 1.200,00 -> 1200 e 2,5 -> 2.5
  s = s.replace(/^(?:r\$|us\$|\$)\s*/i, '');
  s = s.replace(/(\d)\.(\d{3})(?!\d)/g, '$1$2');
  s = s.replace(/(\d),(\d+)/g, '$1.$2');
  s = s.replace(/\.00\b/g, '');
  s = s.replace(/[.;:!?"'()[\]{}]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function extractLeadingNumericCore(normStr = '') {
  // Ex.: "45 m/s" -> "45", "121/90" -> "121/90", "25%" -> "25", "-12" -> "-12"
  const m = String(normStr || '').match(
    /^([+-]?\d+(?:\.\d+)?(?:\s*\/\s*[+-]?\d+(?:\.\d+)?)?)\s*(?:%|m\/s|km\/h|m\/s2|s|min|h|g|kg|mol|mols|l|ml|j|kj|w|v|a|n|pa|hz|°c|k|cm|mm|m|km|un|unidades|dias|anos|meses|reais)?$/i,
  );
  if (!m) return '';
  return m[1].replace(/\s+/g, '');
}

/**
 * Extrai a resposta enxuta ideal para resolver e responder de cabeça.
 */
export function extractShortMentalAnswer(card = {}) {
  if (!card || typeof card !== 'object') return '';
  if (card.mental_answer && String(card.mental_answer).trim()) {
    return stripHtmlKeepMath(unwrapAllClozeText(String(card.mental_answer))).trim();
  }

  const quizAns = stripHtmlKeepMath(unwrapAllClozeText(String(card.quiz_answer || ''))).trim();
  const firstBackLine = stripHtmlKeepMath(
    unwrapAllClozeText(
      String(card.back || '')
        .split(/---\s*passo\s*---|<br\s*\/?>|\n/i)[0] || '',
    ),
  )
    .replace(/^[•▪▸‣·\-*]+\s*/, '')
    .trim();

  // Se a 1ª linha do back é bem curta (ex.: "Café.", "121/90", "R$ 1.200,00", "Mitocôndria"), prefere ela!
  if (firstBackLine && firstBackLine.length <= 36) {
    return firstBackLine.replace(/\.$/, '').trim();
  }

  if (quizAns && quizAns.length <= 48) {
    return quizAns.replace(/\.$/, '').trim();
  }

  // Se `quizAns` começa com o núcleo antes de vírgula explicativa (", cujas...", ", pois...", " — ")
  if (quizAns) {
    const shortClause = quizAns.split(/\s*(?:,|—|–|;\s|pois\b|porque\b|cuj[ao]s?\b|que\s)/i)[0]?.trim();
    if (shortClause && shortClause.length >= 2 && shortClause.length <= 34) {
      return shortClause;
    }
  }

  const thesis = stripHtmlKeepMath(
    unwrapAllClozeText(extractQuizThesisLine(card.back || '', card.quiz_answer || '')),
  ).trim();
  const core = stripHtmlKeepMath(unwrapAllClozeText(extractCoreAnswerOnly(card.back || ''))).trim();
  return (core && core.length <= 48 ? core : thesis) || firstBackLine || 'Confirmar';
}

/**
 * Gera 3 distratores numéricos redondos e plausíveis de cabeça em torno de um valor alvo.
 */
export function buildNumericMentalDistractors(answerStr = '', seed = 1) {
  const clean = cleanPlainAnswer(answerStr);
  const fracMatch = clean.match(/^([+-]?\d+)\s*\/\s*(\d+)$/);
  if (fracMatch) {
    const num = Number(fracMatch[1]);
    const den = Number(fracMatch[2]);
    const candidates = [
      `${num + 1}/${den}`,
      `${Math.max(1, num - 1)}/${den}`,
      `${num}/${den + (den >= 9 ? 9 : 1)}`,
      `${num + den}/${den}`,
    ].filter((x) => x !== `${num}/${den}`);
    return Array.from(new Set(candidates)).slice(0, 3);
  }

  const numUnitMatch = clean.match(/^(R\$\s*|US\$\s*)?([+-]?\d+(?:[.,]\d+)?)(\s*%|\s*[a-zA-Z°/²³]+)?$/);
  if (numUnitMatch) {
    const prefix = numUnitMatch[1] || '';
    const rawVal = Number(numUnitMatch[2].replace(',', '.'));
    const suffix = numUnitMatch[3] || '';
    if (Number.isFinite(rawVal)) {
      const isInt = Number.isInteger(rawVal);
      const abs = Math.abs(rawVal);
      const step =
        abs >= 500
          ? 50
          : abs >= 100
            ? 10
            : abs >= 20
              ? 5
              : abs >= 5
                ? 2
                : isInt
                  ? 1
                  : 0.5;
      const deltas = seed % 2 === 0 ? [step, -step, step * 2] : [-step, step * 2, step * 3];
      const out = [];
      for (const d of deltas) {
        let cand = rawVal + d;
        if (rawVal > 0 && cand <= 0) cand = rawVal + Math.abs(d) + step;
        const formatted = isInt
          ? String(Math.round(cand))
          : String(Math.round(cand * 100) / 100).replace('.', ',');
        const full = `${prefix}${formatted}${suffix}`.trim();
        if (full !== clean && !out.includes(full)) out.push(full);
      }
      while (out.length < 3) {
        const extra = `${prefix}${Math.round(rawVal + (out.length + 2) * step)}${suffix}`.trim();
        if (extra !== clean && !out.includes(extra)) out.push(extra);
        else break;
      }
      return out.slice(0, 3);
    }
  }
  return [];
}

function normalizeStringList(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {}
    }
    return trimmed
      .split(/\n|\|/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function buildAlgebraicOrSymbolicDistractors(cleanCorrect = '') {
  const out = [];
  if (!cleanCorrect || !/\$|[+\-*/^=]/.test(cleanCorrect)) return out;
  const swapPlusMinus = cleanCorrect.includes('+')
    ? cleanCorrect.replace('+', '-')
    : cleanCorrect.includes('-')
      ? cleanCorrect.replace('-', '+')
      : '';
  if (swapPlusMinus && swapPlusMinus !== cleanCorrect) out.push(swapPlusMinus);

  if (/\([a-zA-Z0-9\s-]+\)\s*\([a-zA-Z0-9\s+]+\)/.test(cleanCorrect)) {
    const m = cleanCorrect.match(/\(\s*([a-zA-Z0-9]+)\s*[-+]\s*([a-zA-Z0-9]+)\s*\)/);
    if (m) {
      const wrapped = cleanCorrect.startsWith('$') && cleanCorrect.endsWith('$');
      const wrap = (s) => (wrapped ? `$${s}$` : s);
      out.push(wrap(`(${m[1]} - ${m[2]})^2`));
      out.push(wrap(`(${m[1]} + ${m[2]})^2`));
      out.push(wrap(`${m[1]}^2 + ${m[2]}^2`));
    }
  }
  if (/^[+-]?\$?[a-zA-Z0-9\\^{}()\s+\-*/=]+$/.test(cleanCorrect)) {
    const wrapped = cleanCorrect.startsWith('$') && cleanCorrect.endsWith('$');
    const inner = wrapped ? cleanCorrect.slice(1, -1).trim() : cleanCorrect.trim();
    const wrap = (s) => (wrapped ? `$${s}$` : s);
    if (inner) {
      out.push(wrap(`2(${inner})`));
      out.push(wrap(`-${inner}`));
      out.push(wrap(`${inner} + 1`));
    }
  }
  return out;
}

function buildOptionsArray(correctAnswer, rawDistractors = [], siblingPool = [], seed = 0) {
  const cleanCorrect =
    stripHtmlKeepMath(unwrapAllClozeText(String(correctAnswer || ''))).trim() || 'Resposta correta';
  const normCorrect = normalizeForExactCompare(cleanCorrect);

  const validDists = [];
  const pushDist = (d) => {
    if (d == null) return;
    const rawStr =
      typeof d === 'object' ? extractShortMentalAnswer(d) : String(d || '');
    const txt = stripHtmlKeepMath(unwrapAllClozeText(rawStr))
      .replace(/^[•▪▸‣·\-*]+\s*/, '')
      .trim();
    if (!txt) return;
    const n = normalizeForExactCompare(txt);
    if (!n || n === normCorrect) return;
    if (validDists.some((x) => normalizeForExactCompare(x) === n)) return;
    validDists.push(txt);
  };

  for (const d of normalizeStringList(rawDistractors)) pushDist(d);
  if (validDists.length < 3) {
    for (const nd of buildNumericMentalDistractors(cleanCorrect, seed)) pushDist(nd);
  }
  if (validDists.length < 3) {
    for (const ad of buildAlgebraicOrSymbolicDistractors(cleanCorrect)) pushDist(ad);
  }
  if (validDists.length < 3) {
    for (const sib of siblingPool || []) {
      const sibStr =
        typeof sib === 'object' && sib !== null
          ? extractShortMentalAnswer(sib)
          : String(sib || '');
      const shortSib =
        cleanCorrect.length <= 36 && sibStr.length > 52
          ? sibStr.split(/[.,;—]/)[0]
          : sibStr;
      pushDist(shortSib);
      if (validDists.length >= 3) break;
    }
  }
  if (validDists.length < 3) {
    const genericFallbacks =
      cleanCorrect.length <= 28
        ? ['Nenhuma das anteriores', 'Valor indeterminado', 'Depende da ordem dos termos']
        : [
            'Afirmação oposta ao conceito apresentado no enunciado.',
            'Vale apenas em casos particulares, sem regra geral.',
            'Depende exclusivamente da ordem arbitrária escolhida.',
          ];
    for (const gf of genericFallbacks) {
      pushDist(gf);
      if (validDists.length >= 3) break;
    }
  }

  const finalDists = validDists.slice(0, 3);
  const all = [
    { text: cleanCorrect, isCorrect: true },
    ...finalDists.map((d) => ({ text: d, isCorrect: false })),
  ];

  // Embaralhamento determinístico mas variado por seed
  const rotated = [...all];
  for (let i = rotated.length - 1; i > 0; i--) {
    const j = Math.abs((seed * 31 + i * 17) % (i + 1));
    [rotated[i], rotated[j]] = [rotated[j], rotated[i]];
  }
  return rotated;
}

/**
 * Divide automaticamente questões complexas / resoluções longas em etapas curtas de cabeça.
 * Retorna `[]` quando a questão já pode ser resolvida em um único salto direto de cabeça.
 */
export function buildMentalStepsForCard(card = {}, seed = 0) {
  if (!card || typeof card !== 'object') return [];
  const siblingPool = Array.isArray(card._siblingQuizPool) ? card._siblingQuizPool : [];

  // 1) Etapas explícitas (`mental_steps`) vindas do Master Prompt
  if (Array.isArray(card.mental_steps) && card.mental_steps.length >= 2) {
    const total = card.mental_steps.length;
    return card.mental_steps.map((st, idx) => {
      const ans = stripHtmlKeepMath(unwrapAllClozeText(String(st.answer || ''))).trim();
      return {
        stepIndex: idx,
        totalSteps: total,
        prompt: unwrapAllClozeText(String(st.prompt || `Etapa ${idx + 1}`)).trim(),
        answer: ans,
        hint: unwrapAllClozeText(String(st.hint || '')).trim(),
        options: buildOptionsArray(ans, st.distractors || [], siblingPool, seed + idx + 1),
      };
    });
  }

  const rawBack = String(card.back || '');

  // 2) Sintaxe Multi-Cloze no `back` (`{{c1::...}}` -> `{{c2::...}}`)
  if (/\{\{c\d+::/i.test(rawBack)) {
    const segs = parseClozeSegments(rawBack);
    const nums = Array.from(
      new Set(segs.filter((s) => s.type === 'cloze').map((s) => Number(s.clozeNum || 1))),
    ).sort((a, b) => a - b);
    if (nums.length >= 2) {
      return nums.map((cNum, idx) => {
        const targetSeg = segs.find((s) => s.type === 'cloze' && Number(s.clozeNum || 1) === cNum);
        const ans = stripHtmlKeepMath(String(targetSeg?.answer || '')).trim();
        const promptParts = segs
          .map((s) => {
            if (s.type !== 'cloze') return stripHtmlKeepMath(s.value);
            const sNum = Number(s.clozeNum || 1);
            if (sNum < cNum) return s.answer;
            if (sNum === cNum) return '______';
            return '...';
          })
          .join('');
        return {
          stepIndex: idx,
          totalSteps: nums.length,
          prompt: promptParts.trim() || `Etapa ${idx + 1}`,
          answer: ans,
          hint: String(targetSeg?.hint || ''),
          options: buildOptionsArray(ans, [], siblingPool, seed + idx + 3),
        };
      });
    }
  }

  // 3) Blocos explícitos separados por `---passo---`
  if (/---\s*passo\s*---/i.test(rawBack)) {
    const blocks = rawBack
      .split(/---\s*passo\s*---/i)
      .map((b) => stripHtmlKeepMath(unwrapAllClozeText(b)).trim())
      .filter(Boolean);
    if (blocks.length >= 2) {
      return blocks.map((blk, idx) => {
        const isLast = idx === blocks.length - 1;
        const arrowSplit = blk.split(/\s*(?:→|=>|⟹)\s*/);
        const eqMatches = [...blk.matchAll(/=\s*([+-]?\d+(?:[.,/]\d+)?(?:\s*%|\s*[a-zA-Z°/]+)?)/g)];
        let stepPrompt = `Etapa ${idx + 1} de ${blocks.length}`;
        let stepAns = '';

        if (arrowSplit.length >= 2) {
          stepPrompt = arrowSplit.slice(0, -1).join(' → ').trim();
          stepAns = arrowSplit[arrowSplit.length - 1].trim();
        } else if (eqMatches.length > 0) {
          const lastEq = eqMatches[eqMatches.length - 1];
          stepAns = lastEq[1].trim();
          stepPrompt = blk.slice(0, lastEq.index).replace(/[:=]\s*$/, '').trim() || stepPrompt;
        } else if (isLast) {
          stepPrompt = 'Conclusão final: qual é o resultado?';
          stepAns = extractShortMentalAnswer(card);
        } else {
          const colonIdx = blk.indexOf(':');
          if (colonIdx > 2 && colonIdx < 60) {
            stepPrompt = blk.slice(0, colonIdx).trim();
            stepAns = blk.slice(colonIdx + 1).trim();
          } else {
            stepPrompt = `Complete a etapa ${idx + 1}:`;
            stepAns = blk;
          }
        }

        return {
          stepIndex: idx,
          totalSteps: blocks.length,
          prompt: stepPrompt,
          answer: stepAns,
          hint: '',
          options: buildOptionsArray(
            stepAns,
            isLast ? card.distractors || [] : [],
            siblingPool,
            seed + idx + 5,
          ),
        };
      });
    }
  }

  // 4) Resolução longa existente com 3+ etapas numeradas (`1) ... = X`, `2) ... = Y`, `3) ... = Z`)
  const lines = rawBack
    .split(/<br\s*\/?>|\n/gi)
    .map((l) => stripHtmlKeepMath(unwrapAllClozeText(l)).trim())
    .filter(Boolean);
  const numberedLines = lines.filter((l) => /^(?:passo\s*)?\d+\s*[).:-]/i.test(l));
  if (numberedLines.length >= 3) {
    const parsedAuto = numberedLines
      .map((line, idx) => {
        const cleanBody = line.replace(/^(?:passo\s*)?\d+\s*[).:-]\s*/i, '').trim();
        const eqMatches = [
          ...cleanBody.matchAll(/=\s*([+-]?\d+(?:[.,/]\d+)?(?:\s*%|\s*[a-zA-Z°/]+)?)/g),
        ];
        if (eqMatches.length > 0) {
          const lastEq = eqMatches[eqMatches.length - 1];
          const ans = lastEq[1].trim();
          const labelPart =
            cleanBody
              .slice(0, lastEq.index)
              .replace(/[:=]\s*$/, '')
              .trim() || `Cálculo da etapa ${idx + 1}`;
          return {
            prompt: `Etapa ${idx + 1}: ${labelPart} = ?`,
            answer: ans,
          };
        }
        return null;
      })
      .filter(Boolean);

    if (parsedAuto.length >= 2) {
      return parsedAuto.map((st, idx) => ({
        stepIndex: idx,
        totalSteps: parsedAuto.length,
        prompt: st.prompt,
        answer: st.answer,
        hint: '',
        options: buildOptionsArray(
          st.answer,
          idx === parsedAuto.length - 1 ? card.distractors || [] : [],
          siblingPool,
          seed + idx + 9,
        ),
      }));
    }
  }

  return [];
}

/**
 * Tenta gerar uma mutação numérica redonda 100% verificada algebricamente
 * para treino infinito estilo MatSpeed / Zetamac em questões de cálculo direto.
 */
function trySynthesizeVerifiedMathMutation(card, mutationRound = 1) {
  const frontPlain = stripHtmlKeepMath(unwrapAllClozeText(String(card.front || ''))).trim();
  const shortAns = extractShortMentalAnswer(card);
  const normAns = normalizeForExactCompare(shortAns);
  const ansCore = extractLeadingNumericCore(normAns);
  if (!ansCore || ansCore.includes('/')) return null;
  const ansVal = Number(ansCore);
  if (!Number.isFinite(ansVal)) return null;

  // Caso A: Porcentagem explícita no enunciado ("Quanto é 15% de 80?", "desconto de 20% em R$ 150", etc.)
  const pctMatch = frontPlain.match(/(\d+(?:[.,]\d+)?)\s*%[^\d]+(?:r\$\s*)?(\d+(?:[.,]\d+)?)/i);
  if (pctMatch) {
    const pOrig = Number(pctMatch[1].replace(',', '.'));
    const vOrig = Number(pctMatch[2].replace(/\./g, '').replace(',', '.'));
    if (pOrig > 0 && vOrig > 0) {
      const direct = (pOrig / 100) * vOrig;
      const discount = (1 - pOrig / 100) * vOrig;
      const increase = (1 + pOrig / 100) * vOrig;
      const mode =
        Math.abs(ansVal - direct) < 1e-6
          ? 'direct'
          : Math.abs(ansVal - discount) < 1e-6
            ? 'discount'
            : Math.abs(ansVal - increase) < 1e-6
              ? 'increase'
              : null;

      if (mode) {
        const mentalPairs = [
          [10, 140],
          [20, 150],
          [25, 160],
          [15, 80],
          [30, 120],
          [5, 240],
          [25, 280],
          [20, 350],
          [15, 200],
          [40, 150],
          [12, 50],
          [50, 180],
        ];
        const [newP, newV] = mentalPairs[(mutationRound - 1) % mentalPairs.length];
        const newAns =
          mode === 'direct'
            ? (newP / 100) * newV
            : mode === 'discount'
              ? (1 - newP / 100) * newV
              : (1 + newP / 100) * newV;

        const hasCurrency = /R\$/i.test(shortAns);
        const formattedAns = hasCurrency ? `R$ ${newAns}` : String(newAns);
        let mutatedFront = frontPlain.replace(pctMatch[1] + '%', `${newP}%`).replace(pctMatch[1] + ' %', `${newP}%`);
        mutatedFront = mutatedFront.replace(pctMatch[2], String(newV));

        const stepExplain =
          mode === 'direct'
            ? `${formattedAns}<br>• De cabeça: ${newP}% de ${newV} = (${newP} × ${newV}) ÷ 100 = ${newAns}.`
            : mode === 'discount'
              ? `${formattedAns}<br>• Desconto de ${newP}% sobre ${newV} = ${newV} - ${(newP / 100) * newV} = ${newAns}.`
              : `${formattedAns}<br>• Acréscimo de ${newP}% sobre ${newV} = ${newV} + ${(newP / 100) * newV} = ${newAns}.`;

        return {
          front: mutatedFront,
          mental_answer: formattedAns,
          quiz_answer: formattedAns,
          back: stepExplain,
          distractors: buildNumericMentalDistractors(formattedAns, mutationRound + 7),
          isDynamicMutation: true,
        };
      }
    }
  }

  // Caso B: Exatamente 2 números no enunciado operando por multiplicação ou divisão exata
  const numTokens = [...frontPlain.matchAll(/(?<![a-zA-Z_^])(\d+(?:[.,]\d+)?)(?![a-zA-Z0-9])/g)];
  if (numTokens.length === 2) {
    const a = Number(numTokens[0][1].replace(',', '.'));
    const b = Number(numTokens[1][1].replace(',', '.'));
    // Ignora anos históricos (1500..2100) ou números triviais 0/1
    const looksLikeYear = (n) => Number.isInteger(n) && n >= 1450 && n <= 2100;
    if (a > 1 && b > 1 && !looksLikeYear(a) && !looksLikeYear(b) && Number.isInteger(a) && Number.isInteger(b)) {
      const unitSuffixMatch = shortAns.match(/^\s*[+-]?\d+(?:[.,]\d+)?(\s*[a-zA-Z°/²³%]+)\s*$/);
      const unitSuffix = unitSuffixMatch ? unitSuffixMatch[1] : '';

      if (Math.abs(a * b - ansVal) < 1e-6) {
        const factors = [
          [2, 1],
          [1, 2],
          [3, 1],
          [2, 2],
          [1, 3],
          [4, 1],
          [5, 1],
          [3, 2],
        ];
        const [fa, fb] = factors[(mutationRound - 1) % factors.length];
        const na = a * fa;
        const nb = b * fb;
        const nAns = na * nb;
        const fAns = `${nAns}${unitSuffix}`;
        const fFront =
          frontPlain.slice(0, numTokens[0].index) +
          String(na) +
          frontPlain.slice(numTokens[0].index + numTokens[0][0].length, numTokens[1].index) +
          String(nb) +
          frontPlain.slice(numTokens[1].index + numTokens[1][0].length);
        return {
          front: fFront,
          mental_answer: fAns,
          quiz_answer: fAns,
          back: `${fAns}<br>• Cálculo mental: $${na} \\times ${nb} = ${nAns}$${unitSuffix}.`,
          distractors: buildNumericMentalDistractors(fAns, mutationRound + 11),
          isDynamicMutation: true,
        };
      }

      if (b !== 0 && Number.isInteger(a / b) && Math.abs(a / b - ansVal) < 1e-6) {
        const pairs = [
          [2, 1],
          [3, 1],
          [4, 2],
          [6, 2],
          [5, 1],
          [6, 3],
          [8, 2],
          [9, 3],
        ];
        const [kQ, kB] = pairs[(mutationRound - 1) % pairs.length];
        const nb = b * kB;
        const nAns = (a / b) * kQ;
        const na = nb * nAns;
        const fAns = `${nAns}${unitSuffix}`;
        const fFront =
          frontPlain.slice(0, numTokens[0].index) +
          String(na) +
          frontPlain.slice(numTokens[0].index + numTokens[0][0].length, numTokens[1].index) +
          String(nb) +
          frontPlain.slice(numTokens[1].index + numTokens[1][0].length);
        return {
          front: fFront,
          mental_answer: fAns,
          quiz_answer: fAns,
          back: `${fAns}<br>• Cálculo mental: $\\frac{${na}}{${nb}} = ${nAns}$${unitSuffix}.`,
          distractors: buildNumericMentalDistractors(fAns, mutationRound + 13),
          isDynamicMutation: true,
        };
      }
    }
  }

  return null;
}

/**
 * Materializa uma questão pronta para o player Speed Mental a partir de um cartão e
 * do índice de repetição (`occurrenceIdx = 0, 1, 2...`), garantindo variedade infinita.
 */
export function materializeMentalQuestion(
  card = {},
  occurrenceIdx = 0,
  sequenceNumber = 1,
  extraSiblings = [],
) {
  let variants = [];
  if (Array.isArray(card.variants)) {
    variants = card.variants;
  } else if (typeof card.variants === 'string' && card.variants.trim().startsWith('[')) {
    try {
      const parsedVars = JSON.parse(card.variants);
      if (Array.isArray(parsedVars)) variants = parsedVars;
    } catch {}
  }

  const cardDistractors = normalizeStringList(card.distractors);
  const basePool = [
    {
      front: card.front,
      back: card.back,
      mental_answer: card.mental_answer || '',
      quiz_answer: card.quiz_answer || '',
      cloze_sentence: card.cloze_sentence || '',
      cloze_target: card.cloze_target || '',
      distractors: cardDistractors,
    },
    ...variants,
  ];

  const siblingPool = [
    ...(Array.isArray(card._siblingQuizPool) ? card._siblingQuizPool : []),
    ...(Array.isArray(extraSiblings) ? extraSiblings : []),
  ]
    .map((s) => (typeof s === 'object' && s !== null ? extractShortMentalAnswer(s) : String(s || '')))
    .filter(Boolean);
  let activeVariant = basePool[occurrenceIdx % basePool.length];
  let badgeMode = occurrenceIdx > 0 && variants.length > 0 ? `Variação ${(occurrenceIdx % basePool.length) + 1}` : '';

  // Se já esgotou as variantes estáticas do cartão, tenta mutação matemática verificada ou rotação de ângulo
  if (occurrenceIdx >= basePool.length) {
    const extraRound = occurrenceIdx - basePool.length + 1;
    const mathMut = trySynthesizeVerifiedMathMutation(card, extraRound);
    if (mathMut) {
      activeVariant = {
        ...activeVariant,
        ...mathMut,
      };
      badgeMode = `Valores dinâmicos #${extraRound}`;
    } else if (
      extraRound % 2 === 1 &&
      activeVariant.cloze_sentence &&
      /\{\{c\d+::/i.test(activeVariant.cloze_sentence) &&
      activeVariant.cloze_target &&
      cleanPlainAnswer(activeVariant.cloze_target).length <= 42
    ) {
      const blanked = maskClozeAsBlank(activeVariant.cloze_sentence);
      const targetClean = stripHtmlKeepMath(unwrapAllClozeText(activeVariant.cloze_target)).trim();
      if (blanked && targetClean) {
        activeVariant = {
          ...activeVariant,
          front: blanked,
          mental_answer: targetClean,
          quiz_answer: targetClean,
          distractors: [],
        };
        badgeMode = 'Lacuna rápida';
      }
    }
  }

  const activeVariantDistractors = normalizeStringList(activeVariant.distractors);
  const effectiveCard = {
    ...card,
    front: activeVariant.front || card.front,
    back: activeVariant.back || card.back,
    mental_answer: activeVariant.mental_answer || '',
    quiz_answer: activeVariant.quiz_answer || card.quiz_answer || '',
    distractors:
      activeVariantDistractors.length > 0 ? activeVariantDistractors : cardDistractors,
  };

  // Verifica se é uma questão complexa / resolução longa dividida em etapas (apenas quando não é lacuna rápida)
  const steps =
    badgeMode === 'Lacuna rápida' || activeVariant.isDynamicMutation
      ? []
      : buildMentalStepsForCard(effectiveCard, sequenceNumber);

  const shortAnswer = extractShortMentalAnswer(effectiveCard);
  const balancedQuiz = buildBalancedQuizSet(
    {
      ...effectiveCard,
      quiz_answer:
        shortAnswer.length <= 44
          ? shortAnswer
          : effectiveCard.quiz_answer || shortAnswer,
    },
    siblingPool,
  );

  const isShortNumeric = shortAnswer.length <= 28 && /\d/.test(shortAnswer);
  const optionAnswerTarget = isShortNumeric
    ? shortAnswer
    : balancedQuiz?.correctOption || shortAnswer;
  const optionDistractorPool = isShortNumeric
    ? effectiveCard.distractors
    : Array.isArray(balancedQuiz?.distractors) && balancedQuiz.distractors.length > 0
      ? balancedQuiz.distractors
      : effectiveCard.distractors;

  const options = buildOptionsArray(
    optionAnswerTarget,
    optionDistractorPool,
    siblingPool,
    sequenceNumber,
  );

  // Garante que ao menos 1 opção está marcada como correta
  if (options.length > 0 && !options.some((o) => o.isCorrect)) {
    options[0].isCorrect = true;
  }

  const normTarget = normalizeForExactCompare(shortAnswer);
  const canInstantAutoCheck =
    steps.length > 0
      ? cleanPlainAnswer(steps[0].answer).length <= 28
      : normTarget.length >= 1 && normTarget.length <= 28;

  return {
    instanceId: `ms-${card.id}-${sequenceNumber}-${occurrenceIdx}`,
    cardId: card.id,
    deckId: card.deck_id,
    deckTitle: card.deck_title || 'Baralho',
    title: card.title || '',
    front: effectiveCard.front,
    shortAnswer,
    quizAnswer: balancedQuiz.correctOption || shortAnswer,
    fullBack: effectiveCard.back || '',
    explanation: card.explanation || '',
    hint: card.hint || '',
    mnemonic: card.mnemonic || '',
    imageUrl: card.image_url || '',
    badgeMode,
    isNativeMentalSpeed: Boolean(card.is_mental_speed),
    isMultiStep: steps.length >= 2,
    steps,
    options,
    canInstantAutoCheck,
  };
}

/**
 * Avalia em tempo real (a cada tecla) se a resposta digitada já atingiu o gabarito exato
 * estilo Zetamac / MatSpeed (sem disparar prematuramente em prefixos parciais!).
 */
export function checkInstantZetamacMatch(typedRaw = '', targetAnswer = '', extraAccepted = []) {
  const normTyped = normalizeForExactCompare(typedRaw);
  if (!normTyped) return false;

  const candidates = [targetAnswer, ...(Array.isArray(extraAccepted) ? extraAccepted : [])]
    .map((x) => normalizeForExactCompare(x))
    .filter((x) => x.length >= 1 && x.length <= 32);

  for (const cand of candidates) {
    if (normTyped === cand) return true;

    // Aceita número puro exato caso o gabarito traga unidade simples ("45 m/s" -> "45", "25%" -> "25")
    const numCore = extractLeadingNumericCore(cand);
    if (numCore && normTyped === numCore) {
      return true;
    }
  }
  return false;
}

/**
 * Avalia a submissão explícita (pressionar Enter / botão Confirmar), combinando:
 *   1) Match exato Zetamac
 *   2) Equivalência aritmética segura (`121/90`, `0,5 == 1/2`, etc.)
 *   3) Equivalência semântica/conceitual (`evaluateSmartTypingRecall`)
 */
export function evaluateMentalSpeedAnswer(typedRaw = '', questionOrStep = {}) {
  const raw = String(typedRaw || '').trim();
  if (!raw) return { correct: false, note: '' };

  const targetShort = questionOrStep.answer ?? questionOrStep.shortAnswer ?? '';
  const targetQuiz = questionOrStep.quizAnswer ?? targetShort;
  const fullBack = questionOrStep.fullBack ?? targetShort;

  if (checkInstantZetamacMatch(raw, targetShort, [targetQuiz])) {
    return { correct: true, note: '' };
  }

  // Equivalência numérica / fração (ex.: 2/4 == 0,5, 121/90 == 121/90)
  const valTyped = tryEvalSafeArithmetic(raw.replace(',', '.'));
  const valTarget = tryEvalSafeArithmetic(
    extractLeadingNumericCore(normalizeForExactCompare(targetShort)) ||
      cleanPlainAnswer(targetShort).replace(',', '.'),
  );
  if (
    valTyped !== null &&
    valTarget !== null &&
    Number.isFinite(valTyped) &&
    Number.isFinite(valTarget) &&
    Math.abs(valTyped - valTarget) <= 1e-6
  ) {
    return { correct: true, note: 'Valor equivalente exato!' };
  }

  const recall = evaluateSmartTypingRecall(raw, fullBack, targetQuiz || targetShort);
  if (recall.correct) {
    return { correct: true, note: recall.almostNote || '' };
  }

  return { correct: false, note: '' };
}

/**
 * Ordena os cartões priorizando questões `is_mental_speed` e conceitos enxutos na 1ª volta,
 * mas mantendo 100% dos cartões selecionados disponíveis no gerador contínuo/infinito.
 */
export function prepareMentalSpeedPool(cards = [], order = 'random') {
  const usable = (cards || []).filter(
    (c) => c && !c.suspended && c.card_type !== 'html_interactive' && (c.front || c.title),
  );
  if (usable.length === 0) return [];

  const shuffle = (arr) => {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  if (order === 'new_only') {
    const news = usable.filter((c) => c.state === 'new');
    const rest = usable.filter((c) => c.state !== 'new');
    return [...shuffle(news), ...shuffle(rest)];
  }

  if (order === 'fsrs') {
    return [...usable].sort((a, b) => {
      const mA = a.is_mental_speed ? 1 : 0;
      const mB = b.is_mental_speed ? 1 : 0;
      if (mA !== mB) return mB - mA;
      return Number(a.retrievability ?? 1) - Number(b.retrievability ?? 1);
    });
  }

  // 'random' (padrão Zetamac / MatSpeed): destaca `is_mental_speed` + embaralha todo o conteúdo
  const dedicated = shuffle(usable.filter((c) => c.is_mental_speed));
  const general = shuffle(usable.filter((c) => !c.is_mental_speed));
  if (dedicated.length === 0) return general;
  if (general.length === 0) return dedicated;

  // Intercala suavemente (2 dedicados de cabeça para cada 1 geral) para cobrir todo o conteúdo
  const merged = [];
  let di = 0;
  let gi = 0;
  while (di < dedicated.length || gi < general.length) {
    if (di < dedicated.length) merged.push(dedicated[di++]);
    if (di < dedicated.length) merged.push(dedicated[di++]);
    if (gi < general.length) merged.push(general[gi++]);
  }
  return merged;
}

registerOnAG({
  buildMentalStepsForCard,
   buildNumericMentalDistractors,
  checkInstantZetamacMatch,
  evaluateMentalSpeedAnswer,
  extractShortMentalAnswer,
  materializeMentalQuestion,
  prepareMentalSpeedPool,
});
