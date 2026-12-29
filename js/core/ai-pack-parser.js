import { registerOnAG } from '../env.js';
import { buildCompleteWordBankBlocks, buildFallbackInteractiveHtml, extractCoreAnswerOnly, extractQuizThesisLine } from './card-fields.js';
import { maskClozeAsBlank, mergeBrokenMathBlocks, parseClozeSegments, repairCorruptedLatexControlChars, splitPreservingMath, stripHtmlKeepMath, svgToDataUri, truncatePreservingMath, unwrapAllClozeText } from './math-text.js';
import { buildSmartClozeFallback, deriveCardSmartHint, isBrokenOrStaleClozeSentence } from './smart-hints.js';

/**
 * Escapa comandos LaTeX mal escapados dentro de strings JSON antes do JSON.parse
 * (ex: "$\Delta S = \frac{a}{b}$" -> "$\\Delta S = \\frac{a}{b}$").
 */
/**
 * Converte erro de `JSON.parse` em mensagem clara com linha, coluna e trecho contextual (D4).
 */
export function describeJsonSyntaxError(sourceText = '', err) {
  const rawMsg = String(err?.message || 'erro de sintaxe');
  const text = String(sourceText || '');
  if (!text) return `JSON vazio (${rawMsg}).`;

  let pos = -1;
  const posMatch = rawMsg.match(/position\s+(\d+)/i);
  if (posMatch) {
    pos = Number(posMatch[1]);
  }
  const lineColMatch = rawMsg.match(/line\s+(\d+)\s+column\s+(\d+)/i);
  let lineNum = lineColMatch ? Number(lineColMatch[1]) : 0;
  let colNum = lineColMatch ? Number(lineColMatch[2]) : 0;

  if ((!lineNum || !colNum) && pos >= 0 && pos <= text.length) {
    lineNum = 1;
    colNum = 1;
    for (let i = 0; i < pos; i++) {
      if (text.charCodeAt(i) === 10) {
        lineNum++;
        colNum = 1;
      } else {
        colNum++;
      }
    }
  }

  if (lineNum > 0) {
    const lines = text.split('\n');
    const offendingLine = String(lines[lineNum - 1] || '').slice(0, 120);
    return `JSON inválido na linha ${lineNum}, coluna ${colNum || 1}: verifique vírgulas, chaves ou aspas próximas de \`${offendingLine.trim()}\`.`;
  }

  return `JSON inválido: verifique vírgulas, chaves ou aspas (${rawMsg}).`;
}

function sanitizeUnescapedLatexInJson(rawJson = '') {
  // Substitui \ seguido de comando ou escape LaTeX (quando não precedido por outra \) dentro do JSON
  return rawJson
    .replace(/(?<!\\)\\([%$&#_{},;! ])/g, '\\\\$1')
    .replace(
      /(?<!\\)\\(Delta|Gamma|Lambda|Omega|Phi|Pi|Psi|Sigma|Theta|Upsilon|Xi|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|frac|dfrac|tfrac|sqrt|sum|prod|int|oint|lim|infty|partial|nabla|pm|mp|times|div|cdot|ast|star|circ|bullet|leq|le|geq|ge|neq|ne|approx|equiv|cong|sim|propto|rightarrow|leftarrow|leftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|implies|iff|impliedby|to|mapsto|vec|hat|bar|tilde|dot|ddot|overline|underline|overbrace|underbrace|left|right|big|Big|text|mathrm|mathbf|mathit|mathsf|mathcal|mathbb|sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|ln|log|exp|deg|det|dim|ker|hom|arg|min|max|sup|inf|binom|choose|forall|exists|in|notin|subset|subseteq|cup|cap|emptyset|therefore|because|angle|perp|parallel|triangle)\b/g,
      '\\\\$1',
    );
}

function tryParseAiGeneratedPack(rawText = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;

  let candidate = '';
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    candidate = fenceMatch[1].trim();
  } else if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    candidate = trimmed;
  } else {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace && trimmed.includes('"cards"')) {
      candidate = trimmed.slice(firstBrace, lastBrace + 1);
    }
  }

  if (!candidate) return null;

  let parsed;
  try {
    parsed = JSON.parse(sanitizeUnescapedLatexInJson(candidate));
  } catch {
    try {
      parsed = JSON.parse(candidate);
    } catch {
      return null;
    }
  }

  const rawCards = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.cards)
      ? parsed.cards
      : null;

  if (!rawCards || rawCards.length === 0) return null;

  const deckMeta = (!Array.isArray(parsed) && parsed.deck) || {};

  const normalizedCards = rawCards
    .filter(
      (c) =>
        c &&
        (c.front ||
          c.question ||
          c.title ||
          c.html_content ||
          c.html ||
          c.interactive_html ||
          c.content_html),
    )
    .map((c, idx) => {
      let rawHtmlContent = repairCorruptedLatexControlChars(
        String(
          c.html_content ||
            c.html ||
            c.interactive_html ||
            c.content_html ||
            c.lab_html ||
            c.html_code ||
            '',
        ).trim(),
      );
      const rawCssContent = String(c.css_content || c.css || '').trim();
      const rawJsContent = String(c.js_content || c.js || '').trim();

      let rawBackInput = String(c.back || c.answer || '').trim();
      const backHasInteractiveDom =
        /<(button|input|select|script|canvas|iframe|details)\b|data-correct\s*=|data-answer\s*=/i.test(
          rawBackInput,
        );
      const backHasAnyHtml = /<\/?[a-zA-Z][^>]*>/.test(rawBackInput);

      // Se a IA colocou HTML interativo dentro de "back" (ou marcou html_interactive e pôs o HTML em "back"),
      // transfere automaticamente para html_content e extrai um resumo limpo para "back"!
      if (
        !rawHtmlContent &&
        (backHasInteractiveDom || (c.card_type === 'html_interactive' && backHasAnyHtml))
      ) {
        rawHtmlContent = repairCorruptedLatexControlChars(rawBackInput);
        const correctMatch = rawBackInput.match(
          /<[^>]*data-correct\s*=\s*["'](?:true|1)["'][^>]*>([\s\S]*?)<\/[a-zA-Z0-9]+>/i,
        );
        rawBackInput = correctMatch
          ? stripHtmlKeepMath(correctMatch[1])
          : stripHtmlKeepMath(rawBackInput) || 'Exercício concluído com sucesso';
      }

      const isHtml =
        c.card_type === 'html_interactive' ||
        c.visual_format === 'interactive_lab' ||
        c.visual_format === 'mindmap' ||
        Boolean(rawHtmlContent);

      const rawFrontInput = String(
        c.front || c.question || c.title || `Questão #${idx + 1}`,
      ).trim();
      const frontHasClozeSyntax = /\{\{c\d+::/i.test(rawFrontInput);
      const frontClozeSegs = frontHasClozeSyntax
        ? parseClozeSegments(rawFrontInput).filter((s) => s.type === 'cloze')
        : [];

      // Se a frente já veio em sintaxe Cloze (`{{c1::resposta}}`), mascara a lacuna na frente
      // (em vez de revelar a resposta!) e preserva `rawFrontInput` como `cloze_sentence`!
      const front = frontHasClozeSyntax
        ? maskClozeAsBlank(rawFrontInput)
        : unwrapAllClozeText(rawFrontInput);

      // Preserva `{{c1}}` + `{{c2}}` no verso caso seja um cartão de resolução em etapas!
      const backStepNums = new Set(
        [...String(rawBackInput || '').matchAll(/\{\{c(\d+)::/gi)].map((m) => Number(m[1])),
      );
      const fallbackBackFromCloze =
        frontClozeSegs.length > 0 ? frontClozeSegs.map((s) => s.answer).join(' · ') : '';
      const back =
        backStepNums.size >= 2
          ? repairCorruptedLatexControlChars(rawBackInput)
          : unwrapAllClozeText(
              String(
                rawBackInput || fallbackBackFromCloze || c.title || 'Concluído com sucesso',
              ).trim(),
            );
      const cleanBackPlain = stripHtmlKeepMath(unwrapAllClozeText(back)) || unwrapAllClozeText(back);
      const title = truncatePreservingMath(
        unwrapAllClozeText(String(c.title || rawFrontInput).trim()),
        56,
      );

      const resolvedImage = svgToDataUri(c.image_url || c.image_svg || c.image || '');
      const imageCaption = String(c.image_caption || '').trim();

      const explicitQuizAnswer = repairCorruptedLatexControlChars(
        unwrapAllClozeText(String(c.quiz_answer || c.short_answer || '').trim()),
      );
      const coreBackOnly = extractCoreAnswerOnly(back);
      const thesisBackOnly = extractQuizThesisLine(back, explicitQuizAnswer);
      const defaultBlocks = buildCompleteWordBankBlocks(thesisBackOnly || coreBackOnly, 10);

      const distractors = Array.isArray(c.distractors)
        ? c.distractors
            .map((d) => repairCorruptedLatexControlChars(String(d).trim()))
            .filter(Boolean)
        : [];
      while (distractors.length < 3) {
        distractors.push(`Alternativa incorreta #${distractors.length + 1}`);
      }

      const rawCorrectBlocks =
        Array.isArray(c.word_bank?.correctBlocks) && c.word_bank.correctBlocks.length > 0
          ? mergeBrokenMathBlocks(
              c.word_bank.correctBlocks.map((b) =>
                stripHtmlKeepMath(repairCorruptedLatexControlChars(String(b))),
              ),
            )
          : defaultBlocks;

      const distractorBlocks =
        Array.isArray(c.word_bank?.distractorBlocks) && c.word_bank.distractorBlocks.length > 0
          ? mergeBrokenMathBlocks(
              c.word_bank.distractorBlocks.map((b) =>
                stripHtmlKeepMath(repairCorruptedLatexControlChars(String(b))),
              ),
            )
          : [];

      const smartCloze = buildSmartClozeFallback({
        front,
        title,
        back,
        quiz_answer: explicitQuizAnswer,
      });
      const clozeTarget = repairCorruptedLatexControlChars(
        String(
          c.cloze_target ||
            (frontClozeSegs[0]?.answer || '') ||
            smartCloze.target ||
            cleanBackPlain,
        ).trim(),
      );
      const candidateClozeRaw = repairCorruptedLatexControlChars(
        String(
          c.cloze_sentence ||
            (frontHasClozeSyntax ? rawFrontInput : smartCloze.sentence),
        ).trim(),
      );
      const clozeRawSentence =
        !frontHasClozeSyntax &&
        c.note_type !== 'cloze' &&
        isBrokenOrStaleClozeSentence(candidateClozeRaw, {
          front,
          title,
          back,
          quiz_answer: explicitQuizAnswer,
        })
          ? smartCloze.sentence
          : candidateClozeRaw;
      // Extrai o alvo real da lacuna caso cloze_sentence tenha {{c1::...}} com LaTeX e chaves aninhadas!
      const parsedCloze = parseClozeSegments(clozeRawSentence).find((s) => s.type === 'cloze');
      const finalClozeTarget = stripHtmlKeepMath(
        parsedCloze?.answer || unwrapAllClozeText(clozeTarget),
      );
      const clozeSentence = clozeRawSentence;

      const baseTags = Array.isArray(c.tags)
        ? c.tags.map((t) => String(t).toLowerCase().trim().replace(/\s+/g, '-')).filter(Boolean)
        : ['estudo'];

      if (c.visual_format === 'mindmap' && !baseTags.includes('mapa-mental')) {
        baseTags.push('mapa-mental');
      }
      if (c.visual_format === 'code_or_formula' && !baseTags.includes('codigo-formula')) {
        baseTags.push('codigo-formula');
      }
      const isDedicatedCloze =
        c.note_type === 'cloze' ||
        frontHasClozeSyntax ||
        baseTags.includes('modo-cloze');
      if (isDedicatedCloze && !baseTags.includes('modo-cloze')) {
        baseTags.push('modo-cloze');
      }

      // Normaliza variações dinâmicas de questões práticas (anti-decoreba de números!)
      const normalizedVariants = Array.isArray(c.variants)
        ? c.variants
            .map((v) => ({
              front: unwrapAllClozeText(
                repairCorruptedLatexControlChars(String(v?.front || '').trim()),
              ),
              back: unwrapAllClozeText(
                repairCorruptedLatexControlChars(String(v?.back || '').trim()),
              ),
              mental_answer: unwrapAllClozeText(
                repairCorruptedLatexControlChars(
                  String(v?.mental_answer || v?.short_answer || '').trim(),
                ),
              ),
              quiz_answer: unwrapAllClozeText(
                repairCorruptedLatexControlChars(String(v?.quiz_answer || '').trim()),
              ),
              cloze_sentence: repairCorruptedLatexControlChars(
                String(v?.cloze_sentence || '').trim(),
              ),
              cloze_target: unwrapAllClozeText(
                repairCorruptedLatexControlChars(String(v?.cloze_target || '').trim()),
              ),
              distractors: Array.isArray(v?.distractors)
                ? v.distractors
                    .map((d) =>
                      unwrapAllClozeText(
                        repairCorruptedLatexControlChars(String(d || '').trim()),
                      ),
                    )
                    .filter(Boolean)
                    .slice(0, 3)
                : [],
            }))
            .filter((v) => v.front && v.back)
            .slice(0, 8)
        : [];

      // Normaliza Etapas Mentais (`mental_steps`) para questões complexas / resoluções longas
      const normalizedMentalSteps = Array.isArray(c.mental_steps || c.steps)
        ? (c.mental_steps || c.steps)
            .map((st, stIdx) => {
              if (!st || typeof st !== 'object') return null;
              const prompt = unwrapAllClozeText(
                repairCorruptedLatexControlChars(
                  String(st.prompt || st.question || st.front || `Etapa ${stIdx + 1}`).trim(),
                ),
              );
              const answer = unwrapAllClozeText(
                repairCorruptedLatexControlChars(
                  String(st.answer || st.mental_answer || st.back || '').trim(),
                ),
              );
              if (!prompt || !answer) return null;
              return {
                prompt,
                answer,
                hint: unwrapAllClozeText(
                  repairCorruptedLatexControlChars(String(st.hint || '').trim()),
                ),
                distractors: Array.isArray(st.distractors)
                  ? st.distractors
                      .map((d) =>
                        unwrapAllClozeText(
                          repairCorruptedLatexControlChars(String(d || '').trim()),
                        ),
                      )
                      .filter(Boolean)
                      .slice(0, 3)
                  : [],
              };
            })
            .filter(Boolean)
            .slice(0, 8)
        : [];

      const explicitMentalAnswer = unwrapAllClozeText(
        repairCorruptedLatexControlChars(
          String(c.mental_answer || c.short_answer || '').trim(),
        ),
      );
      const isMentalSpeed = Boolean(
        c.is_mental_speed ||
          explicitMentalAnswer ||
          normalizedMentalSteps.length >= 2 ||
          baseTags.includes('speed-mental') ||
          baseTags.includes('mental-speed') ||
          baseTags.includes('de-cabeca'),
      );
      if (isMentalSpeed && !baseTags.includes('speed-mental')) {
        baseTags.push('speed-mental');
      }

      // Normaliza Mapa Mental de Lacunas (`mindmap_cloze`) para Humanas / Biologia / Geral
      let normalizedMindmap = null;
      if (
        c.mindmap &&
        typeof c.mindmap === 'object' &&
        Array.isArray(c.mindmap.branches) &&
        c.mindmap.branches.length > 0
      ) {
        normalizedMindmap = {
          root: repairCorruptedLatexControlChars(String(c.mindmap.root || title).trim()),
          branches: c.mindmap.branches
            .map((b, bIdx) => ({
              relation: repairCorruptedLatexControlChars(
                String(b?.relation || `Ramo ${bIdx + 1}`).trim(),
              ),
              label: repairCorruptedLatexControlChars(String(b?.label || b?.title || '').trim()),
              subnodes: Array.isArray(b?.subnodes)
                ? b.subnodes
                    .map((s) => repairCorruptedLatexControlChars(String(s || '').trim()))
                    .filter(Boolean)
                : [],
            }))
            .filter((b) => b.label),
        };
        if (normalizedMindmap.branches.length === 0) normalizedMindmap = null;
      }

      // Normaliza Estrutura Espacial 3D Interativa (`molecule_3d`) para Química
      let normalizedMolecule3d = null;
      if (c.molecule_3d && typeof c.molecule_3d === 'object') {
        const rawAtoms = Array.isArray(c.molecule_3d.atoms)
          ? c.molecule_3d.atoms
              .map((a) => ({
                el: String(a?.el || a?.element || 'C').trim(),
                x: Number(a?.x || 0),
                y: Number(a?.y || 0),
                z: Number(a?.z || 0),
                chiral: Boolean(a?.chiral),
                label: a?.label ? String(a.label) : '',
              }))
              .slice(0, 60)
          : [];
        const rawBonds = Array.isArray(c.molecule_3d.bonds)
          ? c.molecule_3d.bonds
              .map((bd) =>
                Array.isArray(bd)
                  ? [Number(bd[0] || 0), Number(bd[1] || 0), Number(bd[2] || 1)]
                  : [Number(bd?.a || 0), Number(bd?.b || 0), Number(bd?.order || 1)],
              )
              .filter(([a, b]) => a >= 0 && b >= 0 && a !== b)
          : [];
        if (rawAtoms.length >= 2 || c.molecule_3d.preset) {
          normalizedMolecule3d = {
            name: String(c.molecule_3d.name || title).trim(),
            formula: String(c.molecule_3d.formula || '').trim(),
            geometry_note: repairCorruptedLatexControlChars(
              String(c.molecule_3d.geometry_note || '').trim(),
            ),
            preset: String(c.molecule_3d.preset || '').trim(),
            atoms: rawAtoms,
            bonds: rawBonds,
          };
        }
      }

      const bestMode = String(
        c.best_mode || c.preferred_mode || (frontHasClozeSyntax ? 'cloze' : ''),
      )
        .toLowerCase()
        .trim();
      if (bestMode === 'flashcard' && !baseTags.includes('modo-flashcard')) {
        baseTags.push('modo-flashcard');
      } else if (bestMode === 'cloze' && !baseTags.includes('modo-cloze')) {
        baseTags.push('modo-cloze');
      } else if (bestMode === 'quiz' && !baseTags.includes('modo-quiz')) {
        baseTags.push('modo-quiz');
      } else if (bestMode === 'word_bank' && !baseTags.includes('modo-blocos')) {
        baseTags.push('modo-blocos');
      } else if (
        (bestMode === 'mindmap_cloze' || bestMode === 'mindmap' || normalizedMindmap) &&
        !baseTags.includes('modo-mapa-lacuna')
      ) {
        if (normalizedMindmap) {
          baseTags.push('modo-mapa-lacuna');
          if (!baseTags.includes('mapa-mental')) baseTags.push('mapa-mental');
        }
      }
      if (normalizedMolecule3d && !baseTags.includes('quimica-3d')) {
        baseTags.push('quimica-3d');
      }
      if (normalizedVariants.length > 0 && !baseTags.includes('valores-dinamicos')) {
        baseTags.push('valores-dinamicos');
      }

      const looksLikePracticeQuestion =
        Boolean(c.is_question) ||
        /^(pr[áa]tica|quest[ãa]o|exerc[íi]cio|exemplo\s*pr[áa]tico|desafio)\b/i.test(title) ||
        baseTags.some((t) => /^(questao|questão|pratica|prática|exercicio|exercício)/.test(t));
      if (looksLikePracticeQuestion && !baseTags.includes('questao-pratica')) {
        baseTags.push('questao-pratica');
      }

      const explanationText = unwrapAllClozeText(
        String(c.explanation || `${title}: ${cleanBackPlain}.`),
      );

      // Garantia absoluta contra caixa branca vazia: se for html_interactive e não veio html_content,
      // sintetiza automaticamente o laboratório interativo completo a partir da pergunta e alternativas!
      const finalHtmlContent =
        isHtml && !rawHtmlContent
          ? buildFallbackInteractiveHtml({
              title,
              front,
              back: cleanBackPlain,
              distractors: distractors.slice(0, 3),
              explanation: explanationText,
            })
          : rawHtmlContent;

      return {
        card_type: isHtml ? 'html_interactive' : 'guided_concept',
        note_type: isDedicatedCloze ? 'cloze' : String(c.note_type || 'basic'),
        visual_format: String(c.visual_format || (isHtml ? 'interactive_lab' : 'duolingo')),
        title,
        front,
        back:
          normalizedMentalSteps.length >= 2 && !/---\s*passo\s*---/i.test(back)
            ? `${normalizedMentalSteps
                .map((st, i) => `${i + 1}) ${st.prompt} → ${st.answer}`)
                .join(' ---passo--- ')} ---passo--- ${back}`
            : back,
        is_mental_speed: isMentalSpeed,
        mental_answer: explicitMentalAnswer || '',
        mental_steps: normalizedMentalSteps,
        quiz_answer: explicitQuizAnswer || '',
        image_url: resolvedImage,
        image_caption: imageCaption,
        match_left: unwrapAllClozeText(String(c.match_left || front || title)).trim(),
        match_right: unwrapAllClozeText(String(c.match_right || thesisBackOnly || coreBackOnly)).trim(),
        explanation: explanationText,
        mnemonic: unwrapAllClozeText(String(c.mnemonic || '')),
        hint: deriveCardSmartHint(
          {
            hint: c.hint,
            mnemonic: c.mnemonic,
            back,
            explanation: c.explanation || '',
          },
          1,
        ),
        cloze_sentence: clozeSentence,
        cloze_target: finalClozeTarget,
        audio_lang: String(c.audio_lang || ''),
        audio_text: String(c.audio_text || ''),
        distractors: distractors.slice(0, 3),
        word_bank: {
          correctBlocks: rawCorrectBlocks,
          distractorBlocks: distractorBlocks.slice(0, 4),
        },
        html_content: finalHtmlContent,
        css_content: rawCssContent,
        js_content: rawJsContent,
        variants: normalizedVariants,
        mindmap: normalizedMindmap,
        molecule_3d: normalizedMolecule3d,
        tags: baseTags,
      };
    });

  if (normalizedCards.length === 0) return null;

  return {
    isAiPack: true,
    deckMeta: {
      title: deckMeta.title || '',
      description: deckMeta.description || 'Unidade simplificada com 100% de cobertura.',
      category: deckMeta.category || 'Estudo Estruturado',
      icon: deckMeta.icon || '🧠',
      color: deckMeta.color || '#7c3aed',
    },
    coverageSummary: Array.isArray(parsed?.coverage_summary) ? parsed.coverage_summary : [],
    cards: normalizedCards,
  };
}

registerOnAG({ sanitizeUnescapedLatexInJson, tryParseAiGeneratedPack });
export { sanitizeUnescapedLatexInJson, tryParseAiGeneratedPack };
