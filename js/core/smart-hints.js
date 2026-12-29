import { registerOnAG } from '../env.js';
import { extractCoreAnswerOnly, extractQuizThesisLine } from './card-fields.js';
import { mergeBrokenMathBlocks, parseClozeSegments, splitPreservingMath, stripHtmlKeepMath, stripLatexToPlainMath, unwrapAllClozeText } from './math-text.js';

const PT_STOPWORDS = new Set([
  'como', 'para', 'pela', 'pelo', 'pelos', 'pelas', 'entre', 'sobre', 'após', 'apos', 'antes',
  'quando', 'onde', 'qual', 'quais', 'quem', 'porque', 'porquê', 'isso', 'isto', 'esse', 'essa',
  'este', 'esta', 'esses', 'essas', 'aquele', 'aquela', 'mais', 'menos', 'muito', 'muita', 'muitos',
  'muitas', 'outro', 'outra', 'outros', 'outras', 'cada', 'todo', 'toda', 'todos', 'todas', 'mesmo',
  'mesma', 'apenas', 'somente', 'também', 'tambem', 'ainda', 'então', 'entao', 'assim', 'sendo',
  'foram', 'seria', 'serão', 'estão', 'estava', 'houve', 'havia', 'ocorreu', 'ocorre', 'forma',
  'modo', 'meio', 'contexto', 'através', 'atraves', 'durante', 'contra', 'desde', 'sempre', 'nunca',
]);

function normalizeLooseToken(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Gera dicas pedagógicas reais e progressivas (Nível 1 e Nível 2) para qualquer cartão,
 * ignorando placeholders genéricos e sem quebrar fórmulas LaTeX ao meio!
 */
function deriveCardSmartHint(card = {}, level = 1) {
  if (!card) return 'Analise as palavras-chave da pergunta e compare a estrutura de cada opção!';

  const genericHintRegex =
    /(?:lembre|pense)\s+(?:da|na)\s+(?:rela[çc][ãa]o|express[ãa]o)\s+matem[áa]tica\s+principal|siga as instru[çc][õo]es visuais|come[çc]a com\s*"\s*[$\\]/i;

  const clues = [];
  const rawHint = unwrapAllClozeText(String(card.hint || '')).trim();
  if (rawHint && !genericHintRegex.test(rawHint)) {
    clues.push(rawHint);
  }

  const rawMnemonic = unwrapAllClozeText(String(card.mnemonic || '')).trim();
  if (rawMnemonic && !clues.includes(rawMnemonic)) {
    clues.push(`🧠 Mnemônico: ${rawMnemonic}`);
  }

  // Se o verso tiver passo a passo numerado ("1) ..."), o Passo 1 é uma excelente pista sem entregar o resultado final!
  const backLines = unwrapAllClozeText(String(card.back || ''))
    .split(/<br\s*\/?>|\n/gi)
    .map((l) => l.trim())
    .filter(Boolean);
  const firstStepLine = backLines.find(
    (l, i) => i > 0 && /^(?:\(?\d+\s*[).:-]\s+|passo\s*1\b)/i.test(l),
  );
  if (firstStepLine) {
    clues.push(`🧭 Ponto de partida (${firstStepLine})`);
  }

  // Se houver explicação conceitual, mascara a resposta direta caso seja curta
  const coreAnswer = stripHtmlKeepMath(
    extractQuizThesisLine(card.back || '', card.quiz_answer || ''),
  );
  const rawExplanation = unwrapAllClozeText(String(card.explanation || '')).trim();
  if (rawExplanation && rawExplanation.length > coreAnswer.length + 12) {
    let maskedExp = rawExplanation;
    if (coreAnswer.length >= 2 && coreAnswer.length <= 45) {
      const escaped = coreAnswer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      maskedExp = maskedExp.replace(new RegExp(escaped, 'gi'), '[ ... ]');
    }
    // Se a explicação era apenas "Título: resposta.", evita repetir se ficou vazia
    const colonPos = maskedExp.indexOf(':');
    const usefulPart =
      colonPos > 0 && colonPos < 50 ? maskedExp.slice(colonPos + 1).trim() : maskedExp;
    if (usefulPart && usefulPart !== '[ ... ].' && usefulPart !== '[ ... ]') {
      clues.push(`💡 Pista conceitual: ${usefulPart}`);
    }
  }

  // Pista estrutural segura para LaTeX (mostra o 1º bloco/token completo sem partir cifrões!)
  const safeTokens = mergeBrokenMathBlocks(splitPreservingMath(coreAnswer));
  if (safeTokens.length > 1) {
    const previewCount = Math.min(2, Math.ceil(safeTokens.length / 3));
    clues.push(
      `🔎 Início da resposta: ${safeTokens.slice(0, previewCount).join(' ')} … (${safeTokens.length} termos no total)`,
    );
  } else if (safeTokens.length === 1 && safeTokens[0]) {
    const single = safeTokens[0];
    if (/^\$.*\$$/.test(single)) {
      clues.push(
        `🔎 A resposta é uma expressão matemática curta (${stripLatexToPlainMath(single).length} caracteres). Observe sinais e índices!`,
      );
    } else {
      const prefixLen = Math.max(1, Math.min(4, Math.floor(single.length / 2)));
      clues.push(`🔎 Começa com "${single.slice(0, prefixLen)}…" (${single.length} letras).`);
    }
  }

  if (clues.length === 0) {
    return 'Compare com calma o sinal, a condição do enunciado e a relação principal do tópico!';
  }

  const idx = Math.min(Math.max(0, level - 1), clues.length - 1);
  return clues[idx];
}

function cleanQuizOptionText(str = '') {
  return unwrapAllClozeText(String(str ?? ''))
    .replace(/^(?:[•▪▸‣·]+\s*|-\s+)/, '')
    .trim();
}

function extractQuizAnswerSummary(back = '', distractors = [], quizAnswer = '') {
  const explicit = cleanQuizOptionText(quizAnswer);
  if (explicit) return explicit;

  const raw = unwrapAllClozeText(String(back ?? '')).trim();
  if (!raw) return '';
  const hasMultiLine = /<br\s*\/?>|\n/i.test(raw);
  if (!hasMultiLine) return cleanQuizOptionText(raw);

  // Se os distratores também forem multi-linha, mantém 100% igual (normalizando <br> simples para \n)
  if (
    Array.isArray(distractors) &&
    distractors.some((d) => /<br\s*\/?>|\n/i.test(unwrapAllClozeText(String(d || ''))))
  ) {
    return /<(?:table|ul|ol|div|svg|img|pre)\b/i.test(raw)
      ? raw
      : raw
          .split(/<br\s*\/?>|\n/gi)
          .map((l) => cleanQuizOptionText(l))
          .filter(Boolean)
          .join('\n');
  }

  // Extrai a síntese principal sem tópicos extras ("• ...") nem etapas ("1) ...") para não entregar pelo tamanho!
  return cleanQuizOptionText(extractQuizThesisLine(raw, ''));
}

function adjustCountNounPlural(tail = '', newNum = 1) {
  if (!tail) return tail;
  const isSingular = Math.abs(Number(newNum)) === 1;
  return tail.replace(/^(\s+)([A-Za-zÀ-ÿ]+)/, (full, sp, word) => {
    const lw = word.toLowerCase();
    if (isSingular) {
      if (lw === 'raízes' || lw === 'raizes') return `${sp}${word[0] === 'R' ? 'Raiz' : 'raiz'}`;
      if (lw.endsWith('ções')) return `${sp}${word.slice(0, -4)}ção`;
      if (lw.endsWith('sões')) return `${sp}${word.slice(0, -4)}são`;
      if (lw.endsWith('ais') && lw.length > 4) return `${sp}${word.slice(0, -2)}l`;
      if (
        lw.endsWith('s') &&
        !lw.endsWith('ss') &&
        !['simples', 'mais', 'menos', 'apenas', 'vezes'].includes(lw) &&
        lw.length > 3
      ) {
        if (lw === 'vezes') return `${sp}vez`;
        return `${sp}${word.slice(0, -1)}`;
      }
      return full;
    }
    // Plural (>= 2 ou 0)
    if (lw === 'vez') return `${sp}vezes`;
    if (lw === 'raiz') return `${sp}raízes`;
    if (lw.endsWith('ção')) return `${sp}${word.slice(0, -3)}ções`;
    if (lw.endsWith('são')) return `${sp}${word.slice(0, -3)}sões`;
    if (lw.endsWith('al') && lw.length > 3) return `${sp}${word.slice(0, -1)}is`;
    if (
      !lw.endsWith('s') &&
      !['de', 'em', 'por', 'com', 'para', 'ou', 'e', 'que', 'sem', 'ate', 'até'].includes(lw) &&
      lw.length >= 3
    ) {
      return `${sp}${word}s`;
    }
    return full;
  });
}

/**
 * Gera distratores 100% coerentes com a pergunta quando o cartão (ou variante "Outros valores")
 * não possui 3 distratores próprios válidos — perturbando números, frações, contagens ou operadores
 * dentro do MESMO molde sem jamais puxar fórmulas desconexas de outros tópicos!
 */
function synthesizeCoherentQuestionDistractors(correctOption = '', card = {}) {
  const out = [];
  const base = cleanQuizOptionText(correctOption);
  if (!base) return out;
  const front = unwrapAllClozeText(String(card?.front || '')).trim();
  const normBase = normalizeLooseToken(stripLatexToPlainMath(base));
  const seen = new Set([normBase]);

  const pushCandidate = (cand) => {
    const cleaned = cleanQuizOptionText(cand);
    if (!cleaned || cleaned.length < 1) return;
    const n = normalizeLooseToken(stripLatexToPlainMath(cleaned));
    if (!n || seen.has(n)) return;
    seen.add(n);
    out.push(cleaned);
  };

  // 1) Frações LaTeX (\frac{p}{q}) ou texto (p/q) -> gera armadilhas clássicas de numerador/denominador!
  const latexFracRegex = /\\frac\{(-?\d+)\}\{(-?\d+)\}/g;
  const latexMatches = [...base.matchAll(latexFracRegex)];
  if (latexMatches.length > 0) {
    const lastFrac = latexMatches[latexMatches.length - 1];
    const p = parseInt(lastFrac[1], 10);
    const q = parseInt(lastFrac[2], 10);
    const fStart = lastFrac.index;
    const fEnd = fStart + lastFrac[0].length;
    const replaceLastFrac = (np, nq) =>
      `${base.slice(0, fStart)}\\frac{${np}}{${nq}}${base.slice(fEnd)}`;

    if (Number.isFinite(p) && Number.isFinite(q) && q !== 0) {
      const altDen1 = q === 90 ? 99 : q === 99 ? 90 : q === 900 ? 990 : q === 9 ? 10 : q + 1;
      pushCandidate(replaceLastFrac(p, altDen1));
      // Se o enunciado tiver dígitos decimais (ex: 1,3\overline{4} -> 134), usa como armadilha sem subtrair!
      const frontDigits = front.replace(/[^0-9]/g, '');
      const rawInt = frontDigits.length >= 2 && frontDigits.length <= 4 ? parseInt(frontDigits, 10) : NaN;
      if (Number.isFinite(rawInt) && rawInt !== p && rawInt > 0) {
        pushCandidate(replaceLastFrac(rawInt, q));
      }
      pushCandidate(replaceLastFrac(p + (Math.abs(p) >= 10 ? 10 : 1), q));
      if (Math.abs(p) !== Math.abs(q) && p !== 0) {
        pushCandidate(replaceLastFrac(q, Math.abs(p)));
      }
      pushCandidate(replaceLastFrac(Math.max(1, p - 1), altDen1));
    }
  } else {
    const slashFrac = base.match(/(^|[^0-9])(-?\d+)\s*\/\s*(\d+)(?![0-9])/);
    if (slashFrac) {
      const p = parseInt(slashFrac[2], 10);
      const q = parseInt(slashFrac[3], 10);
      const fullIdx = slashFrac.index + slashFrac[1].length;
      const fullLen = slashFrac[0].length - slashFrac[1].length;
      const rep = (np, nq) => `${base.slice(0, fullIdx)}${np}/${nq}${base.slice(fullIdx + fullLen)}`;
      const altDen1 = q === 90 ? 99 : q === 99 ? 90 : q === 9 ? 10 : q + 1;
      pushCandidate(rep(p, altDen1));
      pushCandidate(rep(p + 1, q));
      if (Math.abs(p) !== Math.abs(q) && p !== 0) pushCandidate(rep(q, Math.abs(p)));
    }
  }

  // 2) Frases quantitativas / contagens numéricas (ex: "Anteperíodo de 1 algarismo e período de 1 algarismo")
  const isHistoricalYearContext = /\b(?:crise|guerra|revolu[çc][ãa]o|s[ée]culo|imp[ée]rio|tratado|constitui[çc][ãa]o|ditadura|era)\b/i.test(
    `${front} ${base}`,
  );
  const numMatches = [...base.matchAll(/\b(\d+(?:[.,]\d+)?)\b/g)].filter((m) => {
    const val = parseFloat(m[1].replace(',', '.'));
    if (isHistoricalYearContext && val >= 1400 && val <= 2099) return false;
    // Ignora números colados dentro de comandos LaTeX como \sqrt[n]{x^2} se não forem valores isolados
    const prevChar = m.index > 0 ? base[m.index - 1] : '';
    if (prevChar === '^' || prevChar === '_') return false;
    return true;
  });

  const replaceAtMatch = (str, matchObj, newValStr) => {
    const idx = matchObj.index;
    const len = matchObj[0].length;
    const before = str.slice(0, idx);
    const after = adjustCountNounPlural(str.slice(idx + len), parseFloat(newValStr.replace(',', '.')));
    return `${before}${newValStr}${after}`;
  };

  if (numMatches.length >= 2 && out.length < 3) {
    const m0 = numMatches[0];
    const m1 = numMatches[1];
    const v0 = parseFloat(m0[1].replace(',', '.'));
    const v1 = parseFloat(m1[1].replace(',', '.'));
    if (Number.isInteger(v0) && Number.isInteger(v1)) {
      const alt0 = v0 === 1 ? 2 : v0 === 0 ? 1 : v0 + 1;
      const alt1 = v1 === 1 ? 2 : v1 === 0 ? 1 : v1 + 1;
      pushCandidate(replaceAtMatch(base, m0, String(alt0)));
      pushCandidate(replaceAtMatch(base, m1, String(alt1)));
      // Perturba ambos simultaneamente (de trás para frente para preservar índices!)
      const stepBack = replaceAtMatch(base, m1, String(alt1));
      pushCandidate(replaceAtMatch(stepBack, m0, String(v0 === 0 ? 2 : Math.max(0, v0 - 1))));
      if (/anteper[íi]odo/i.test(base)) {
        pushCandidate('Decimal exato (sem período infinito)');
      }
    }
  } else if (numMatches.length === 1 && out.length < 3) {
    const m0 = numMatches[0];
    const rawNum = m0[1];
    const hasComma = rawNum.includes(',');
    const v = parseFloat(rawNum.replace(',', '.'));
    if (Number.isFinite(v)) {
      const fmt = (num) => (hasComma ? String(num).replace('.', ',') : String(num));
      const deltas =
        v === 0
          ? [1, 2, -1]
          : v === 1
            ? [2, 0, 3]
            : Number.isInteger(v)
              ? [v * 2, Math.max(0, v - (v >= 10 ? Math.round(v * 0.2) || 1 : 1)), v + (v >= 10 ? 10 : 1)]
              : [Number((v * 2).toFixed(2)), Number((v / 2).toFixed(2)), Number((v + 1).toFixed(2))];
      for (const altVal of deltas) {
        pushCandidate(replaceAtMatch(base, m0, fmt(altVal)));
      }
    }
  }

  // 3) Regras algébricas / sinais / desigualdades / expoentes
  if (out.length < 3) {
    if (/\ba\^\{\s*m\s*\+\s*n\s*\}/.test(base)) {
      pushCandidate(base.replace(/a\^\{\s*m\s*\+\s*n\s*\}/, 'a^{m \\cdot n}'));
      pushCandidate(base.replace(/a\^\{\s*m\s*\+\s*n\s*\}/, 'a^{m - n}'));
      pushCandidate(base.replace(/a\^\{\s*m\s*\+\s*n\s*\}/, '(2a)^{m + n}'));
    } else if (/\ba\^\{\s*m\s*-\s*n\s*\}/.test(base)) {
      pushCandidate(base.replace(/a\^\{\s*m\s*-\s*n\s*\}/, 'a^{m + n}'));
      pushCandidate(base.replace(/a\^\{\s*m\s*-\s*n\s*\}/, 'a^{m / n}'));
      pushCandidate(base.replace(/a\^\{\s*m\s*-\s*n\s*\}/, 'a^{n - m}'));
    }
    if (/sem\s+m[óo]dulo/i.test(base)) {
      pushCandidate(base.replace(/sem\s+m[óo]dulo/i, 'com módulo $|x|$ obrigatório'));
      pushCandidate(base.replace(/=\s*x\b/, '= |x|').replace(/sem\s+m[óo]dulo/i, 'apenas para $x \\ge 0$'));
    } else if (/\|x\|/.test(base)) {
      pushCandidate(base.replace(/\|x\|/g, 'x'));
      pushCandidate(base.replace(/\|x\|/g, '-x'));
    }
    if (/[<>]/.test(base) && !/<br/i.test(base)) {
      pushCandidate(base.replace(/>/g, '__GT__').replace(/</g, '>').replace(/__GT__/g, '<'));
      pushCandidate(base.replace(/[<>]=?/g, '='));
    }
  }

  // 4) Tópico específico de dízimas / decimais quando puramente classificatório
  if (out.length < 3 && /(?:d[íi]zima|anteper[íi]odo|geratriz|per[íi]od[oa])/i.test(`${front} ${base}`)) {
    pushCandidate('Decimal exato (divisão finita sem algarismos repetidos)');
    pushCandidate('Dízima periódica simples (período começa logo após a vírgula)');
    pushCandidate('Dízima periódica composta (possui anteperíodo antes do período)');
  }

  return out.slice(0, 4);
}

/**
 * Verifica se uma resposta de cartão-irmão do mesmo sub-baralho é estruturalmente e semanticamente
 * compatível como distrator da pergunta atual — impedindo misturar fórmulas/equações em perguntas em prosa
 * ou usar resultados de outros números/cálculos em exercícios específicos!
 */
function isCoherentSiblingDistractor(sib = '', correctOption = '', card = {}) {
  const cleanSib = cleanQuizOptionText(sib);
  if (!cleanSib || cleanSib.length < 4) return false;
  if (/[•▪▸‣]/.test(cleanSib)) return false;

  const front = unwrapAllClozeText(String(card?.front || '')).trim();
  const isHistoricalYear = /\b(?:1[4-9]\d{2}|20\d{2})\b/.test(front) &&
    /\b(?:crise|guerra|revolu[çc][ãa]o|s[ée]culo|imp[ée]rio|era|hist[óo]ria|brasil|mundo)\b/i.test(
      `${front} ${correctOption}`,
    );

  // Se a pergunta traz um número/fração/expressão específica para calcular ou analisar (ex: "de \frac{1}{6}", "de 1,344..."),
  // a resposta de OUTRO cartão refere-se a outro número e seria incoerente!
  const frontHasSpecificMathTarget =
    !isHistoricalYear &&
    (/\\frac|\\sqrt|\\overline|\d+[.,]\d+|\b\d+\s*\/\s*\d+/.test(front) ||
      (/\b(?:quantos|qual\s+o\s+valor|calcule|determine|resolva|geratriz\s+de)\b/i.test(front) &&
        /\d/.test(front)));
  if (frontHasSpecificMathTarget) return false;

  // Compatibilidade estrita de formato: prosa vs expressão matemática / equação!
  const hasMathSyntax = (s) => /[$\\]|(?:\b[a-z]\s*\^\s*[0-9a-z{])|(?:\b[0-9a-z]+\s*=\s*[0-9a-z\\])/i.test(s);
  const correctHasMath = hasMathSyntax(correctOption);
  const sibHasMath = hasMathSyntax(cleanSib);
  if (correctHasMath !== sibHasMath) return false;

  const correctHasEq = /=/.test(correctOption);
  const sibHasEq = /=/.test(cleanSib);
  if (!correctHasEq && sibHasEq) return false;

  return true;
}

/**
 * Monta as 4 alternativas de Múltipla Escolha garantindo coerência total com o enunciado E paridade visual:
 * 1) Preserva sempre os distratores próprios e coerentes do cartão (rejeitando apenas placeholders e caricaturas absurdas);
 * 2) Quando faltam distratores (ou em variantes "Outros valores"), sintetiza alternativas coerentes do MESMO molde/cálculo;
 * 3) Só recorre a cartões-irmãos do mesmo sub-baralho em questões conceituais em prosa e quando o formato é 100% compatível!
 */
function buildBalancedQuizSet(card = {}, siblingCandidates = []) {
  let correctOption = extractQuizAnswerSummary(
    card?.back || '',
    card?.distractors || [],
    card?.quiz_answer || '',
  );
  const normCorrect = normalizeLooseToken(stripLatexToPlainMath(correctOption));
  const seenNorm = new Set([normCorrect]);

  const domainWords = new Set(
    normalizeLooseToken(
      stripLatexToPlainMath(`${card?.front || ''} ${correctOption}`),
    )
      .split(/\s+/)
      .filter((w) => w.length >= 5 && !PT_STOPWORDS.has(w)),
  );

  const caricatureRegex =
    /(?:imp[eé]rio\s+romano|roma\s+antiga|idade\s+da\s+pedra|dinossauros|apenas\s+um\s+investidor|uma\s+[úu]nica\s+pessoa\s+no\s+mundo|proibia\s+qualquer\s+pensamento|rejeitava\s+todo\s+debate|opini[oõ]es\s+id[eê]nticas)/i;
  const placeholderRegex =
    /^(?:alternativa\s+(?:incorreta|complementar|errada)\s*#?\d*|nenhuma\s+das\s+op[çc][õo]es|nada)$/i;

  const targetLen = correctOption.length;

  const filterCardDistractorList = (list = []) =>
    (Array.isArray(list) ? list : [])
      .map((d) => cleanQuizOptionText(d))
      .filter((d) => {
        if (!d) return false;
        if (placeholderRegex.test(d) || caricatureRegex.test(d)) return false;
        const n = normalizeLooseToken(stripLatexToPlainMath(d));
        if (!n || seenNorm.has(n)) return false;
        seenNorm.add(n);
        return true;
      });

  const rawDistractors = filterCardDistractorList(card?.distractors);
  const parentVariantDistractors = filterCardDistractorList(card?._parentDistractors);

  const cleanSiblings = (Array.isArray(siblingCandidates) ? siblingCandidates : [])
    .map((s) => cleanQuizOptionText(s))
    .filter((s) => {
      if (!isCoherentSiblingDistractor(s, correctOption, card)) return false;
      const n = normalizeLooseToken(stripLatexToPlainMath(s));
      if (!n || n === normCorrect) return false;
      return true;
    });

  const lengthMatchedSiblings = cleanSiblings
    .filter((s) => targetLen < 42 || (s.length >= targetLen * 0.52 && s.length <= targetLen * 1.75))
    .sort((a, b) => Math.abs(a.length - targetLen) - Math.abs(b.length - targetLen));

  const finalDistractors = [];
  const usedSet = new Set([normCorrect]);

  const tryPush = (cand) => {
    if (!cand || finalDistractors.length >= 3) return false;
    const n = normalizeLooseToken(stripLatexToPlainMath(cand));
    if (!n || usedSet.has(n)) return false;
    usedSet.add(n);
    finalDistractors.push(cand);
    return true;
  };

  // PASSO 1: Aproveita primeiro os distratores próprios do cartão!
  // Só substitui por irmão conceitual se a resposta correta for um parágrafo longo (>= 95 chars, ex: História)
  // E o distrator for minúsculo (< 36% do tamanho) E sem nenhum vocabulário específico do tema!
  for (const d of rawDistractors) {
    const dWords = normalizeLooseToken(stripLatexToPlainMath(d)).split(/\s+/);
    const hasDomainOverlap =
      /\d|[$\\]/.test(d) || dWords.some((w) => w.length >= 5 && domainWords.has(w));
    const isExtremeParagraphGiveaway =
      targetLen >= 95 &&
      d.length < targetLen * 0.36 &&
      !hasDomainOverlap &&
      lengthMatchedSiblings.length >= 2;
    if (!isExtremeParagraphGiveaway) {
      tryPush(d);
    }
    if (finalDistractors.length >= 3) break;
  }

  // PASSO 2: Sintetiza distratores 100% coerentes com a própria pergunta/fórmula/contagem!
  if (finalDistractors.length < 3) {
    const synthesized = synthesizeCoherentQuestionDistractors(correctOption, card);
    for (const syn of synthesized) {
      tryPush(syn);
      if (finalDistractors.length >= 3) break;
    }
  }

  // PASSO 3: Em variantes ("Outros valores"), aproveita distratores não-colidentes do cartão-pai
  if (finalDistractors.length < 3) {
    for (const pd of parentVariantDistractors) {
      tryPush(pd);
      if (finalDistractors.length >= 3) break;
    }
  }

  // PASSO 4: Em questões conceituais em prosa, completa com irmãos compatíveis do mesmo sub-baralho
  if (finalDistractors.length < 3) {
    for (const sib of lengthMatchedSiblings) {
      tryPush(sib);
      if (finalDistractors.length >= 3) break;
    }
  }

  // PASSO 5: Se ainda faltarem opções, recupera distratores originais restantes ou irmãos compatíveis
  if (finalDistractors.length < 3) {
    for (const d of rawDistractors) {
      tryPush(d);
      if (finalDistractors.length >= 3) break;
    }
  }
  if (finalDistractors.length < 3) {
    for (const sib of cleanSiblings) {
      tryPush(sib);
      if (finalDistractors.length >= 3) break;
    }
  }

  // Proteção final anti-entrega por tamanho: se a opção correta ainda tem mais que o dobro (2.2x)
  // da média dos distratores em texto corrido (sem LaTeX), enxuga para a oração nuclear!
  if (finalDistractors.length > 0 && correctOption.length >= 92 && !/[$\\^_=<>]/.test(correctOption)) {
    const avgDistLen =
      finalDistractors.reduce((acc, d) => acc + d.length, 0) / finalDistractors.length;
    if (correctOption.length > avgDistLen * 2.2) {
      const firstSentence = correctOption.split(/(?<=[.!?;])\s+/)[0] || correctOption;
      if (firstSentence.length <= avgDistLen * 2.2 && firstSentence.length >= 18) {
        correctOption = firstSentence;
      } else {
        const condensed = correctOption
          .replace(
            /^.*?\b(?:ocorreu|surgiu|aconteceu|deu-se|resultou)\s+(?:em\s+um\s+contexto\s+de|a\s+partir\s+de|devido\s+a|por\s+causa\s+de)\s+/i,
            '',
          )
          .trim();
        if (condensed.length >= 22 && condensed.length < correctOption.length * 0.82) {
          correctOption = condensed.charAt(0).toUpperCase() + condensed.slice(1);
        }
      }
    }
  }

  return {
    correctOption,
    distractors: finalDistractors.slice(0, 3),
  };
}

/**
 * Detecta quando uma `cloze_sentence` salva é apenas um rótulo truncado sem enunciado
 * (ex: `"Questão: anteperíodo e período: {{c1::Anteperíodo}}"` em image-50.png) ou arrancou
 * apenas 1 palavra sem números de uma resposta quantitativa/matemática.
 */
function isBrokenOrStaleClozeSentence(rawSentence = '', card = {}) {
  const s = String(rawSentence || '').trim();
  if (!s) return true;
  if (!/\{\{c\d+::[\s\S]+?\}\}/.test(s) && !/_{3,}/.test(s)) return true;

  const parsed = parseClozeSegments(s);
  const activeSeg = parsed.find((seg) => seg.type === 'cloze');
  const target = String(activeSeg?.answer || card?.cloze_target || '').trim();
  const visibleOutside = parsed
    .filter((seg) => seg.type === 'text')
    .map((seg) => seg.value || '')
    .join(' ')
    .replace(/[:\s\-–—]+$/g, '')
    .replace(/^[:\s\-–—]+/g, '')
    .trim();

  if (!visibleOutside || !target) return true;

  const normVisible = normalizeLooseToken(stripLatexToPlainMath(visibleOutside));
  const normTitle = normalizeLooseToken(stripLatexToPlainMath(card?.title || ''));
  const normFront = normalizeLooseToken(stripLatexToPlainMath(card?.front || ''));

  // Caso 1: O texto fora da lacuna é apenas o título do cartão (ex: "Questão: anteperíodo e período")!
  if (normTitle && normVisible === normTitle && normFront && normVisible !== normFront) {
    return true;
  }

  // Caso 2: Começa com "Questão:", "Exercício:", "Prática:", "Conceito:" curto sem conter os dados da pergunta!
  if (
    /^(?:quest[aã]o|exerc[ií]cio|pr[aá]tica|desafio|exemplo|conceito|s[ií]ntese|tópico|topico)\s*:/i.test(
      visibleOutside,
    ) &&
    visibleOutside.length < 48 &&
    normFront &&
    !normVisible.includes(normFront)
  ) {
    return true;
  }

  // Caso 3: Resposta do cartão é numérica/quantitativa/fórmula, mas a lacuna arrancou só 1 palavra solta sem os números!
  const thesis = stripHtmlKeepMath(
    extractQuizThesisLine(card?.back || '', card?.quiz_answer || ''),
  ).trim();
  if (
    thesis &&
    /\d|[$\\]/.test(thesis) &&
    !/\d|[$\\]/.test(target) &&
    !/\s/.test(target) &&
    thesis.length <= 72
  ) {
    return true;
  }

  return false;
}

/**
 * Constrói uma frase de lacuna (`cloze`) coerente e completa quando o cartão não possui
 * `cloze_sentence` própria (ou quando a salva era um rótulo quebrado).
 * Nota: O enunciado completo (`card.front`) é sempre exibido acima no cabeçalho do modo Cloze!
 */
function buildSmartClozeFallback(card = {}) {
  const thesis = stripHtmlKeepMath(
    extractQuizThesisLine(card?.back || '', card?.quiz_answer || ''),
  ).trim();
  const cleanFront = unwrapAllClozeText(String(card?.front || '')).trim();

  if (!thesis) {
    return {
      sentence: `${cleanFront || 'Resposta'}: {{c1::conceito}}`,
      target: 'conceito',
    };
  }

  // Em cartões matemáticos, quantitativos ou de resposta curta/média (<= 68 chars),
  // a lacuna deve pedir a resposta concisa COMPLETA (nunca arrancar só "Anteperíodo" sem os números!).
  const isQuantitativeOrFormula = /\d|[$\\=<>^]/.test(thesis) || /\d|\\frac|\\sqrt|\\overline/.test(cleanFront);
  if (thesis.length <= 68 || isQuantitativeOrFormula) {
    return {
      sentence: `Resposta: {{c1::${thesis}}}`,
      target: thesis,
    };
  }

  // Em explicações conceituais longas em prosa (> 68 chars), oculta um termo-chave significativo dentro da frase-síntese!
  const words = thesis.match(/[A-Za-zÀ-ÿ0-9]{5,}/g) || [];
  const bestWord =
    words.find((w) => !PT_STOPWORDS.has(normalizeLooseToken(w)) && w.length >= 6) ||
    words.find((w) => !PT_STOPWORDS.has(normalizeLooseToken(w))) ||
    words[0];

  if (bestWord) {
    const idx = thesis.indexOf(bestWord);
    if (idx !== -1) {
      const clozeThesis = `${thesis.slice(0, idx)}{{c1::${bestWord}}}${thesis.slice(idx + bestWord.length)}`;
      return {
        sentence: clozeThesis,
        target: bestWord,
      };
    }
  }

  return {
    sentence: `Resposta: {{c1::${thesis}}}`,
    target: thesis,
  };
}

const PT_SYNONYM_GROUPS = [
  ['@prod', ['produz', 'produzir', 'producao', 'produzem', 'gera', 'gerar', 'geracao', 'geram', 'sintetiza', 'sintetizar', 'sintese', 'fabrica', 'fabricar', 'forma', 'formar', 'fornece', 'fornecer', 'libera', 'liberar']],
  ['@sub', ['subtrai', 'subtrair', 'subtracao', 'subtraindo', 'menos', 'diferenca', 'tira', 'tirar', 'tirando', 'desconta', 'descontar']],
  ['@soma', ['soma', 'somar', 'somando', 'adicao', 'adicionar', 'mais', 'acrescenta', 'junta']],
  ['@mult', ['multiplica', 'multiplicar', 'multiplicacao', 'vezes', 'produto']],
  ['@div', ['divide', 'dividir', 'dividido', 'divisao', 'sobre', 'razao', 'quociente', 'denominador', 'fracao', 'baixo']],
  ['@num', ['numerador', 'cima']],
  ['@todo', ['completo', 'inteiro', 'todo', 'total', 'tudo']],
  ['@per', ['periodo', 'periodico', 'periodica', 'repete', 'repeticao', 'repetem', 'infinito']],
  ['@ant', ['anteperiodo', 'antiperiodo', 'intruso']],
  ['@aum', ['aumenta', 'aumentar', 'aumento', 'eleva', 'elevar', 'cresce', 'crescimento', 'sobe', 'subida', 'maior', 'amplia', 'ampliacao', 'expande', 'expansao', 'alta']],
  ['@red', ['diminui', 'diminuir', 'reducao', 'reduz', 'reduzir', 'cai', 'queda', 'menor', 'retracao', 'encolhe', 'baixa', 'despenca', 'despencou', 'recuo']],
  ['@falencia', ['falencia', 'falencias', 'faliram', 'faliu', 'falir', 'quebra', 'quebraram', 'quebrou', 'colapso', 'ruina']],
  ['@credito', ['credito', 'emprestimo', 'emprestimos', 'financiamento', 'liquidez']],
  ['@desemp', ['desemprego', 'desempregados', 'demissao', 'demissoes']],
  ['@atp', ['atp', 'energia', 'adenosina', 'energetica', 'energetico']],
  ['@aer', ['aerobica', 'aerobico', 'oxigenio']],
  ['@igual', ['igual', 'iguais', 'mesmo', 'mesma', 'equivalente', 'constante', 'mantem', 'permanece', 'conserva']],
  ['@dif', ['diferente', 'diferentes', 'distinto', 'distinta', 'distintos', 'distintas', 'varia', 'muda', 'altera']],
  ['@pos', ['positivo', 'positiva', 'positivos', 'positivas']],
  ['@neg', ['negativo', 'negativa', 'negativos', 'negativas']],
];

const PT_SYNONYM_MAP = (() => {
  const m = new Map();
  for (const [canon, list] of PT_SYNONYM_GROUPS) {
    for (const w of list) m.set(w, canon);
  }
  return m;
})();

/**
 * Converte expressões compostas equivalentes antes da análise de radicais/negação
 * (ex: "parte que não se repete" -> "anteperiodo", "sem módulo" -> "semmodulo", "noves" -> "9").
 */
function normalizeDomainPhrases(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\|([a-z0-9]+)\|/gi, 'commodulo $1')
    .replace(/\b(?:parte\s+que\s+|algarismos?\s+que\s+|o\s+que\s+)?nao\s+(?:se\s+)?repetem?\b/g, ' anteperiodo ')
    .replace(/\b(?:parte\s+que\s+|algarismos?\s+que\s+|o\s+que\s+)(?:se\s+)?repetem?\b/g, ' periodo ')
    .replace(/\bsem\s+modulo\b/g, ' semmodulo ')
    .replace(/\b(?:com\s+modulo|modulo\s+de)\b/g, ' commodulo ')
    .replace(/\b(?:diferente\s+de\s+zero|nao\s+nul[oa]s?|nao\s+zero)\b/g, ' naonulo ')
    .replace(/\bmaior\s+que\s+zero\b/g, ' positivo ')
    .replace(/\bmenor\s+que\s+zero\b/g, ' negativo ')
    .replace(/\bsem\s+emprego\b/g, ' desemprego ')
    .replace(/\b(?:sem\s+credito|falta\s+de\s+credito|secou\s+o\s+credito)\b/g, ' faltacredito credito ')
    .replace(/\bnoves\b/g, ' 9 ')
    .replace(/\bzeros\b/g, ' 0 ');
}

function normalizePtNumberWords(raw = '', treatCountOne = false) {
  let s = normalizeDomainPhrases(stripLatexToPlainMath(raw));
  const mapAlways = [
    [/\b(?:zero|nenhum|nenhuma)\b/g, '0'],
    [/\b(?:dois|duas)\b/g, '2'],
    [/\btres\b/g, '3'],
    [/\bquatro\b/g, '4'],
    [/\bcinco\b/g, '5'],
    [/\bseis\b/g, '6'],
    [/\bsete\b/g, '7'],
    [/\boito\b/g, '8'],
    [/\bnove\b/g, '9'],
    [/\bdez\b/g, '10'],
    [/\bonze\b/g, '11'],
    [/\bdoze\b/g, '12'],
    [/\bquinze\b/g, '15'],
    [/\bvinte\b/g, '20'],
    [/\btrinta\b/g, '30'],
    [/\bcinquenta\b/g, '50'],
    [/\bcem\b/g, '100'],
    [/\bmil\b/g, '1000'],
  ];
  for (const [re, val] of mapAlways) {
    s = s.replace(re, val);
  }
  // Nunca converte "um" antes de dígito ("um 9 e um 0" -> mantém 9 e 0, sem virar "1 9"!)
  if (treatCountOne) {
    s = s.replace(
      /\b(?:um|uma)(?!\s+\d)(?=\s*(?:$|[,;.]|\be\b|\bno\b|\bna\b|\bde\b|\bpara\b|\bcada\b|\balgarismo|\bcasa|\braiz|\bsoluc|\bvez|\belemento))/g,
      '1',
    );
  }
  return s;
}

function stemPtConcept(rawWord = '') {
  const w = normalizeLooseToken(rawWord);
  if (!w) return '';
  if (PT_SYNONYM_MAP.has(w)) return PT_SYNONYM_MAP.get(w);
  let s = w
    .replace(/coes$/, 'cao')
    .replace(/mente$/, '')
    .replace(/amentos?$/, 'ar')
    .replace(/imentos?$/, 'ir')
    .replace(/idades?$/, 'id')
    .replace(/(?:ando|endo|indo|aram|eram|iram|ados?|idos?)$/, '');
  if (PT_SYNONYM_MAP.has(s)) return PT_SYNONYM_MAP.get(s);
  if (s.length >= 6) {
    s = s.replace(/(?:es|os|as|s|a|o)$/, '');
  } else if (s.length === 5) {
    s = s.replace(/s$/, '');
  }
  if (PT_SYNONYM_MAP.has(s)) return PT_SYNONYM_MAP.get(s);
  return s.length >= 5 ? s.slice(0, 6) : s;
}

function stripBalancedOuterParens(s = '') {
  let out = String(s || '').trim();
  while (out.startsWith('(') && out.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < out.length; i++) {
      if (out[i] === '(') depth += 1;
      else if (out[i] === ')') depth -= 1;
      if (depth === 0 && i < out.length - 1) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll) break;
    out = out.slice(1, -1).trim();
  }
  return out;
}

function wrapFracOperand(part = '') {
  const p = stripBalancedOuterParens(part);
  if (!p) return '0';
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (depth === 0 && i > 0 && (ch === '+' || ch === '-' || ch === '*' || ch === '/')) {
      return `(${p})`;
    }
  }
  return p;
}

/**
 * Converte expressões matemáticas LaTeX ou escritas por extenso ("121 sobre 90", "R$ 1.200,50", "\frac{134-13}{90}")
 * em uma forma algébrica canônica comparável.
 */
function canonicalizeMathString(raw = '') {
  let s = stripHtmlKeepMath(unwrapAllClozeText(String(raw ?? '')))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (!s) return '';

  // Remove símbolo monetário preservando números brasileiros (ex: R$ 1.200,50 -> 1200.50)
  s = s.replace(/\b(?:r|us)\s*\\?\$\s*/gi, '');
  s = s.replace(/(\d)\.(\d{3})(?=(?:\.\d{3})*(?:,\d+|\b))/g, '$1$2');

  // Converte \frac{A}{B}, \dfrac{A}{B}, \tfrac{A}{B} preservando parênteses quando necessário
  for (let pass = 0; pass < 3; pass++) {
    const next = s.replace(
      /\\(?:[dt]?frac)\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g,
      (_, a, b) => `${wrapFracOperand(a)}/${wrapFracOperand(b)}`,
    );
    if (next === s) break;
    s = next;
  }

  s = s
    .replace(/\\\$/g, '')
    .replace(/\$\$|\$/g, '')
    .replace(/\\\(|\\\)|\\\[|\\\]/g, '')
    .replace(/\\(?:vec|hat|bar|overline|underline|text|mathrm|mathbf|mathit)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\sqrt\s*\{([^{}]*)\}/g, 'sqrt($1)')
    .replace(/\braiz\s+(?:quadrada\s+)?de\s*\(?([a-z0-9_.+\-*/]+)\)?/gi, 'sqrt($1)')
    .replace(/\\pm\b|\+-|-\+|\bmais\s+ou\s+menos\b/gi, '±')
    .replace(/\\neq\b|≠|\bdiferente(?:\s+de)?\b/gi, '!=')
    .replace(/\\leq\b|\\le\b|≤|\bmenor\s+ou\s+igual(?:\s+a)?\b/gi, '<=')
    .replace(/\\geq\b|\\ge\b|≥|\bmaior\s+ou\s+igual(?:\s+a)?\b/gi, '>=')
    .replace(/\\times\b|\\cdot\b|×|·|\bvezes\b/gi, '*')
    .replace(/÷|\bdividido\s+por\b|\bsobre\b/gi, '/')
    .replace(/\\Delta\b|Δ/g, 'delta')
    .replace(/\\pi\b|π/g, 'pi')
    .replace(/\\infty\b|∞|\binfinito\b/gi, 'inf')
    .replace(/\\([%&#_])/g, '$1')
    .replace(/\\([a-zA-Z]+)/g, '$1')
    .replace(/[{}]/g, '')
    // Vírgula decimal entre dígitos (ex: 1,34 -> 1.34)
    .replace(/(\d),(\d)/g, '$1.$2')
    // Simplifica (121)/(90) -> 121/90
    .replace(/\(([a-zA-Z0-9_.]+)\)/g, '$1')
    .toLowerCase()
    .replace(/\s*([+\-*/^=<>!,±])\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/[.;]+$/g, '')
    .trim();

  return stripBalancedOuterParens(s);
}

/**
 * Avaliador aritmético determinístico (sem eval) para verificar equivalência numérica/fracionária
 * exata (ex.: `121/90` === `(134 - 13)/90`, `0,5` === `1/2` === `50%`).
 */
function tryEvalSafeArithmetic(raw = '') {
  let expr = canonicalizeMathString(raw);
  if (!expr || expr.length > 64) return null;
  // Remove unidades finais simples caso seja apenas número + % (mantendo % como /100)
  expr = expr.replace(/\s+/g, '');
  if (!/\d/.test(expr)) return null;
  // Só avalia se contiver exclusivamente dígitos, operadores aritméticos e sqrt(...)
  const strippedCheck = expr.replace(/sqrt/g, '');
  if (/[^0-9.+\-*/^()%]/i.test(strippedCheck)) return null;

  let pos = 0;
  function peek() {
    return expr[pos] || '';
  }
  function parseExpr() {
    let val = parseTerm();
    if (val === null) return null;
    while (peek() === '+' || peek() === '-') {
      const op = expr[pos++];
      const rhs = parseTerm();
      if (rhs === null) return null;
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  }
  function parseTerm() {
    let val = parsePower();
    if (val === null) return null;
    while (peek() === '*' || peek() === '/') {
      const op = expr[pos++];
      const rhs = parsePower();
      if (rhs === null) return null;
      if (op === '/' && Math.abs(rhs) < 1e-15) return null;
      val = op === '*' ? val * rhs : val / rhs;
    }
    return val;
  }
  function parsePower() {
    let base = parseUnary();
    if (base === null) return null;
    if (peek() === '^') {
      pos += 1;
      const exp = parsePower();
      if (exp === null || Math.abs(exp) > 100) return null;
      base = Math.pow(base, exp);
    }
    while (peek() === '%') {
      pos += 1;
      base /= 100;
    }
    return base;
  }
  function parseUnary() {
    if (peek() === '+') {
      pos += 1;
      return parseUnary();
    }
    if (peek() === '-') {
      pos += 1;
      const v = parseUnary();
      return v === null ? null : -v;
    }
    return parseAtom();
  }
  function parseAtom() {
    if (expr.startsWith('sqrt(', pos)) {
      pos += 5;
      const inner = parseExpr();
      if (inner === null || inner < 0 || peek() !== ')') return null;
      pos += 1;
      return Math.sqrt(inner);
    }
    if (peek() === '(') {
      pos += 1;
      const inner = parseExpr();
      if (inner === null || peek() !== ')') return null;
      pos += 1;
      return inner;
    }
    const start = pos;
    let dots = 0;
    while (pos < expr.length && ((expr[pos] >= '0' && expr[pos] <= '9') || expr[pos] === '.')) {
      if (expr[pos] === '.') dots += 1;
      pos += 1;
    }
    if (pos === start || dots > 1) return null;
    const num = Number(expr.slice(start, pos));
    return Number.isFinite(num) ? num : null;
  }

  const out = parseExpr();
  if (out === null || pos !== expr.length || !Number.isFinite(out)) return null;
  return out;
}

function splitEquationSegments(raw = '') {
  const s = stripHtmlKeepMath(unwrapAllClozeText(String(raw ?? '')))
    .replace(/\\(?:implies|Rightarrow|Longleftrightarrow|leftrightarrow|rightarrow|to)\b|⇒|⇔|->|⟶/g, '=')
    .trim();
  if (!s.includes('=') || /[<>!]/.test(s)) return [];
  // Evita quebrar comparações `<=`, `>=`, `!=`
  return s
    .split(/(?<![<>!])=(?!=)/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function isLoneVariableSymbol(seg = '') {
  const c = canonicalizeMathString(seg);
  return /^[a-z_][a-z0-9_]*(?:\([a-z0-9_,]+\))?$/i.test(c) && !/\d/.test(c);
}

/**
 * Avalia respostas digitadas (`typing`) combinando:
 * 1) Escudo anti-distrator (nunca aceita uma alternativa sabidamente incorreta)
 * 2) Equivalência algébrica, resultado final após `=` e equivalência numérica/fracionária (ex.: `121/90` === `\frac{134 - 13}{90} = \frac{121}{90}`)
 * 3) Similaridade textual flexível contra `quiz_answer`, `cloze_target`, `match_right`, tese e núcleo
 * 4) Domínio semântico por radicais e sinônimos (aceita paráfrases corretas em qualquer tamanho de resposta)
 */
function hasConceptPolarityConflict(typed = '', reference = '') {
  const normT = normalizeDomainPhrases(stripLatexToPlainMath(typed));
  const normR = normalizeDomainPhrases(stripLatexToPlainMath(reference));

  // Oposições diretas de domínio ("sem módulo" vs "com módulo", "positivo" vs "negativo")
  if (
    (normT.includes('commodulo') && normR.includes('semmodulo') && !normR.includes('commodulo')) ||
    (normT.includes('semmodulo') && normR.includes('commodulo') && !normR.includes('semmodulo'))
  ) {
    return true;
  }

  const extractNegatedAndPosStems = (txt) => {
    const neg = new Set();
    const all = new Set();
    const tokens = txt.match(/[a-z0-9]+/g) || [];
    const negWords = new Set(['nao', 'nunca', 'jamais', 'inexiste', 'impossivel', 'nenhum', 'nenhuma', 'sem']);
    for (let i = 0; i < tokens.length; i++) {
      const w = tokens[i];
      if (negWords.has(w)) {
        // Marca os próximos 1–2 termos conceituais após o marcador negativo
        for (let j = i + 1; j <= Math.min(tokens.length - 1, i + 2); j++) {
          const nw = tokens[j];
          if (PT_STOPWORDS.has(nw) && !PT_SYNONYM_MAP.has(nw)) continue;
          const st = stemPtConcept(nw);
          if (st && st.length >= 2) neg.add(st);
          break;
        }
        continue;
      }
      if (!PT_STOPWORDS.has(w) || PT_SYNONYM_MAP.has(w)) {
        const st = stemPtConcept(w);
        if (st && st.length >= 2) all.add(st);
      }
    }
    return { neg, pos: new Set([...all].filter((x) => !neg.has(x))) };
  };

  const tInfo = extractNegatedAndPosStems(normT);
  const rInfo = extractNegatedAndPosStems(normR);

  // Se o aluno negou diretamente um conceito ("não produz") que na referência é afirmativo ("produz")
  for (const ns of tInfo.neg) {
    if (rInfo.pos.has(ns) && !rInfo.neg.has(ns)) return true;
  }
  // Se a referência inteira nega um conceito central ("Não possui raízes") e o aluno o afirma ("possui raízes")
  if (/^\s*(?:nao|nunca|jamais|inexiste|nenhum|nenhuma|sem)\b/.test(normR)) {
    for (const rNeg of rInfo.neg) {
      if (tInfo.pos.has(rNeg) && !tInfo.neg.has(rNeg)) return true;
    }
  }
  return false;
}

function evaluateSmartTypingRecall(typed = '', card = {}, similarityFn = null) {
  const cleanTyped = String(typed || '').trim();
  if (!cleanTyped) {
    return { correct: false, accuracy: 0, almostNote: '' };
  }

  const thesis = extractQuizThesisLine(card?.back || '', card?.quiz_answer || '');
  const core = extractCoreAnswerOnly(card?.back || '');
  const firstBackLine = stripHtmlKeepMath(
    unwrapAllClozeText(String(card?.back || '').split(/<br\s*\/?>|\n/i)[0] || ''),
  ).trim();
  const cleanFront = unwrapAllClozeText(String(card?.front || '')).trim();

  // Conjunto de blocos matemáticos que já estavam dados no enunciado (evita aprovar quem só repete a pergunta!)
  const frontMathBlocks = (cleanFront.match(/\$\$(?:\\.|[^$\\])+?\$\$|(?<!\\)\$(?!\$)(?:\\.|[^$\\\n])+?\$/g) || [])
    .map(canonicalizeMathString)
    .filter(Boolean);
  const frontMathSet = new Set(frontMathBlocks);

  const validClozeSentence = !isBrokenOrStaleClozeSentence(card?.cloze_sentence || '', card)
    ? card?.cloze_sentence || ''
    : '';
  const clozeAnswers = [validClozeSentence, card?.back || '']
    .flatMap((src) => parseClozeSegments(src))
    .filter((seg) => seg.type === 'cloze' && seg.answer)
    .map((seg) => seg.answer.trim());

  const validClozeTarget = validClozeSentence ? card?.cloze_target || '' : '';

  const rawTargets = [
    thesis,
    firstBackLine,
    card?.quiz_answer || '',
    validClozeTarget,
    ...clozeAnswers,
    !card?._variantIdx && card?.match_right && !/…$|\.\.\.$/.test(card.match_right)
      ? card.match_right
      : '',
    core,
    card?.back || '',
  ]
    .map((x) => unwrapAllClozeText(String(x || '')).trim())
    .filter(Boolean);

  // Expande segmentos de igualdade, fórmulas $...$ embutidas em frases curtas ("A geratriz é $\frac{121}{90}$"),
  // prefixos "R:" / "Caso 1:" e qualificadores finais (", sem módulo")
  const expandedTargets = new Set();
  const numericReferenceTargets = new Set();

  const registerFormulaOrEq = (expr = '') => {
    const trimmed = String(expr || '').trim().replace(/[.;]+$/, '');
    if (!trimmed) return;
    const canon = canonicalizeMathString(trimmed);
    if (!canon || frontMathSet.has(canon)) return;
    expandedTargets.add(trimmed);
    const eqParts = splitEquationSegments(trimmed);
    if (eqParts.length >= 2) {
      const finalRhs = eqParts[eqParts.length - 1];
      if (finalRhs && !frontMathSet.has(canonicalizeMathString(finalRhs))) {
        expandedTargets.add(finalRhs);
        numericReferenceTargets.add(finalRhs);
      }
      for (const seg of eqParts) {
        if (!isLoneVariableSymbol(seg) && !frontMathSet.has(canonicalizeMathString(seg))) {
          expandedTargets.add(seg);
          numericReferenceTargets.add(seg);
        }
      }
    } else {
      numericReferenceTargets.add(trimmed);
    }
  };

  for (const t of rawTargets) {
    expandedTargets.add(t);
    // Remove prefixo antes de ":" (mesmo que tenha dígitos como "Geratriz de 1,34: \frac{121}{90}" ou "n ímpar: ...")
    const colonIdx = t.indexOf(':');
    if (colonIdx > 0 && colonIdx <= 42 && !t.slice(0, colonIdx).includes('\\frac')) {
      const afterColon = t.slice(colonIdx + 1).trim();
      if (afterColon) {
        expandedTargets.add(afterColon);
        // Se tiver qualificador após vírgula ("$\sqrt[n]{x^n} = x$, sem módulo"), extrai também a expressão central
        const commaIdx = afterColon.indexOf(',');
        if (commaIdx > 0 && /[$=\\]/.test(afterColon.slice(0, commaIdx))) {
          registerFormulaOrEq(afterColon.slice(0, commaIdx).trim());
        }
      }
    }
    const withoutParenNote = t.replace(/\s*\([^()]{3,60}\)\s*$/, '').trim();
    if (withoutParenNote.length >= 2 && withoutParenNote !== t) {
      expandedTargets.add(withoutParenNote);
    }
  }

  for (const eqSrc of [thesis, firstBackLine, card?.quiz_answer || '', validClozeTarget]) {
    if (!eqSrc) continue;
    registerFormulaOrEq(eqSrc);

    // Extrai fórmulas $...$ embutidas em frases curtas (ex: "A fração geratriz é $\frac{121}{90}$.")
    const inlineMaths = eqSrc.match(/\$\$(?:\\.|[^$\\])+?\$\$|(?<!\\)\$(?!\$)(?:\\.|[^$\\\n])+?\$/g) || [];
    const novelInlineMaths = inlineMaths.filter((m) => !frontMathSet.has(canonicalizeMathString(m)));
    if (novelInlineMaths.length === 1 && eqSrc.length <= 110) {
      registerFormulaOrEq(novelInlineMaths[0]);
    }

    // Extrai fração/valor único em frases curtas sem LaTeX (ex: "Vale R$ 1.200,00.", "O resultado é 15%.", "É igual a 121/90.")
    if (inlineMaths.length === 0 && eqSrc.length <= 85) {
      const plainValMatches =
        eqSrc.match(/(?:R\$\s*)?-?\d+(?:\.\d{3})*(?:,\d+)?\s*(?:\/\s*-?\d+(?:,\d+)?|%)?/gi) || [];
      const novelVals = plainValMatches
        .map((v) => v.trim())
        .filter((v) => v && !frontMathSet.has(canonicalizeMathString(v)));
      if (novelVals.length === 1) {
        registerFormulaOrEq(novelVals[0]);
      }
    }
  }

  // Candidatos do usuário (texto completo + lado direito se escreveu "x = 121/90")
  const typedVariants = [cleanTyped];
  const typedEqParts = splitEquationSegments(cleanTyped);
  if (typedEqParts.length >= 2) {
    const rhs = typedEqParts[typedEqParts.length - 1];
    if (rhs) typedVariants.push(rhs);
  }
  const typedCanonList = typedVariants.map(canonicalizeMathString).filter(Boolean);
  const typedNumValues = typedVariants.map(tryEvalSafeArithmetic).filter((v) => v !== null);

  // 1) Escudo anti-distratores: nunca aprova uma alternativa incorreta cadastrada no cartão!
  const distractors = Array.isArray(card?.distractors) ? card.distractors : [];
  const targetCanonSet = new Set(Array.from(expandedTargets).map(canonicalizeMathString).filter(Boolean));
  for (const dist of distractors) {
    const dClean = unwrapAllClozeText(String(dist || '')).trim();
    if (!dClean) continue;
    const distSegments = [dClean, ...splitEquationSegments(dClean)];
    for (const ds of distSegments) {
      const dCanon = canonicalizeMathString(ds);
      if (dCanon && typedCanonList.includes(dCanon) && !targetCanonSet.has(dCanon)) {
        return { correct: false, accuracy: 0.15, almostNote: '' };
      }
    }
    const dDigits = (canonicalizeMathString(dClean).match(/-?\d+(?:\.\d+)?/g) || []).join(',');
    const uRawDigits = (canonicalizeMathString(cleanTyped).match(/-?\d+(?:\.\d+)?/g) || []).join(',');
    const sameDistractorDigits = (!dDigits && !uRawDigits) || dDigits === uRawDigits;
    const dSim = similarityFn ? similarityFn(cleanTyped, dClean) : 0;
    const tSim = similarityFn ? similarityFn(cleanTyped, thesis) : 0;
    if (sameDistractorDigits && dSim >= 0.9 && dSim > tSim + 0.06) {
      return { correct: false, accuracy: 0.2, almostNote: '' };
    }
  }

  // 2) Equivalência algébrica canônica exata (ex: "121/90", "(134-13)/90", "121 sobre 90", "x", "v = 20 m/s")
  for (const tc of typedCanonList) {
    if (targetCanonSet.has(tc) && !hasConceptPolarityConflict(cleanTyped, thesis)) {
      const exactLiteral = cleanTyped.toLowerCase() === thesis.trim().toLowerCase();
      return {
        correct: true,
        accuracy: 1,
        almostNote: exactLiteral ? '' : 'Resposta equivalente reconhecida como correta!',
      };
    }
    for (const numRef of numericReferenceTargets) {
      const refCanon = canonicalizeMathString(numRef);
      const refUnitStripped = refCanon.replace(/^(-?\d+(?:\.\d+)?(?:\/-?\d+(?:\.\d+)?)?)\s*[a-z/%°²³]+$/i, '$1');
      if (refUnitStripped && refUnitStripped !== refCanon && tc === refUnitStripped) {
        return {
          correct: true,
          accuracy: 0.95,
          almostNote: `Valor correto! Com a unidade completa: ${stripHtmlKeepMath(numRef)}`,
        };
      }
    }
  }

  // 3) Equivalência numérica / fracionária real (ex: `121/90` === `(134 - 13)/90`, `0,5` === `1/2` === `50%`)
  const refNums = Array.from(numericReferenceTargets)
    .map(tryEvalSafeArithmetic)
    .filter((v) => v !== null);
  if (typedNumValues.length > 0 && refNums.length > 0) {
    for (const uVal of typedNumValues) {
      for (const rVal of refNums) {
        const tol = 1e-6 * Math.max(1, Math.abs(rVal));
        if (Math.abs(uVal - rVal) <= tol) {
          return {
            correct: true,
            accuracy: 0.98,
            almostNote: 'Valor matematicamente equivalente confirmado!',
          };
        }
      }
    }
  }

  // 3.5) Equivalência de contagens / múltiplos valores numéricos e números por extenso
  // (ex: "1 e 1", "um e um", "1 algarismo cada", "um no anteperíodo e um no período")
  const thesisHasOne = /\b1\b/.test(thesis);
  const extractOrderedNumbers = (txt = '', stripStepPrefixes = false) => {
    let base = String(txt || '');
    if (stripStepPrefixes) {
      base = base.replace(/(?:^|<br\s*\/?>|\n)\s*\(?\d+\s*[).:-]\s+/gi, ' ');
    }
    const norm = normalizePtNumberWords(base, thesisHasOne);
    return norm.match(/-?\d+(?:[.,]\d+)?/g)?.map((n) => n.replace(',', '.')) || [];
  };

  const thesisOrderedNums = extractOrderedNumbers(thesis, true);
  let typedOrderedNums = extractOrderedNumbers(cleanTyped, false);
  if (
    thesisOrderedNums.length >= 2 &&
    thesisOrderedNums.every((n) => n === thesisOrderedNums[0]) &&
    typedOrderedNums.length === 1 &&
    /\b(?:cada|ambos|ambas|iguais|mesmo|dois|duas)\b/i.test(cleanTyped)
  ) {
    typedOrderedNums = thesisOrderedNums.map(() => typedOrderedNums[0]);
  }

  const allCardValidNums = new Set([
    ...thesisOrderedNums,
    ...extractOrderedNumbers(card?.back || '', true),
    ...(!card?._variantIdx ? extractOrderedNumbers(card?.explanation || '', true) : []),
  ]);

  const isCountOrValueQuestion =
    /\b(?:quantos|quantas|qual\s+o\s+valor|quais\s+os\s+valores|calcule|determine|resolva)\b/i.test(
      cleanFront,
    ) ||
    (thesisOrderedNums.length >= 1 && thesis.length <= 68 && !/[$\\]/.test(thesis));

  if (
    isCountOrValueQuestion &&
    thesisOrderedNums.length >= 1 &&
    typedOrderedNums.length === thesisOrderedNums.length &&
    typedOrderedNums.join(',') === thesisOrderedNums.join(',') &&
    refNums.length === 0 &&
    !hasConceptPolarityConflict(cleanTyped, thesis)
  ) {
    return {
      correct: true,
      accuracy: 0.96,
      almostNote:
        cleanTyped.toLowerCase() === thesis.trim().toLowerCase()
          ? ''
          : 'Valores corretos reconhecidos! Veja a resposta completa abaixo.',
    };
  }

  // Se o aluno digitou apenas números/símbolos e não bateu em valor aritmético nem nas contagens da tese -> incorreto!
  if (typedNumValues.length > 0 && !/[A-Za-zÀ-ÿ]{2,}/.test(cleanTyped)) {
    return {
      correct: false,
      accuracy: 0.25,
      almostNote: '',
    };
  }

  // Se o aluno escreveu números em meio ao texto que contradizem todos os números válidos do cartão (ex: "2 algarismos" quando é 1, ou "121/99"), bloqueia!
  if (typedOrderedNums.length > 0 && allCardValidNums.size > 0) {
    const hasForeignNumber = typedOrderedNums.some((n) => !allCardValidNums.has(n));
    const wrongOrderedCounts =
      thesisOrderedNums.length >= 2 &&
      !/[$\\]/.test(thesis) &&
      typedOrderedNums.length === thesisOrderedNums.length &&
      typedOrderedNums.join(',') !== thesisOrderedNums.join(',');
    if (hasForeignNumber || wrongOrderedCounts) {
      return {
        correct: false,
        accuracy: 0.25,
        almostNote: '',
      };
    }
  }

  // 4) Similaridade textual contra todos os alvos válidos (exigindo números compatíveis e sem inversão de negação!)
  const extractDigitsSeq = (txt = '') => extractOrderedNumbers(txt, true).join(',');
  let bestSim = 0;
  let bestFuzzyValid = false;
  for (const cand of expandedTargets) {
    const candDigits = extractDigitsSeq(cand);
    for (const uVar of typedVariants) {
      const uDigits = extractDigitsSeq(uVar);
      const s = similarityFn
        ? similarityFn(uVar, cand)
        : normalizeLooseToken(stripLatexToPlainMath(uVar)) ===
            normalizeLooseToken(stripLatexToPlainMath(cand))
          ? 1
          : 0;
      if (s > bestSim) bestSim = s;
      const digitsCompatible = !uDigits || !candDigits || uDigits === candDigits;
      if (s >= 0.8 && digitsCompatible && !hasConceptPolarityConflict(uVar, cand)) {
        bestFuzzyValid = true;
      }
    }
  }

  if (bestFuzzyValid) {
    return {
      correct: true,
      accuracy: bestSim,
      almostNote:
        bestSim < 0.99 && cleanTyped.toLowerCase() !== thesis.trim().toLowerCase()
          ? 'Resposta aceita! Confira abaixo a explicação detalhada.'
          : '',
    };
  }

  // 5) Avaliação semântica bidirecional (Precisão do aluno + Cobertura da ideia central, com sinônimos e frases equivalentes!)
  if (!/[A-Za-zÀ-ÿ]{2,}/.test(cleanTyped)) {
    return {
      correct: false,
      accuracy: bestSim,
      almostNote: '',
    };
  }

  if (hasConceptPolarityConflict(cleanTyped, thesis)) {
    return {
      correct: false,
      accuracy: Math.min(bestSim, 0.3),
      almostNote: '',
    };
  }

  const extractConceptSet = (sourceText = '', ignoreStepOrdinals = false) => {
    let cleaned = String(sourceText || '');
    if (ignoreStepOrdinals) {
      cleaned = cleaned.replace(/(?:^|<br\s*\/?>|\n)\s*\(?\d+\s*[).:-]\s+/gi, ' ');
    }
    const normalizedPhrases = normalizePtNumberWords(cleaned, thesisHasOne);
    const words = normalizedPhrases.match(/[a-z0-9]{3,}|\d+/g) || [];
    const stems = [];
    const seen = new Set();
    for (const w of words) {
      const norm = normalizeLooseToken(w);
      if (!norm) continue;
      if (!PT_SYNONYM_MAP.has(norm) && PT_STOPWORDS.has(norm)) continue;
      if (norm.length < 4 && !/^\d+$/.test(norm) && !PT_SYNONYM_MAP.has(norm)) continue;
      const st = /^\d+$/.test(norm) ? norm : stemPtConcept(norm);
      if (st && !seen.has(st)) {
        seen.add(st);
        stems.push({ stem: st, raw: norm });
      }
    }
    return stems;
  };

  const stemMatchesConceptList = (tc, refList) =>
    refList.some(
      (rc) =>
        rc.stem === tc.stem ||
        (tc.raw.length >= 4 &&
          rc.raw.length >= 4 &&
          (tc.raw.includes(rc.stem) || rc.raw.includes(tc.stem))),
    );

  const questionConcepts = extractConceptSet(cleanFront, false);
  const coreTargetConcepts = extractConceptSet(
    `${thesis} ${card?.quiz_answer || ''} ${validClozeTarget}`,
    true,
  );
  const fullKnowledgeConcepts = extractConceptSet(
    `${thesis} ${card?.quiz_answer || ''} ${card?.back || ''} ${!card?._variantIdx ? `${card?.explanation || ''} ${card?.mnemonic || ''}` : ''}`,
    true,
  );

  const typedConcepts = extractConceptSet(cleanTyped, false);
  if (typedConcepts.length === 0 || fullKnowledgeConcepts.length === 0) {
    return { correct: false, accuracy: bestSim, almostNote: '' };
  }

  // Remove palavras que apenas repetem o enunciado da pergunta (a menos que a resposta certa seja uma escolha dentro da pergunta!)
  const allCoreAreInQuestion =
    coreTargetConcepts.length > 0 &&
    coreTargetConcepts.every((rc) => stemMatchesConceptList(rc, questionConcepts));
  const novelTypedConcepts = allCoreAreInQuestion
    ? typedConcepts
    : typedConcepts.filter((tc) => !stemMatchesConceptList(tc, questionConcepts));

  if (novelTypedConcepts.length === 0) {
    return { correct: false, accuracy: bestSim, almostNote: '' };
  }

  const coreMatchedTyped = novelTypedConcepts.filter((tc) =>
    stemMatchesConceptList(tc, coreTargetConcepts),
  );
  const knowledgeMatchedTyped = novelTypedConcepts.filter((tc) =>
    stemMatchesConceptList(tc, fullKnowledgeConcepts),
  );

  const matchedCoreTargets = coreTargetConcepts.filter((rc) =>
    stemMatchesConceptList(rc, novelTypedConcepts),
  );

  const precision = knowledgeMatchedTyped.length / novelTypedConcepts.length;
  const coreCoverage =
    coreTargetConcepts.length > 0 ? matchedCoreTargets.length / coreTargetConcepts.length : 0;

  const isShortCore = coreTargetConcepts.length <= 3;
  const passedBidirectionalCheck = isShortCore
    ? (matchedCoreTargets.length >= 1 && precision >= 0.5) ||
      (knowledgeMatchedTyped.length >= 3 && precision >= 0.65)
    : (coreMatchedTyped.length >= 2 && precision >= 0.55) ||
      (coreMatchedTyped.length >= 1 && knowledgeMatchedTyped.length >= 2 && precision >= 0.65) ||
      (knowledgeMatchedTyped.length >= 3 && precision >= 0.65) ||
      (matchedCoreTargets.length >= 3 && coreCoverage >= 0.32 && precision >= 0.45);

  if (passedBidirectionalCheck) {
    return {
      correct: true,
      accuracy: Math.max(bestSim, Math.min(0.96, 0.78 + precision * 0.18)),
      almostNote: 'Ideia central correta! Veja o embasamento completo abaixo.',
    };
  }

  return {
    correct: false,
    accuracy: bestSim,
    almostNote: '',
  };
}

registerOnAG({ buildBalancedQuizSet, buildSmartClozeFallback, canonicalizeMathString, deriveCardSmartHint, evaluateSmartTypingRecall, extractQuizAnswerSummary, hasConceptPolarityConflict, isBrokenOrStaleClozeSentence, isCoherentSiblingDistractor, synthesizeCoherentQuestionDistractors, tryEvalSafeArithmetic });
export { buildBalancedQuizSet, buildSmartClozeFallback, canonicalizeMathString, deriveCardSmartHint, evaluateSmartTypingRecall, extractQuizAnswerSummary, hasConceptPolarityConflict, isBrokenOrStaleClozeSentence, isCoherentSiblingDistractor, synthesizeCoherentQuestionDistractors, tryEvalSafeArithmetic };
