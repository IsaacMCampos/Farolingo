import { registerOnAG } from '../env.js';
import { mergeBrokenMathBlocks, repairCorruptedLatexControlChars, splitPreservingMath, stripHtmlKeepMath, stripLatexToPlainMath, svgToDataUri, unwrapAllClozeText } from './math-text.js';

/**
 * Gera automaticamente um laboratório HTML/CSS interativo elegante caso a IA marque
 * `"card_type": "html_interactive"` sem enviar `"html_content"`.
 */
function buildFallbackInteractiveHtml({
  title = '',
  front = '',
  back = '',
  distractors = [],
  explanation = '',
} = {}) {
  const esc = (v = '') =>
    String(v || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const cleanBack = stripHtmlKeepMath(back) || 'Confirmar resposta correta';
  const cleanDistractors = (Array.isArray(distractors) ? distractors : [])
    .map((d) => stripHtmlKeepMath(d))
    .filter((d) => d && d.toLowerCase() !== cleanBack.toLowerCase())
    .slice(0, 3);

  const options = [
    { text: cleanBack, correct: true },
    ...cleanDistractors.map((d) => ({ text: d, correct: false })),
  ];
  // Embaralhamento determinístico leve baseado no texto da pergunta
  const shift = (String(front || title).length || 1) % Math.max(1, options.length);
  const rotated = [...options.slice(shift), ...options.slice(0, shift)];

  const buttonsHtml = rotated
    .map(
      (opt, idx) =>
        `<button type="button" class="ag-opt-btn" data-correct="${opt.correct ? 'true' : 'false'}"><span class="ag-badge">${String.fromCharCode(65 + idx)}</span><span>${esc(opt.text)}</span></button>`,
    )
    .join('\n    ');

  const explainHtml = explanation
    ? `<div class="ag-explain" id="ag-explain-box" style="display:none"><strong>🧭 Explicação:</strong> ${esc(stripHtmlKeepMath(explanation))}</div>`
    : '';

  return `<div class="ag-lab-card">
<style>
  .ag-lab-card { background: linear-gradient(145deg, #f8fafc, #eef2ff); border: 2px solid #c7d2fe; border-radius: 18px; padding: 18px; font-family: Inter, system-ui, sans-serif; color: #0f172a; }
  .ag-lab-q { font-size: 15px; font-weight: 800; color: #1e1b4b; margin: 0 0 14px 0; line-height: 1.55; white-space: pre-line; }
  .ag-opts-grid { display: grid; grid-template-columns: 1fr; gap: 10px; }
  .ag-opt-btn { display: flex; align-items: flex-start; gap: 10px; width: 100%; text-align: left; padding: 12px 14px; border-radius: 14px; border: 2px solid #cbd5e1; background: #ffffff; color: #1e293b; font-size: 14px; font-weight: 700; line-height: 1.5; white-space: pre-line; cursor: pointer; transition: all 0.15s ease; }
  .ag-opt-btn:hover { border-color: #6366f1; background: #f5f3ff; transform: translateY(-1px); }
  .ag-badge { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 8px; background: #e0e7ff; color: #4338ca; font-weight: 800; font-size: 12px; flex-shrink: 0; margin-top: 1px; }
  .ag-explain { margin-top: 14px; padding: 12px 14px; border-radius: 12px; background: #ecfdf5; border: 1px solid #6ee7b7; color: #065f46; font-size: 13px; line-height: 1.55; white-space: pre-line; }
</style>
<div class="ag-lab-q">${esc(stripHtmlKeepMath(front || title || 'Selecione a alternativa correta:'))}</div>
<div class="ag-opts-grid">
  ${buttonsHtml}
</div>
${explainHtml}
<script>
  (function() {
    var box = document.getElementById('ag-explain-box');
    document.querySelectorAll('.ag-opt-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        if (btn.getAttribute('data-correct') === 'true' && box) {
          box.style.display = 'block';
        }
      });
    });
  })();
</script>
</div>`;
}

/**
 * Normaliza todos os campos textuais de um cartão (inclusive baralhos já importados no banco!),
 * convertendo `\n` literais em quebras reais sem tocar em HTML interativo/scripts nem LaTeX.
 */
function normalizeHydratedCardFields(card = null) {
  if (!card || typeof card !== 'object') return card;
  const cleanStr = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return repairCorruptedLatexControlChars(v);
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) {
      return v
        .map((item) => cleanStr(item))
        .filter(Boolean)
        .join('<br>');
    }
    if (typeof v === 'object') {
      return cleanStr(v.text ?? v.label ?? v.value ?? v.title ?? '');
    }
    return '';
  };

  const toStringList = (raw, splitPattern = /[\n;]+/) => {
    if (Array.isArray(raw)) {
      return raw.map((item) => cleanStr(item).trim()).filter(Boolean);
    }
    if (typeof raw === 'string' && raw.trim()) {
      return raw
        .split(splitPattern)
        .map((s) => cleanStr(s).trim())
        .filter(Boolean);
    }
    return [];
  };

  const tryParseJsonObj = (val) => {
    if (!val) return null;
    if (typeof val === 'object') return val;
    if (typeof val === 'string') {
      const t = val.trim();
      if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
        try {
          return JSON.parse(t);
        } catch {}
      }
    }
    return null;
  };

  const resolvedImg = card.image_url
    ? svgToDataUri(String(card.image_url))
    : card.image_svg
      ? svgToDataUri(String(card.image_svg))
      : '';

  const out = {
    ...card,
    title: cleanStr(card.title),
    front: cleanStr(card.front),
    back: cleanStr(card.back),
    is_mental_speed: Boolean(card.is_mental_speed),
    mental_answer: cleanStr(card.mental_answer),
    quiz_answer: cleanStr(card.quiz_answer),
    explanation: cleanStr(card.explanation),
    mnemonic: cleanStr(card.mnemonic),
    hint: cleanStr(card.hint),
    cloze_sentence: cleanStr(card.cloze_sentence),
    cloze_target: cleanStr(card.cloze_target),
    match_left: cleanStr(card.match_left),
    match_right: cleanStr(card.match_right),
    image_caption: cleanStr(card.image_caption),
    image_url: resolvedImg,
    distractors: toStringList(card.distractors),
    tags: toStringList(card.tags, /[,;\n]+/),
  };

  out.variants = (Array.isArray(card.variants) ? card.variants : [])
    .filter((v) => v && typeof v === 'object')
    .map((v) => ({
      ...v,
      front: cleanStr(v.front),
      back: cleanStr(v.back),
      mental_answer: cleanStr(v.mental_answer),
      quiz_answer: cleanStr(v.quiz_answer),
      distractors: toStringList(v.distractors),
    }));

  const rawMentalSteps = getMentalSteps(card.mental_steps);
  out.mental_steps = rawMentalSteps
    .filter((st) => st && typeof st === 'object')
    .map((st, idx) => ({
      prompt: cleanStr(st.prompt ?? st.question ?? st.front ?? `Etapa ${idx + 1}`),
      answer: cleanStr(st.answer ?? st.mental_answer ?? st.back ?? ''),
      hint: cleanStr(st.hint ?? ''),
      distractors: toStringList(st.distractors),
    }))
    .filter((st) => st.prompt && st.answer);

  const parsedMindmap = tryParseJsonObj(card.mindmap);
  const rawBranchArr = Array.isArray(parsedMindmap?.branches)
    ? parsedMindmap.branches
    : Array.isArray(parsedMindmap?.nodes)
      ? parsedMindmap.nodes
      : null;

  if (parsedMindmap && rawBranchArr) {
    const normalizedBranches = rawBranchArr
      .map((b, idx) => {
        if (!b) return null;
        if (typeof b === 'string' || typeof b === 'number') {
          const txt = cleanStr(b).trim();
          if (!txt) return null;
          const cIdx = txt.indexOf(':');
          if (cIdx > 1 && cIdx < 36) {
            return {
              relation: txt.slice(0, cIdx).trim(),
              label: txt.slice(cIdx + 1).trim(),
              subnodes: [],
            };
          }
          return { relation: `Ponto ${idx + 1}`, label: txt, subnodes: [] };
        }
        if (typeof b === 'object') {
          const rel = cleanStr(b.relation || b.title || `Ponto ${idx + 1}`).trim() || `Ponto ${idx + 1}`;
          const lbl = cleanStr(b.label ?? b.text ?? b.value ?? '').trim();
          const subs = toStringList(b.subnodes ?? b.children ?? b.items);
          if (!lbl && subs.length === 0) return null;
          return {
            ...b,
            relation: rel,
            label: lbl || subs[0] || '',
            subnodes: lbl ? subs : subs.slice(1),
          };
        }
        return null;
      })
      .filter(Boolean);

    out.mindmap =
      normalizedBranches.length > 0
        ? {
            ...parsedMindmap,
            root: cleanStr(parsedMindmap.root || out.title || out.front || 'Mapa Mental'),
            branches: normalizedBranches,
          }
        : null;
  } else {
    out.mindmap = null;
  }

  const parsedWb = tryParseJsonObj(card.word_bank);
  if (Array.isArray(parsedWb)) {
    out.word_bank = {
      correctBlocks: toStringList(parsedWb),
      distractorBlocks: [],
    };
  } else if (parsedWb && typeof parsedWb === 'object') {
    out.word_bank = {
      ...parsedWb,
      correctBlocks: toStringList(parsedWb.correctBlocks),
      distractorBlocks: toStringList(parsedWb.distractorBlocks),
    };
  } else if (card.word_bank) {
    out.word_bank = null;
  }

  const parsedMol = tryParseJsonObj(card.molecule_3d);
  out.molecule_3d = parsedMol && typeof parsedMol === 'object' && !Array.isArray(parsedMol) ? parsedMol : null;

  return out;
}

/**
 * Caso um card de questão tenha resolução passo a passo de várias linhas em `back`
 * enquanto os `distractors` são de 1 linha curta, extrai a 1ª linha (conclusão direta)
 * para o botão de Múltipla Escolha não entregar o gabarito pelo tamanho!
 * (O passo a passo completo em LaTeX aparece no Frente → Verso e na gaveta de resolução).
 */
/**
 * Extrai a resposta/conclusão central completa de `back` removendo APENAS etapas numeradas
 * de resolução ("1) ...", "Passo 1...", "Demonstração:") quando existirem, SEM NUNCA cortar
 * o texto com reticências ("…") e preservando quebras `<br>` e fórmulas LaTeX intactas!
 */
function extractCoreAnswerOnly(back = '') {
  const raw = unwrapAllClozeText(String(back ?? '')).trim();
  if (!raw) return '';
  const hasComplexHtml = /<(?:table|ul|ol|div|svg|img|pre|blockquote)\b/i.test(raw);
  if (hasComplexHtml) return raw;

  if (!/<br\s*\/?>|\n/i.test(raw)) return raw;

  const lines = raw
    .split(/<br\s*\/?>|\n/gi)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length <= 1) return lines[0] || raw;

  const stepLineRegex =
    /^(?:\(?\d+\s*[).:-]\s+|passo\s*\d+\b|etapa\s*\d+\b|resolu[çc][ãa]o\s*:|demonstra[çc][ãa]o\s*:|desenvolvimento\s*:|c[áa]lculo\s*:)/i;

  const firstStepIdx = lines.findIndex((line, idx) => idx > 0 && stepLineRegex.test(line));
  if (firstStepIdx > 0) {
    return lines.slice(0, firstStepIdx).join('\n').replace(/:\s*$/, '').trim();
  }

  return lines.join('\n');
}

/**
 * Extrai APENAS a tese/síntese direta de 1 linha (para botões de Múltipla Escolha, Blocos e Pares),
 * removendo tópicos secundários (`• ...`, `- ...`) quando a 1ª linha já é uma resposta completa,
 * evitando que apenas o botão correto exiba subtópicos extras!
 */
function stripLeadingBulletMarker(text = '') {
  return String(text || '')
    .replace(/^(?:[•▪▸‣·]+\s*|-\s+)/, '')
    .trim();
}

function extractQuizThesisLine(back = '', quizAnswer = '') {
  const explicitQuiz = stripLeadingBulletMarker(unwrapAllClozeText(String(quizAnswer || '')).trim());
  if (explicitQuiz) return explicitQuiz;

  const core = extractCoreAnswerOnly(back);
  if (!core || !/\n/.test(core)) return stripLeadingBulletMarker(core);

  const lines = core
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length <= 1) return stripLeadingBulletMarker(lines[0] || core);

  const first = stripLeadingBulletMarker(lines[0]);
  // Se a 1ª linha é apenas um cabeçalho terminando em ":" (ex: "Casos de Δ:"), mantém os casos!
  if (first.endsWith(':') && first.length <= 48) {
    return lines.map(stripLeadingBulletMarker).join(' · ');
  }

  // Se as linhas seguintes são marcadores de aprofundamento ("• ...", "- ...", "▪ ..."), retorna só a síntese central!
  if (/^(?:[•▪▸‣\-*]|\(?\d+[).])/.test(lines[1])) {
    return first;
  }

  return first.length >= 22
    ? first
    : lines
        .slice(0, 2)
        .map(stripLeadingBulletMarker)
        .join(' · ');
}

/**
 * Monta blocos para o modo "Ordenar Blocos" (Word Bank) cobrindo 100% da frase-resposta
 * SEM NUNCA cortar após a 8ª palavra! Em respostas multi-linha, agrupa naturalmente por
 * cláusulas/linhas mantendo todas as fórmulas LaTeX intactas e livres de `\n`.
 */
function buildCompleteWordBankBlocks(back = '', maxChips = 9) {
  const coreMulti = extractCoreAnswerOnly(unwrapAllClozeText(back));
  const rawLines = coreMulti
    .split(/\n+/)
    .map((l) =>
      stripHtmlKeepMath(l)
        .replace(/^[•▪▸‣·\-*]+\s*/, '')
        .replace(/\s+[•▪▸‣·]\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);

  // Se houver várias linhas (ex: casos de Δ ou posição entre raízes), divide cada linha em 1–3 blocos lógicos!
  if (rawLines.length >= 2) {
    const clauseBlocks = [];
    for (const line of rawLines) {
      const lineTokens = mergeBrokenMathBlocks(splitPreservingMath(line));
      if (lineTokens.length <= 4) {
        clauseBlocks.push(lineTokens.join(' '));
      } else {
        const subChunks = Math.min(3, Math.ceil(lineTokens.length / 4));
        const size = Math.ceil(lineTokens.length / subChunks);
        for (let i = 0; i < lineTokens.length; i += size) {
          clauseBlocks.push(lineTokens.slice(i, i + size).join(' '));
        }
      }
    }
    if (clauseBlocks.length <= maxChips) return clauseBlocks;
    const grp = Math.ceil(clauseBlocks.length / maxChips);
    const merged = [];
    for (let i = 0; i < clauseBlocks.length; i += grp) {
      merged.push(clauseBlocks.slice(i, i + grp).join(' '));
    }
    return merged;
  }

  const corePlain = stripHtmlKeepMath(coreMulti);
  const tokens = mergeBrokenMathBlocks(splitPreservingMath(corePlain));
  if (tokens.length <= maxChips) return tokens;

  const groupSize = Math.ceil(tokens.length / maxChips);
  const grouped = [];
  for (let i = 0; i < tokens.length; i += groupSize) {
    grouped.push(tokens.slice(i, i + groupSize).join(' '));
  }
  return grouped;
}

/**
 * Detecta se um cartão é um exercício prático de cálculo / determinação de parâmetro numérico
 * (ex: resolver valores de $m$ numa inequação específica, ou cartão com passo a passo `1) ... 2) ...`),
 * evitando jogá-lo sem contexto numa rodada rápida de Combinar Pares!
 */
function isCalculationExerciseCard(card = {}) {
  if (!card) return false;
  if (Boolean(card.is_question)) return true;
  if (Array.isArray(card.variants) && card.variants.length > 0) return true;

  const tags = Array.isArray(card.tags) ? card.tags.map((t) => String(t).toLowerCase()) : [];
  if (
    tags.some((t) =>
      /^(questao-pratica|questao|pratica|valores-dinamicos|calculo|exercicio)/.test(t),
    )
  ) {
    return true;
  }

  const title = unwrapAllClozeText(String(card.title || '')).trim();
  const front = unwrapAllClozeText(String(card.front || '')).trim();
  const back = unwrapAllClozeText(String(card.back || '')).trim();
  const coreRight = stripLatexToPlainMath(extractCoreAnswerOnly(back)).trim();

  // Possui etapas numeradas de resolução ("1) ...", "2) ...") no verso
  if (/(?:^|<br\s*\/?>|\n)\s*\(?\d+[).]\s+/i.test(back)) {
    return true;
  }

  // Enunciado pede cálculo/determinação específica com números ou resposta reduzida a valor/intervalo numérico ($m < -2$, $-6 < m < 6$, $x = 5$)
  const asksCalculation =
    /\b(calcule|determine|resolva|encontre|ache\s+o\s+valor|qual\s+[ée]\s+o\s+valor|para\s+quais?\s+valores?|obtenha\s+o\s+intervalo)/i.test(
      front,
    ) || /^(pr[áa]tica|quest[ãa]o|exerc[íi]cio|desafio|par[âa]metro\s+para\b)/i.test(title);

  const isBareNumericOrParamResult =
    coreRight.length > 0 &&
    coreRight.length <= 28 &&
    /\d/.test(coreRight) &&
    !/[A-Za-zÀ-ÿ]{4,}/.test(coreRight);

  if (asksCalculation || isBareNumericOrParamResult) {
    return true;
  }

  return false;
}

/**
 * Resolve rótulos completos e COM CONTEXTO TOTAL para o modo Combinar Pares (`match_pairs`),
 * substituindo títulos vagos ("Entre ou fora das raízes") pela pergunta completa (`front`)!
 */
function resolvePairLabels(card = {}) {
  const cleanFront = unwrapAllClozeText(String(card?.front || '')).trim();
  const cleanTitle = unwrapAllClozeText(String(card?.title || '')).trim();
  const rawLeft = unwrapAllClozeText(String(card?.match_left || '')).trim();

  const isLeftTruncated = !rawLeft || /…$|\.\.\.$/.test(rawLeft);
  const frontHasExtraMath = /[$\\^_=<>]/.test(cleanFront) && !/[$\\^_=<>]/.test(rawLeft);
  const leftIsShortGenericHeader =
    cleanFront &&
    (rawLeft === cleanTitle ||
      (/^(?:quest[aã]o|exerc[ií]cio|pr[aá]tica|desafio|exemplo)\b/i.test(rawLeft) &&
        !rawLeft.toLowerCase().includes(cleanFront.slice(0, 18).toLowerCase()))) &&
    (cleanFront.endsWith('?') || rawLeft.split(/\s+/).length <= 7);

  const useFullFrontOnLeft =
    Boolean(cleanFront) &&
    (isLeftTruncated ||
      frontHasExtraMath ||
      leftIsShortGenericHeader ||
      isCalculationExerciseCard(card));

  const left = useFullFrontOnLeft
    ? cleanFront
    : rawLeft || cleanFront || cleanTitle || 'Conceito';

  const rawRight = unwrapAllClozeText(String(card?.match_right || '')).trim();
  const isRightTruncatedOrDirty =
    !rawRight || /…$|\.\.\.$/.test(rawRight) || /\s1\)\s+\S/.test(rawRight) || /<br|\n/.test(rawRight);
  const right = isRightTruncatedOrDirty
    ? extractQuizThesisLine(card?.back || rawRight, card?.quiz_answer || '')
    : extractQuizThesisLine(rawRight, '');

  return { left, right };
}

/**
 * Determina se um cartão/baralho pertence à área de Linguagens e Idiomas
 * (Português, Gramática, Literatura, Redação, Inglês, Espanhol, Francês, Alemão, etc.).
 * Usado para restringir o modo "Montar resposta" (`word_bank`) exclusivamente a Linguagens,
 * bloqueando Matemática, Física, Química, Biologia, Humanas, Saúde, Direito e Computação.
 */
const NON_LANGUAGE_SUBJECT_RE =
  /\b(matematica|algebra|geometria|aritmetica|calculo|trigonometria|combinatoria|probabilidade|estatistica|funcoes|inequac|equac|polinomio|logaritmo|matriz|determinante|potenciacao|radiciacao|dizima|dizimas|fracao|fracoes|porcentagem|juros|conjuntos|divisibilidade|mmc|mdc|razao|proporcao|vetores|fisica|mecanica|cinematica|dinamica|eletromagnetismo|termodinamica|optica|ondulatoria|quimica|estequiometria|organica|inorganica|atomistica|eletroquimica|termoquimica|biologia|citologia|genetica|ecologia|fisiologia|anatomia|botanica|zoologia|evolucao|bioquimica|historia|geografia|geopolitica|filosofia|sociologia|humanas|exatas|natureza|medicina|farmacologia|patologia|imunologia|direito|constitucional|penal|tributario|administrativo|computacao|programacao|algoritmo|banco\s+de\s+dados)\b/;

const LANGUAGE_SUBJECT_RE =
  /\b(linguagens|linguagem|idiomas|idioma|ingles|english|espanhol|spanish|espanol|frances|french|francais|alemao|german|deutsch|italiano|italian|japones|japanese|mandarim|chines|chinese|coreano|korean|russo|russian|arabe|hebraico|latim|grego|portugues|lingua\s+portuguesa|gramatica|sintaxe|analise\s+sintatica|morfologia|ortografia|acentuacao|fonetica|fonologia|pontuacao|crase|regencia|concordancia|semantica|estilistica|figuras\s+de\s+linguagem|generos?\s+textuais|coesao|coerencia|variacao\s+linguistica|literatura|redacao|interpretacao\s+de\s+texto|vocabulario|vocabulary|phrasal|listening|speaking|reading|writing|traducao|conversacao|verbos|pronomes|conjuncoes|preposicoes|classes\s+de\s+palavras)\b/;

function isLanguageDeckMeta(deck = null) {
  if (!deck) return false;
  const metaNorm = String(`${deck.category || ''} :: ${deck.title || ''}`)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (NON_LANGUAGE_SUBJECT_RE.test(metaNorm)) return false;
  return LANGUAGE_SUBJECT_RE.test(metaNorm);
}

function isLanguageSubjectCard(card = {}, deck = null) {
  if (!card || card.card_type === 'html_interactive' || card.molecule_3d) {
    return false;
  }

  const normAscii = (s = '') =>
    String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

  // Bloqueia imediatamente cartões com fórmulas matemáticas/químicas LaTeX
  const frontBackRaw = `${card.front || ''} ${card.back || ''} ${card.quiz_answer || ''}`;
  if (
    /(?<!\\)\$(?!\$)|\\(?:[dt]?frac|sqrt|Delta|sum|int|implies|Rightarrow|leq|geq|neq|overline|vec|times|cdot)\b/.test(
      frontBackRaw,
    )
  ) {
    return false;
  }

  const deckTitle = deck?.title || card.deck_title || '';
  const deckCategory = deck?.category || card.category || '';
  const tagsBlob = (Array.isArray(card.tags) ? card.tags : []).join(' ');
  const metaNorm = normAscii(`${deckCategory} :: ${deckTitle} :: ${tagsBlob}`);

  // Bloqueio explícito de Exatas, Ciências da Natureza, Humanas, Saúde, Direito e Computação
  if (NON_LANGUAGE_SUBJECT_RE.test(metaNorm)) {
    return false;
  }

  if (LANGUAGE_SUBJECT_RE.test(metaNorm)) {
    return true;
  }

  // Idioma de áudio estrangeiro explicitamente configurado no cartão (ex: en-US, es-ES, fr-FR, de-DE, ja-JP)
  const audioLang = String(card.audio_lang || '').trim().toLowerCase();
  if (audioLang && audioLang !== 'auto' && !audioLang.startsWith('pt')) {
    return true;
  }

  return false;
}

/**
 * Determina se um cartão é especificamente TEÓRICO / CONCEITUAL / DEFINICIONAL ou LINGUÍSTICO
 * (em qualquer matéria: História, Geografia, Sociologia, Filosofia, Biologia, Química teórica,
 * Física teórica, Matemática conceitual, Linguagens e Idiomas), bloqueando exercícios de cálculo,
 * equações algébricas/químicas, fórmulas LaTeX e respostas puramente numéricas.
 * Usado para o modo "Montar resposta" (`word_bank`).
 */
function isTheoreticalWordBankCard(card = {}, deck = null) {
  if (!card || card.card_type === 'html_interactive' || card.molecule_3d) {
    return false;
  }

  // Bloqueia exercícios práticos de cálculo, variantes numéricas e resoluções passo a passo
  if (isCalculationExerciseCard(card)) {
    return false;
  }

  const frontRaw = String(card.front || '').trim();
  const frontPlain = unwrapAllClozeText(stripHtmlKeepMath(frontRaw)).trim();
  const frontHasMathExpr =
    /(?<!\\)\$(?!\$)|\\(?:[dt]?frac|sqrt|overline|Delta|sum|int|vec|times|cdot)\b/.test(frontRaw);

  // Perguntas que pedem contagem numérica, fração geratriz, valor ou simplificação de expressão
  if (
    frontHasMathExpr &&
    /\b(quantos?\s+algarismos|qual\s+a\s+(?:fra[cç][aã]o\s+)?geratriz|qual\s+o\s+(?:valor|resultado|sinal|quociente|resto)\b|simplifique|fatore|racionalize|resolva|calcule|determine)\b/i.test(
      frontPlain,
    )
  ) {
    return false;
  }

  const thesisRaw = extractQuizThesisLine(card.back || '', card.quiz_answer || '');
  const thesisClean = unwrapAllClozeText(stripHtmlKeepMath(thesisRaw)).trim();
  if (!thesisClean) return false;

  // Bloqueia respostas que sejam fórmulas LaTeX, equações algébricas ou estequiométricas
  if (
    /(?<!\\)\$(?!\$)|\\(?:[dt]?frac|sqrt|Delta|sum|int|implies|Rightarrow|leq|geq|neq|overline|vec|times|cdot|rightarrow|leftrightarrow)\b/.test(
      thesisRaw,
    ) ||
    /(?<![<>!])=(?!=)|[<>±×÷]/.test(thesisClean) ||
    /\b\d*\s*[A-Z][a-z]?\d*\s*\+\s*\d*\s*[A-Z][a-z]?\d*.*(?:->|→)/.test(thesisClean)
  ) {
    return false;
  }

  // Bloqueia resultados puramente numéricos / grandezas isoladas ("12 cm²", "90", "1 algarismo")
  if (
    /^[-+]?\d+(?:[.,/]\d+)?(?:\s*(?:%|°C|K|m|cm|mm|km|s|min|h|kg|g|mol|L|mL|N|J|W|V|A|Hz|Pa|atm|m²|cm²|m³|algarismos?|unidades?))?\.?$/i.test(
      thesisClean,
    )
  ) {
    return false;
  }

  const alphaWords = thesisClean.match(/[A-Za-zÀ-ÿ]{2,}/g) || [];
  if (alphaWords.length >= 2) {
    return true;
  }

  // Vocabulário de 1 palavra (ex.: tradução "Embora" / "Although") continua liberado em Linguagens/Idiomas
  if (alphaWords.length >= 1 && isLanguageSubjectCard(card, deck)) {
    return true;
  }

  return false;
}

function getMentalSteps(raw = []) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return [];
}

function cleanMentalSpeedPrompt(raw = '') {
  const unwrapped = unwrapAllClozeText(String(raw ?? ''));
  return stripLatexToPlainMath(stripHtmlKeepMath(unwrapped))
    .replace(/^[•▪▸‣·\-*]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extrai a resposta enxuta usada tanto pela API quanto pelo Speed Mental. */
function extractShortMentalAnswer(card = {}) {
  if (!card || typeof card !== 'object') return '';
  if (card.mental_answer !== undefined && card.mental_answer !== null && String(card.mental_answer).trim()) {
    return stripHtmlKeepMath(unwrapAllClozeText(String(card.mental_answer))).trim();
  }

  const clozeAnswer = stripHtmlKeepMath(unwrapAllClozeText(String(card.cloze_target ?? ''))).trim();
  if (clozeAnswer) return clozeAnswer;

  const mentalSteps = getMentalSteps(card.mental_steps);
  const stepAnswer = [...mentalSteps]
    .reverse()
    .find((step) => String(step?.answer ?? '').trim())?.answer;
  if (stepAnswer !== undefined && stepAnswer !== null && String(stepAnswer).trim()) {
    return stripHtmlKeepMath(unwrapAllClozeText(String(stepAnswer))).trim();
  }

  const quizAns = stripHtmlKeepMath(unwrapAllClozeText(String(card.quiz_answer ?? ''))).trim();
  const firstBackLine = stripHtmlKeepMath(
    unwrapAllClozeText(
      String(card.back ?? '')
        .split(/---\s*passo\s*---|<br\s*\/?>|\n/i)[0] || '',
    ),
  )
    .replace(/^[•▪▸‣·\-*]+\s*/, '')
    .trim();

  if (firstBackLine && firstBackLine.length <= 36) {
    return firstBackLine.replace(/\.$/, '').trim();
  }
  if (quizAns && quizAns.length <= 48) {
    return quizAns.replace(/\.$/, '').trim();
  }
  if (quizAns) {
    const shortClause = quizAns.split(/\s*(?:,|—|–|;\s|pois\b|porque\b|cuj[ao]s?\b|que\s)/i)[0]?.trim();
    if (shortClause && shortClause.length >= 2 && shortClause.length <= 34) {
      return shortClause;
    }
  }

  const thesis = stripHtmlKeepMath(
    unwrapAllClozeText(extractQuizThesisLine(card.back ?? '', card.quiz_answer ?? '')),
  ).trim();
  const core = stripHtmlKeepMath(unwrapAllClozeText(extractCoreAnswerOnly(card.back ?? ''))).trim();
  return (core && core.length <= 48 ? core : thesis) || firstBackLine || 'Confirmar';
}

/** Um conceito precisa de enunciado/título e de uma resposta útil. */
function isMentalSpeedCandidate(card = {}) {
  if (!card || card.suspended || card.card_type === 'html_interactive') return false;
  const hasPrompt = Boolean(
    cleanMentalSpeedPrompt(card.front ?? '') ||
      cleanMentalSpeedPrompt(card.title ?? '') ||
      cleanMentalSpeedPrompt(card.cloze_sentence ?? ''),
  );
  if (!hasPrompt) return false;
  const answer = extractShortMentalAnswer(card);
  return Boolean(answer && answer !== 'Confirmar');
}

registerOnAG({ buildCompleteWordBankBlocks, buildFallbackInteractiveHtml, extractCoreAnswerOnly, extractQuizThesisLine, extractShortMentalAnswer, getMentalSteps, isCalculationExerciseCard, isLanguageDeckMeta, isLanguageSubjectCard, isMentalSpeedCandidate, isTheoreticalWordBankCard, normalizeHydratedCardFields, resolvePairLabels });
export { buildCompleteWordBankBlocks, buildFallbackInteractiveHtml, extractCoreAnswerOnly, extractQuizThesisLine, extractShortMentalAnswer, getMentalSteps, isCalculationExerciseCard, isLanguageDeckMeta, isLanguageSubjectCard, isMentalSpeedCandidate, isTheoreticalWordBankCard, normalizeHydratedCardFields, resolvePairLabels };
