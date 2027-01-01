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
import {
  extractCoreAnswerOnly,
  extractQuizThesisLine,
  extractShortMentalAnswer as extractCardShortMentalAnswer,
  getMentalSteps as getCardMentalSteps,
  isMentalSpeedCandidate as isMentalSpeedCardCandidate,
} from './card-fields.js';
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
  const unwrapped = unwrapAllClozeText(String(raw ?? '')).replace(
    /\b(?:R|US)\$/gi,
    (currency) => `${currency.slice(0, -1)}\\$`,
  );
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

/** Detecta o gabarito literal no enunciado, sem confundir 12 com 120. */
function promptRevealsAnswer(text, answer) {
  const haystack = normalizeForExactCompare(text);
  const needle = normalizeForExactCompare(answer);
  if (!haystack || !needle) return false;
  if (/^[+-]?\d+(?:\.\d+)?$/.test(needle)) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|\\D)${escaped}(\\D|$)`).test(haystack);
  }
  return haystack.includes(needle);
}

function extractLeadingNumericCore(normStr = '') {
  // Ex.: "45 m/s" -> "45", "121/90" -> "121/90", "25%" -> "25", "-12" -> "-12"
  const m = String(normStr || '').match(
    /^([+-]?\d+(?:\.\d+)?(?:\s*\/\s*[+-]?\d+(?:\.\d+)?)?)\s*(?:%|m\/s|km\/h|m\/s2|s|min|h|g|kg|mol|mols|l|ml|j|kj|w|v|a|n|pa|hz|°c|k|cm|mm|m|km|un|unidades|dias|anos|meses|reais)?$/i,
  );
  if (!m) return '';
  return m[1].replace(/\s+/g, '');
}

/** Extrai a resposta enxuta pelo mesmo utilitário compartilhado com a API. */
export function extractShortMentalAnswer(card = {}) {
  return extractCardShortMentalAnswer(card);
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
  const explicitSteps = getCardMentalSteps(card.mental_steps);
  if (explicitSteps.length >= 2) {
    const total = explicitSteps.length;
    return explicitSteps.map((st, idx) => {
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

/** Evita repetir literalmente uma mutação quando a lista de pares voltar ao início. */
function withMutationCycle(front, mutationRound, cycleLength) {
  const round = Math.max(1, Math.floor(Number(mutationRound) || 1));
  const cycle = Math.floor((round - 1) / Math.max(1, cycleLength));
  return cycle > 0 ? `Revisão ${cycle + 1}: ${front}` : front;
}

/**
 * Tenta gerar uma mutação numérica redonda 100% verificada algebricamente
 * para treino infinito estilo MatSpeed / Zetamac em questões de cálculo direto.
 */
function trySynthesizeVerifiedMathMutation(card, mutationRound = 1) {
  const frontPlain = stripHtmlKeepMath(unwrapAllClozeText(String(card.front || ''))).trim();
  const shortAns = extractShortMentalAnswer(card);
  // Se o próprio enunciado já mostra o gabarito, não propagamos esse texto para
  // uma mutação; o fallback conceitual safe será usado pelo materializador.
  if (promptRevealsAnswer(frontPlain, shortAns)) return null;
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
        const availablePairs = mentalPairs.filter(
          ([p, v]) => p !== pOrig || v !== vOrig,
        );
        const pairs = availablePairs.length > 0 ? availablePairs : mentalPairs;
        const pairIndex = (Math.max(1, mutationRound) - 1) % pairs.length;
        const [newP, newV] = pairs[pairIndex];
        const newAns =
          mode === 'direct'
            ? (newP / 100) * newV
            : mode === 'discount'
              ? (1 - newP / 100) * newV
              : (1 + newP / 100) * newV;

        const currencyPrefix = shortAns.match(/^\s*(R\$|US\$)\s*/i)?.[1] || '';
        const formattedAns = currencyPrefix ? `${currencyPrefix} ${newAns}` : String(newAns);
        let mutatedFront = frontPlain.replace(pctMatch[1] + '%', `${newP}%`).replace(pctMatch[1] + ' %', `${newP}%`);
        mutatedFront = mutatedFront.replace(pctMatch[2], String(newV));

        const stepExplain =
          mode === 'direct'
            ? `${formattedAns}<br>• De cabeça: ${newP}% de ${currencyPrefix}${currencyPrefix ? ' ' : ''}${newV} = (${newP} × ${newV}) ÷ 100 = ${newAns}.`
            : mode === 'discount'
              ? `${formattedAns}<br>• Desconto de ${newP}% sobre ${currencyPrefix}${currencyPrefix ? ' ' : ''}${newV} = ${newV} - ${(newP / 100) * newV} = ${newAns}.`
              : `${formattedAns}<br>• Acréscimo de ${newP}% sobre ${currencyPrefix}${currencyPrefix ? ' ' : ''}${newV} = ${newV} + ${(newP / 100) * newV} = ${newAns}.`;

        return {
          front: withMutationCycle(mutatedFront, mutationRound, pairs.length),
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
          front: withMutationCycle(fFront, mutationRound, factors.length),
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
          front: withMutationCycle(fFront, mutationRound, pairs.length),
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

function getMentalConceptName(card = {}) {
  const answerKey = normalizeForExactCompare(extractShortMentalAnswer(card));
  const containsAnswer = (text) =>
    Boolean(answerKey && normalizeForExactCompare(text).includes(answerKey));
  const cachedName = String(card._mentalConceptName || '');
  if (cachedName && !containsAnswer(cachedName)) return cachedName;

  const title = cleanPlainAnswer(card.title ?? '').replace(/\s*\?\s*$/, '').trim();
  if (
    title &&
    !/^(?:conceito|cartão|cartao|questão|questao|card)\b/i.test(title) &&
    !containsAnswer(title)
  ) {
    return title.slice(0, 100);
  }
  const front = cleanPlainAnswer(card.front ?? '').replace(/\s*\?\s*$/, '').trim();
  if (front) {
    const withoutQuestion = front
      .replace(/^(?:qual|quais|o que|quanto|quantos|quantas)\s+(?:é|são)\s+/i, '')
      .replace(/^(?:qual|quais|o que|quanto|quantos|quantas|defina|explique|calcule|descubra|resolva)\b[\s:]*/i, '')
      .trim();
    const conceptSource = withoutQuestion === front ? front : withoutQuestion;
    const concept = conceptSource
      .replace(/^(?:o|a|os|as)\s+(?:resultado|valor)\b.*$/i, '')
      .trim()
      .slice(0, 100);
    if (concept && !containsAnswer(concept)) return concept;
  }
  return 'o conceito apresentado';
}

function safeMentalConceptName(card, answer) {
  const concept = getMentalConceptName(card);
  return promptRevealsAnswer(concept, answer) ? 'o conceito apresentado' : concept;
}

function safeMentalConceptPrompt(card, answer, occurrenceIdx = 0) {
  const concept = safeMentalConceptName(card, answer);
  const occurrence = Math.max(0, Math.floor(Number(occurrenceIdx) || 0));
  const cycle = Math.floor(occurrence / 4);
  const prefix = cycle > 0 ? `Revisão ${cycle + 1}: ` : '';
  const prompts = [
    `Qual é a ideia central de "${concept}"?`,
    `Complete a definição de "${concept}": ______`,
    `Sem consultar o cartão, explique "${concept}" em uma frase curta.`,
    `Aplique "${concept}" a um exemplo novo: qual é o ponto central?`,
  ];
  return `${prefix}${prompts[occurrence % 4]}`;
}

/**
 * Cria uma lacuna a partir do próprio conteúdo do conceito, sem inventar uma
 * resposta. Retorna vazio quando o texto não oferece um trecho seguro para
 * ser substituído por `______`.
 */
function makeMentalConceptCloze(card = {}, answer = '') {
  const toPlain = (value) =>
    stripHtmlKeepMath(unwrapAllClozeText(String(value || '')))
      .replace(/\s+/g, ' ')
      .trim();
  const front = toPlain(card.front);
  const back = toPlain(card.back);
  const countOccurrences = (text, needle) => {
    let count = 0;
    let index = text.indexOf(needle);
    while (index >= 0) {
      count += 1;
      index = text.indexOf(needle, index + needle.length);
    }
    return count;
  };
  const candidates = Array.from(
    new Set([answer, cleanPlainAnswer(answer)].map((value) => cleanPlainAnswer(value)).filter(Boolean)),
  );

  // O verso costuma ser a melhor fonte da lacuna. Se a resposta também
  // estiver na frente, mascarar qualquer um dos lados revelaria o gabarito;
  // nesse caso recusamos a lacuna e usamos uma formulação segura.
  const sources = [
    { text: back, other: front },
    { text: front, other: back },
  ];
  for (const candidate of candidates) {
    const needle = candidate.toLocaleLowerCase('pt-BR');
    if (needle.length < 2 || needle.length > 80) continue;
    for (const source of sources) {
      const plain = source.text;
      const lowerPlain = plain.toLocaleLowerCase('pt-BR');
      const lowerOther = source.other.toLocaleLowerCase('pt-BR');
      if (
        plain.length <= needle.length + 8 ||
        countOccurrences(lowerPlain, needle) !== 1 ||
        countOccurrences(lowerOther, needle) !== 0
      ) {
        continue;
      }
      const index = lowerPlain.indexOf(needle);
      const masked = `${plain.slice(0, index)}______${plain.slice(index + needle.length)}`
        .replace(/\s+/g, ' ')
        .trim();
      if (masked && masked !== plain) return masked;
    }
  }
  return '';
}

/**
 * Reformula o conceito em perguntas diferentes do cartão original. O gabarito
 * continua sendo extraído do cartão-fonte; não são frases genericamente
 * inventadas nem respostas aleatórias. Os modos se alternam a cada repetição,
 * incluindo cartões textuais que não possuem mutação numérica.
 */
function buildConceptualMentalVariant(card = {}, occurrenceIdx = 0, siblingPool = []) {
  const conceptName = getMentalConceptName(card);
  const answer = extractShortMentalAnswer(card);
  if (!answer || answer === 'Confirmar') return null;

  const occurrence = Math.max(0, Math.floor(Number(occurrenceIdx) || 0));
  const mode = occurrence % 4;
  const cycle = Math.floor(occurrence / 4);
  const withConceptCycle = (front) =>
    cycle > 0 ? `Revisão ${cycle + 1}: ${front}` : front;
  const originalBack = String(card.back ?? '');
  const originalFront = String(card.front ?? '');
  const base = {
    back: originalBack || answer,
    mental_answer: answer,
    quiz_answer: card.quiz_answer || answer,
    distractors: card.distractors || [],
    isConceptualMutation: true,
    conceptName,
  };

  const numericAnswer = extractLeadingNumericCore(normalizeForExactCompare(answer));
  if (numericAnswer && originalFront && /\d/.test(originalFront)) {
    // Para cálculos fora desses padrões, reescrevemos o enunciado em vez de
    // repetir o cartão. O gabarito continua sendo o do cartão-fonte.
    const numericBody = cleanPlainAnswer(originalFront)
      .replace(/\?+$/, '')
      .replace(/^(?:qual|quais|o que|quanto|quantos|quantas)\s+(?:é|são)\s+/i, '')
      .replace(/^(?:calcule|descubra|determine|resolva)(?:\s+de cabeça)?[\s:]+/i, '')
      .replace(/^(?:o|a|os|as)\s+(?:resultado|valor)\s*(?:de\s*)?/i, '')
      .replace(/^(?:resultado|valor)\s*(?:de\s*)?/i, '')
      .trim();
    const body = numericBody || cleanPlainAnswer(originalFront);
    const numericPrompts = [
      `Calcule de cabeça: ${body} = ?`,
      `Sem calculadora, resolva: ${body}`,
      `Pratique "${conceptName}": ${body}`,
      `Revise "${conceptName}": qual é o resultado de ${body}?`,
    ];
    return {
      ...base,
      front: withConceptCycle(numericPrompts[mode]),
      badgeMode: 'Cálculo · conceito',
    };
  }

  if (mode === 1) {
    const cloze = makeMentalConceptCloze(card, answer);
    if (cloze) {
      return {
        ...base,
        front: withConceptCycle(`Complete a ideia de "${conceptName}": ${cloze}`),
        badgeMode: 'Conceito · lacuna',
      };
    }
    return {
      ...base,
      front: withConceptCycle(`Complete a definição de "${conceptName}": ______`),
      badgeMode: 'Conceito · completar',
    };
  }

  if (mode === 2) {
    return {
      ...base,
      front: withConceptCycle(`Sem consultar o cartão, explique "${conceptName}" em uma frase curta.`),
      badgeMode: 'Conceito · explicar',
    };
  }

  if (mode === 3) {
    const sibling = siblingPool[occurrence % Math.max(1, siblingPool.length)];
    if (sibling) {
      return {
        ...base,
        front: withConceptCycle(`Compare "${conceptName}" com "${sibling}": qual é a ideia central de "${conceptName}"?`),
        badgeMode: 'Conceito · comparar',
      };
    }
    return {
      ...base,
      front: withConceptCycle(`Aplique "${conceptName}" a um exemplo novo: qual é o ponto central?`),
      badgeMode: 'Conceito · aplicar',
    };
  }

  const literalFront = cleanPlainAnswer(originalFront);
  const prompt = `Qual é a ideia central de "${conceptName}"?`;
  return {
    ...base,
    front: withConceptCycle(
      literalFront === prompt
        ? `Sem consultar o cartão, ${prompt.charAt(0).toLowerCase()}${prompt.slice(1)}`
        : prompt,
    ),
    badgeMode: 'Conceito · definição',
  };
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
      mental_answer: card.mental_answer ?? '',
      quiz_answer: card.quiz_answer ?? '',
      cloze_sentence: card.cloze_sentence ?? '',
      cloze_target: card.cloze_target ?? '',
      distractors: cardDistractors,
    },
    ...variants,
  ];

  const siblingSources = [
    ...(Array.isArray(card._siblingQuizPool) ? card._siblingQuizPool : []),
    ...(Array.isArray(extraSiblings) ? extraSiblings : []),
  ];
  const siblingPool = siblingSources
    .map((s) => (typeof s === 'object' && s !== null ? extractShortMentalAnswer(s) : String(s || '')))
    .filter(Boolean);
  const siblingConceptNames = siblingSources
    .filter((s) => s && typeof s === 'object')
    .map((s) => getMentalConceptName(s))
    .filter((name) => name && name !== getMentalConceptName(card));
  // A primeira passagem preserva o original e todas as variantes salvas.
  // Nas rodadas contínuas, o gerador parte do cartão-base em vez de sobrescrever
  // uma variante nativa com uma mutação diferente.
  let activeVariant = occurrenceIdx < basePool.length ? basePool[occurrenceIdx] : basePool[0];
  let badgeMode = occurrenceIdx > 0 && variants.length > 0 ? `Variação ${Math.min(occurrenceIdx, basePool.length - 1) + 1}` : '';
  const reservedFronts = new Set(
    basePool.map((variant) => normalizeForExactCompare(variant.front || '')).filter(Boolean),
  );

  const isNativeMental = Boolean(card.is_mental_speed);
  const isAfterStaticPool = occurrenceIdx >= basePool.length;
  const isOriginalCommonCard = !isNativeMental && occurrenceIdx === 0;
  const explicitMentalSteps = getCardMentalSteps(card.mental_steps);
  const hasExplicitMentalSteps = explicitMentalSteps.length >= 2;
  if (hasExplicitMentalSteps) {
    // O problema principal e as etapas formam uma única questão encadeada.
    // Não reformulamos nem substituímos o enunciado desses cartões.
    activeVariant = basePool[0];
    badgeMode = '';
  }
  const shouldTryMathMutation =
    !hasExplicitMentalSteps &&
    ((isNativeMental && isAfterStaticPool) ||
      isOriginalCommonCard ||
      (!isNativeMental && isAfterStaticPool));

  // Mutações verificadas entram depois das variantes explicitamente salvas.
  // O deslocamento das rodadas evita duplicar a primeira reformulação.
  if (shouldTryMathMutation) {
    const extraRound = isAfterStaticPool ? occurrenceIdx - basePool.length + 1 : 1;
    const mathRound = isNativeMental
      ? extraRound
      : isOriginalCommonCard
        ? 1
        : extraRound + 1;
    const mathMut = trySynthesizeVerifiedMathMutation(card, mathRound);
    const normalizedOriginal = normalizeForExactCompare(card.front);
    const normalizedActive = normalizeForExactCompare(activeVariant.front);
    const normalizedMath = normalizeForExactCompare(mathMut?.front || '');
    if (
      mathMut &&
      normalizedMath !== normalizedOriginal &&
      normalizedMath !== normalizedActive &&
      !reservedFronts.has(normalizedMath)
    ) {
      activeVariant = {
        ...activeVariant,
        ...mathMut,
      };
      badgeMode = `Valores dinâmicos #${mathRound}`;
    } else if (
      isAfterStaticPool &&
      extraRound === 1 &&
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

  // O original de um cartão comum é reformulado; variantes explícitas são
  // preservadas. Depois delas, o gerador continuo pode reformular novamente.
  const shouldReformulateConcept =
    !hasExplicitMentalSteps && (isOriginalCommonCard || isAfterStaticPool);
  const hasSpecialVariant =
    activeVariant.isDynamicMutation || badgeMode === 'Lacuna rápida';
  if (shouldReformulateConcept && !hasSpecialVariant) {
    const conceptualVariant = buildConceptualMentalVariant(
      card,
      occurrenceIdx,
      siblingConceptNames,
    );
    if (conceptualVariant) {
      activeVariant = { ...activeVariant, ...conceptualVariant };
      badgeMode = conceptualVariant.badgeMode;
    }
  }

  const activeVariantDistractors = normalizeStringList(activeVariant.distractors);
  const effectiveCard = {
    ...card,
    mental_steps: explicitMentalSteps,
    front: activeVariant.front ?? card.front,
    back: activeVariant.back ?? card.back,
    mental_answer: activeVariant.mental_answer ?? '',
    quiz_answer: activeVariant.quiz_answer ?? card.quiz_answer ?? '',
    distractors:
      activeVariantDistractors.length > 0 ? activeVariantDistractors : cardDistractors,
  };

  const shortAnswer = extractShortMentalAnswer(effectiveCard);
  // O original e as variantes salvas são preservados. Toda formulação nova,
  // porém, passa por esta última blindagem contra vazamento do gabarito.
  const preservedSourceFront =
    hasExplicitMentalSteps ||
    (occurrenceIdx < basePool.length && (isNativeMental || occurrenceIdx > 0));
  if (!preservedSourceFront && promptRevealsAnswer(effectiveCard.front, shortAnswer)) {
    const safeConcept = safeMentalConceptPrompt(card, shortAnswer, occurrenceIdx);
    effectiveCard.front = safeConcept;
    activeVariant = {
      ...activeVariant,
      isDynamicMutation: false,
      isConceptualMutation: true,
      conceptName: safeMentalConceptName(card, shortAnswer),
    };
    badgeMode = 'Conceito · definição';
  }

  // Verifica se é uma questão complexa / resolução longa dividida em etapas (apenas quando não é lacuna rápida)
  const steps =
    badgeMode === 'Lacuna rápida' || activeVariant.isDynamicMutation
      ? []
      : buildMentalStepsForCard(effectiveCard, sequenceNumber);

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

  let fallbackFront = card.cloze_sentence
    ? maskClozeAsBlank(card.cloze_sentence) || card.cloze_sentence
    : safeMentalConceptPrompt(card, shortAnswer, occurrenceIdx);
  if (promptRevealsAnswer(fallbackFront, shortAnswer)) {
    fallbackFront = safeMentalConceptPrompt(card, shortAnswer, occurrenceIdx);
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
    front: effectiveCard.front || fallbackFront,
    shortAnswer,
    quizAnswer: balancedQuiz.correctOption || shortAnswer,
    fullBack: effectiveCard.back || '',
    explanation: card.explanation || '',
    hint: card.hint || '',
    mnemonic: card.mnemonic || '',
    imageUrl: card.image_url || '',
    badgeMode,
    isNativeMentalSpeed: Boolean(card.is_mental_speed),
    isConceptual: Boolean(activeVariant.isConceptualMutation),
    conceptName: activeVariant.conceptName || getMentalConceptName(card),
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

/** Reutiliza a elegibilidade compartilhada com a API e o bootstrap. */
export function isMentalSpeedCandidate(card = {}) {
  return isMentalSpeedCardCandidate(card);
}

/**
 * Extrai uma base de conceitos da seleção inteira. Cada cartão elegível vira
 * uma semente de conceito; o gerador pode reformulá-la infinitamente sem
 * depender de uma lista fixa de questões prontas.
 */
export function extractMentalConcepts(cards = []) {
  return (cards || [])
    .filter(isMentalSpeedCandidate)
    .map((card, index) => ({
      ...card,
      _mentalConceptId: String(card.uid ?? card.id ?? `concept-${index}`),
      _mentalConceptName: getMentalConceptName(card),
    }));
}

/**
 * Ordena os cartões priorizando questões `is_mental_speed` e conceitos enxutos na 1ª volta,
 * mas mantendo 100% dos cartões selecionados disponíveis no gerador contínuo/infinito.
 */
export function prepareMentalSpeedPool(cards = [], order = 'random') {
  return orderMentalSources(extractMentalConcepts(cards), order);
}

function orderMentalSources(usable, order) {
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

// O player usa exclusivamente estes exercícios: aplicação pronta no cartão ou
// um modelo com gabarito calculado. As reformulações teóricas legadas não entram.
const practicalDrillCache = new WeakMap();
const THEORY_PROMPT = /\b(?:o que (?:e|sao|significa)|qual (?:e|a) (?:a )?(?:definicao|ideia central|conceito|formula|propriedade)|defina|definicao de|explique|descreva|demonstre|compare|cite|justifique|resuma|conceito apresentado)\b/;
const DIRECT_CALCULATION = /\b(?:calcule|resolva|determine|encontre|converta|simplifique|fatore|quanto|quant[oa]s?|qual (?:e )?(?:o (?:valor|resultado|resto|sinal)|a (?:raiz|soma|diferenca)))\b/;
const CASE_TASK = /\b(?:classifique|identifique|qual|que|como|indique)\b/;

function looksLikeShortApplication(front, answer, authored) {
  const text = cleanPlainAnswer(front);
  const key = normalizeForExactCompare(text);
  if (!key || text.length > 185 || answer.length > 38 || !answer || answer === 'Confirmar' || THEORY_PROMPT.test(key)) return false;
  if (/\{\{c\d+::|_{3,}|\{\{c\d+\}\}|\.{3,}|\[\.\.\.\]/i.test(String(front))) return false;
  const concreteNumber = /\d/.test(text);
  const bareArithmetic = /^\s*\$?[\d+−×÷*/()^ .,-]+[=?]?\$?\s*$/.test(text) && /[+−×÷*/^\-]/.test(text);
  // Um mini-caso de outra disciplina é aceito quando foi escrito e marcado para o modo.
  const authoredCase = authored && /[.;:—]\s+/.test(text) && CASE_TASK.test(key);
  const numericAnswer = parsePracticalNumber(answer) !== null;
  return (bareArithmetic || (concreteNumber && DIRECT_CALCULATION.test(key)) || authoredCase) &&
    (numericAnswer || !promptRevealsAnswer(front, answer));
}

function parsePracticalNumber(value) {
  const plain = stripLatexToPlainMath(stripHtmlKeepMath(String(value || ''))).trim()
    .replace(/−/g, '-').replace(/(\d),(?=\d)/g, '$1.');
  if (!/^[\d.\s()+*/^\-]+$/.test(plain) || !/\d/.test(plain)) return null;
  const number = tryEvalSafeArithmetic(plain);
  return Number.isFinite(number) ? number : null;
}

function makePracticalDrill(topic, specific, round) {
  const a = 2 + round % 3;
  const n = 2 + round % 7;
  const m = 3 + round % 6;
  const b = 1 + (round + 3) % 6;
  const question = (front, answer, explanation) => ({ front, answer: String(answer), explanation });
  if (/\bcongruencia linear\b/.test(topic) || /\bax\s*(?:≡|\\equiv)\s*b/.test(topic)) {
    const modulus = a * m;
    const x = 1 + round % (m - 1);
    return question(
      `Qual é o menor $x \\ge 0$ tal que $${a}x \\equiv ${a * x} \\pmod{${modulus}}$?`,
      x,
      `Divida a congruência por ${a}: $x \\equiv ${x} \\pmod{${m}}$.`,
    );
  }
  if (/\b(?:funcao afim|funcao (?:do )?(?:1o|primeiro) grau|coeficiente angular)\b/.test(topic)) {
    if (/raiz|zero|eixo x/.test(specific)) {
      return question(`Qual é a raiz de $f(x) = ${a}x - ${a * n}$?`, n, `Iguale a zero: $${a}x = ${a * n}$, então $x = ${n}$.`);
    }
    if (/\bsinal\b/.test(specific)) {
      const positive = round % 2 === 0;
      return { ...question(`Se $f(x) = ${a}x ${positive ? '+' : '-'} ${b}$, qual é o sinal de $f(0)$?`, positive ? 'positivo' : 'negativo', `Em $x=0$, resta ${positive ? b : -b}.`),
        distractors: [positive ? 'negativo' : 'positivo', 'zero'] };
    }
    if (/crescen|decrescen/.test(specific)) {
      const slope = round % 2 ? -a : a;
      return { ...question(`A função $f(x) = ${slope}x + ${b}$ é crescente ou decrescente?`, slope > 0 ? 'crescente' : 'decrescente', `O coeficiente de $x$ é ${slope > 0 ? 'positivo' : 'negativo'}.`),
        distractors: [slope > 0 ? 'decrescente' : 'crescente'] };
    }
    if (/coeficiente angular|inclinacao/.test(specific)) {
      return question(`Qual é o coeficiente angular de $f(x) = ${a}x + ${b}$?`, a, `É o número que multiplica $x$: ${a}.`);
    }
    if (/coeficiente linear|eixo y|ordenada na origem/.test(specific)) {
      return question(`Em que valor de $y$ a reta $y = ${a}x + ${b}$ corta o eixo $y$?`, b, `No eixo $y$, $x = 0$, então $y = ${b}$.`);
    }
    return question(`Se $f(x) = ${a}x + ${b}$, quanto vale $f(${n})$?`, a * n + b, `$${a} \\cdot ${n} + ${b} = ${a * n + b}$.`);
  }
  if (/\b(?:diferenca de quadrados)\b/.test(topic)) {
    const high = 10 + n;
    const low = high - 2;
    return question(`Calcule $${high}^2 - ${low}^2$.`, 2 * (high + low), `Use $(a-b)(a+b)$: $2 \\cdot ${high + low}$.`);
  }
  if (/\b(?:comutativa da adicao|comutatividade da adicao)\b/.test(topic)) {
    return question(`Em $${a} + ${n} = ${n} + x$, qual é o valor de $x$?`, a, 'Trocar a ordem das parcelas não muda a soma.');
  }
  if (/\b(?:mdc|maximo divisor comum)\b/.test(topic)) {
    const odd = m % 2 === 0 ? m + 1 : m;
    return question(`Qual é o MDC de ${a * 2} e ${a * odd}?`, a, `Ao dividir por ${a}, sobram 2 e ${odd}, que só têm 1 como divisor comum.`);
  }
  if (/\b(?:mmc|minimo multiplo comum)\b/.test(topic)) {
    return question(`Qual é o MMC de ${n} e ${2 * n}?`, 2 * n, `${2 * n} já é múltiplo de ${n}.`);
  }
  if (/\b(?:porcentagem|percentual|desconto percentual)\b/.test(topic)) {
    const price = 20 * n;
    const discount = 2 * n;
    if (/desconto/.test(specific)) {
      return question(`Um item de R$ ${price} tem 10% de desconto. Quanto ele passa a custar, em reais?`, price - discount, `Tire R$ ${discount} (um décimo) de R$ ${price}.`);
    }
    return question(`Quanto é 10% de ${price}?`, discount, `Para calcular 10%, divida ${price} por 10.`);
  }
  if (/\b(?:equacao (?:linear|do primeiro grau)|equacao (?:de |do )?1[ºo] grau)\b/.test(topic)) {
    return question(`Resolva $${a}x + ${b} = ${a * n + b}$.`, n, `Subtraia ${b} e divida o resultado por ${a}.`);
  }
  if (/\b(?:raiz quadrada|radiciacao)\b/.test(topic)) {
    return question(`Quanto vale $\\sqrt{${n * n}}$?`, n, `$${n} \\cdot ${n} = ${n * n}$.`);
  }
  return null;
}

function buildPracticalDrills(card) {
  if (card.card_type === 'html_interactive' || card.suspended) return [];
  let variants = card.variants;
  if (typeof variants === 'string') {
    try { variants = JSON.parse(variants); } catch { variants = []; }
  }
  const drills = [];
  const seen = new Set();
  const add = (drill) => {
    const key = normalizeForExactCompare(drill?.front);
    if (!key || seen.has(key)) return;
    seen.add(key);
    drills.push(drill);
  };
  const sources = [card, ...(Array.isArray(variants) ? variants.slice(0, 12) : [])];
  for (const item of sources) {
    if (!item || typeof item !== 'object') continue;
    const answer = extractShortMentalAnswer(item);
    if (getCardMentalSteps(item.mental_steps).length >= 2 || !looksLikeShortApplication(item.front, answer, card.is_mental_speed)) continue;
    add({
      front: stripHtmlKeepMath(item.front),
      answer,
      explanation: item.back || answer,
      hint: item.hint || '',
      distractors: normalizeStringList(item.distractors),
      authored: true,
    });
  }
  const rotation = Array.from(String(card.uid ?? card.id ?? '')).reduce((acc, ch) => (31 * acc + ch.charCodeAt(0)) % 23, 0);
  const specific = `${normalizeForExactCompare(card.title)} ${normalizeForExactCompare(card.front)}`;
  const deckTopic = normalizeForExactCompare(String(card.deck_title || '').split('::').at(-1));
  for (let round = rotation; round < rotation + 10; round++) {
    add(makePracticalDrill(specific, specific, round) || makePracticalDrill(deckTopic, specific, round));
  }
  return drills;
}

export function preparePracticalMentalPool(cards = [], order = 'random') {
  const usable = [];
  for (const card of cards || []) {
    if (card && typeof card === 'object' && getPracticalDrills(card).length > 0) usable.push(card);
  }
  return orderMentalSources(usable, order);
}

function getPracticalDrills(card) {
  if (!practicalDrillCache.has(card)) practicalDrillCache.set(card, buildPracticalDrills(card));
  return practicalDrillCache.get(card);
}

export function materializePracticalMentalQuestion(card, occurrence = 0, sequence = 1) {
  const drills = card && typeof card === 'object' ? getPracticalDrills(card) : [];
  if (!drills.length) return null;
  const drill = drills[occurrence % drills.length];
  const number = parsePracticalNumber(drill.answer);
  const wrong = [];
  const seen = new Set([normalizeForExactCompare(drill.answer)]);
  const seenNumbers = new Set([number]);
  const proposed = number === null ? (drill.distractors || []) : [
    ...(drill.distractors || []), ...[1, -1, 2, -2, 3].map((offset) => String(number + offset)),
  ];
  for (const value of proposed) {
    const key = normalizeForExactCompare(value);
    const n = parsePracticalNumber(value);
    if (!key || seen.has(key) || String(value).length > 45 || (number !== null && (seenNumbers.has(n) || n === null))) continue;
    wrong.push({ text: value, isCorrect: false });
    seen.add(key);
    if (n !== null) seenNumbers.add(n);
    if (wrong.length === 3) break;
  }
  const options = wrong.length ? [...wrong] : [];
  if (options.length) options.splice((sequence + occurrence) % (options.length + 1), 0, { text: drill.answer, isCorrect: true });
  return {
    instanceId: `practical-${card.id}-${sequence}`,
    cardId: card.id,
    deckId: card.deck_id,
    deckTitle: card.deck_title || 'Baralho',
    front: drill.front,
    shortAnswer: drill.answer,
    quizAnswer: drill.answer,
    fullBack: drill.explanation,
    hint: drill.hint || '',
    imageUrl: drill.authored ? card.image_url || '' : '',
    isPractical: true,
    numericAnswer: number,
    options,
  };
}

export function checkPracticalMentalAnswer(raw, question, { instant = false } = {}) {
  const typed = String(raw ?? '').trim();
  if (!typed || !question) return false;
  if (question.numericAnswer !== null) {
    if (instant && !/^[-−+]?\d+(?:[.,]\d+)?$/.test(typed)) return false;
    const value = parsePracticalNumber(typed);
    return value !== null && Math.abs(value - question.numericAnswer) < 1e-8;
  }
  const normalizeShortText = (value) => stripLatexToPlainMath(String(value ?? ''))
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.!?]+$/, '').trim();
  return normalizeShortText(typed) === normalizeShortText(question.shortAnswer);
}

registerOnAG({
  buildMentalStepsForCard,
   buildNumericMentalDistractors,
  checkInstantZetamacMatch,
  evaluateMentalSpeedAnswer,
  extractMentalConcepts,
  isMentalSpeedCandidate,
  extractShortMentalAnswer,
  materializeMentalQuestion,
  prepareMentalSpeedPool,
});
