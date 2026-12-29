import { Icons, React, jsx, registerOnAG } from '../env.js';
import { parseClozeSegments, stripHtmlKeepMath, unwrapAllClozeText } from '../core/math-text.js';
import {
  isCoherentSiblingDistractor,
  synthesizeCoherentQuestionDistractors,
} from '../core/smart-hints.js';
import { RichMathText } from './rich-math-text.js';

const { useEffect, useMemo, useState } = React;
const { Check, CheckCircle2, GitBranch, Info, RotateCcw, Sparkles, X } = Icons;

const BRANCH_THEMES = [
  {
    branchCls: 'ag-mm-branch-indigo',
    badge: 'bg-indigo-600 text-white',
    dot: 'bg-indigo-500',
  },
  {
    branchCls: 'ag-mm-branch-emerald',
    badge: 'bg-emerald-600 text-white',
    dot: 'bg-emerald-500',
  },
  {
    branchCls: 'ag-mm-branch-amber',
    badge: 'bg-amber-600 text-white',
    dot: 'bg-amber-500',
  },
  {
    branchCls: 'ag-mm-branch-sky',
    badge: 'bg-sky-600 text-white',
    dot: 'bg-sky-500',
  },
  {
    branchCls: 'ag-mm-branch-rose',
    badge: 'bg-rose-600 text-white',
    dot: 'bg-rose-500',
  },
];

const CARICATURE_DISTRACTOR_RE =
  /\b(roma antiga|imp[eé]rio romano|idade da pedra|pr[eé]-hist[oó]ri|extraterrestre|alien[ií]gena|nunca existiu|rejeitava todo debate|opini[oõ]es id[eê]nticas|apenas uma pessoa|magia|feiti[cç]aria)\b/i;

function shuffleDeterministic(items, seed = 1) {
  const arr = [...items];
  let s = Math.max(1, Math.abs(Number(seed) || 1));
  for (let i = arr.length - 1; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function normalizeForCompare(str = '') {
  return stripHtmlKeepMath(unwrapAllClozeText(String(str || '')))
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitCleanStudyLines(rawText = '') {
  return String(rawText || '')
    .split(/<br\s*\/?>|\n/gi)
    .map((l) =>
      stripHtmlKeepMath(unwrapAllClozeText(l))
        .replace(/^[•▪▸‣\-*]+\s*/, '')
        .replace(/^\d+[.)]\s*/, '')
        .trim(),
    )
    .filter((l) => l.length >= 4);
}

/**
 * Garante um Mapa Mental completo, didático e em palavras claras:
 * - Se o cartão já tiver `card.mindmap.branches`, preserva as lacunas originais
 *   e complementa ramos esparsos (< 3 ramos) com contexto útil que NÃO entregue as respostas.
 * - Se o cartão não tiver `card.mindmap`, sintetiza ramos completos a partir de
 *   `back`, `explanation` e `mnemonic`.
 */
function resolveCardMindMap(card) {
  const backLines = splitCleanStudyLines(card?.back || '');
  const explanationText = stripHtmlKeepMath(unwrapAllClozeText(String(card?.explanation || '')))
    .replace(/\s+/g, ' ')
    .trim();
  const mnemonicText = stripHtmlKeepMath(unwrapAllClozeText(String(card?.mnemonic || '')))
    .replace(/\s+/g, ' ')
    .trim();

  let rawMindmapObj = card?.mindmap;
  if (typeof rawMindmapObj === 'string' && rawMindmapObj.trim().startsWith('{')) {
    try {
      rawMindmapObj = JSON.parse(rawMindmapObj);
    } catch {
      rawMindmapObj = null;
    }
  }
  const rawBranchesList = Array.isArray(rawMindmapObj?.branches)
    ? rawMindmapObj.branches
    : Array.isArray(rawMindmapObj?.nodes)
      ? rawMindmapObj.nodes
      : [];

  if (rawBranchesList.length > 0) {
    const baseBranches = rawBranchesList
      .map((b, idx) => {
        if (!b) return null;
        if (typeof b === 'string' || typeof b === 'number') {
          const txt = String(b).trim();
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
          const rel = String(b.relation || b.title || `Ponto ${idx + 1}`).trim() || `Ponto ${idx + 1}`;
          const lbl = String(b.label ?? b.text ?? b.value ?? '').trim();
          const subs = Array.isArray(b.subnodes)
            ? b.subnodes.map((s) => String(s ?? '').trim()).filter(Boolean)
            : typeof b.subnodes === 'string' && b.subnodes.trim()
              ? b.subnodes.split(/[\n;]+/).map((s) => s.trim()).filter(Boolean)
              : [];
          if (!lbl && subs.length === 0) return null;
          return {
            relation: rel,
            label: lbl || subs[0] || '',
            subnodes: lbl ? subs : subs.slice(1),
          };
        }
        return null;
      })
      .filter(Boolean);

    if (baseBranches.length > 0) {

    // Coleta os alvos das lacunas para nunca dar spoiler ao enriquecer ramos curtos
    const secretTargets = [];
    baseBranches.forEach((b) => {
      [b.label, ...(b.subnodes || [])].forEach((txt) => {
        parseClozeSegments(txt).forEach((seg) => {
          if (seg.type === 'cloze' && seg.answer) {
            const normAns = normalizeForCompare(seg.answer);
            if (normAns.length >= 4) secretTargets.push(normAns);
          }
        });
      });
    });

    const existingNormBlob = normalizeForCompare(
      baseBranches.map((b) => `${b.relation} ${b.label} ${(b.subnodes || []).join(' ')}`).join(' '),
    );

    const isSafeNonSpoiler = (candidate) => {
      const normCand = normalizeForCompare(candidate);
      if (normCand.length < 18) return false;
      if (existingNormBlob.includes(normCand.slice(0, Math.min(28, normCand.length)))) return false;
      return !secretTargets.some((ans) => {
        if (normCand.includes(ans)) return true;
        const ansTokens = ans.split(' ').filter((w) => w.length >= 5);
        if (ansTokens.length === 0) return false;
        const hits = ansTokens.filter((w) => normCand.includes(w)).length;
        return hits >= Math.ceil(ansTokens.length * 0.6);
      });
    };

    const enrichedBranches = [...baseBranches];
    if (enrichedBranches.length < 3) {
      const candidateExtras = [
        ...backLines.slice(1),
        ...explanationText.split(/(?<=[.!?])\s+/).map((s) => s.trim()),
      ].filter(isSafeNonSpoiler);

      if (candidateExtras.length > 0) {
        const firstExtra = candidateExtras[0];
        const colonIdx = firstExtra.indexOf(':');
        const hasShortPrefix = colonIdx > 2 && colonIdx < 34;
        enrichedBranches.push({
          relation: hasShortPrefix ? firstExtra.slice(0, colonIdx).trim() : 'Contexto na prática',
          label: hasShortPrefix ? firstExtra.slice(colonIdx + 1).trim() : firstExtra,
          subnodes: candidateExtras.slice(1, 3),
        });
      }
    }

      return {
        root:
          String(rawMindmapObj?.root || '').trim() ||
          card?.title ||
          unwrapAllClozeText(card?.front || 'Conceito Central'),
        branches: enrichedBranches,
      };
    }
  }

  if (backLines.length >= 2) {
    const branches = backLines.slice(0, 4).map((line, idx) => {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 1 && colonIdx < 42) {
        const rel = line.slice(0, colonIdx).trim();
        const val = line.slice(colonIdx + 1).trim();
        return {
          relation: rel,
          label: idx < 2 ? `{{c${idx + 1}::${val}}}` : val,
          subnodes: [],
        };
      }
      const fallbackRel =
        idx === 0
          ? 'Ideia principal'
          : idx === 1
            ? 'Como funciona'
            : idx === 2
              ? 'Consequência prática'
              : 'Detalhe essencial';
      return {
        relation: fallbackRel,
        label: idx < 2 ? `{{c${idx + 1}::${line}}}` : line,
        subnodes: [],
      };
    });

    if (explanationText && branches.length < 4) {
      const firstExpSentence = explanationText.split(/(?<=[.!?])\s+/)[0]?.trim() || '';
      if (
        firstExpSentence.length >= 20 &&
        normalizeForCompare(firstExpSentence) !== normalizeForCompare(backLines[0])
      ) {
        branches.push({
          relation: 'Ponto de atenção',
          label: firstExpSentence,
          subnodes: mnemonicText ? [`Resumo rápido: ${mnemonicText}`] : [],
        });
      }
    }

    return {
      root: card?.title || unwrapAllClozeText(card?.front || 'Conceito Central'),
      branches,
    };
  }

  const singleThesis = unwrapAllClozeText(String(card?.quiz_answer || backLines[0] || '')).trim();
  if (singleThesis && (explanationText || mnemonicText || singleThesis.includes(';'))) {
    const branches = [
      {
        relation: 'Ideia principal',
        label: `{{c1::${singleThesis}}}`,
        subnodes: [],
      },
    ];
    if (explanationText && normalizeForCompare(explanationText) !== normalizeForCompare(singleThesis)) {
      const expParts = explanationText
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      branches.push({
        relation: 'Por que isso acontece',
        label: expParts[0] || explanationText,
        subnodes: expParts.slice(1, 3),
      });
    }
    if (mnemonicText) {
      branches.push({
        relation: 'Como lembrar fácil',
        label: mnemonicText,
        subnodes: [],
      });
    }
    if (branches.length >= 2) {
      return {
        root: card?.title || unwrapAllClozeText(card?.front || 'Esquema do Conceito'),
        branches,
      };
    }
  }
  return null;
}

function MindMapClozePlayer({
  card,
  previewMode = false,
  disabled = false,
  hintFillTrigger = 0,
  onSubmitResult,
}) {
  const mindmap = useMemo(() => resolveCardMindMap(card), [card]);

  const parsedMap = useMemo(() => {
    if (!mindmap) {
      return { root: '', branches: [], blanks: [] };
    }
    const blanks = [];
    let rawBranches = mindmap.branches.map((b) => ({
      relation: b.relation || 'Conexão',
      label: b.label || '',
      subnodes: Array.isArray(b.subnodes) ? [...b.subnodes] : [],
    }));
    const anyExplicitCloze = rawBranches.some(
      (b) => /\{\{c\d+::/i.test(b.label) || b.subnodes.some((sn) => /\{\{c\d+::/i.test(sn)),
    );
    if (!anyExplicitCloze && rawBranches.length > 0) {
      rawBranches = rawBranches.map((b, idx) =>
        idx < Math.min(2, rawBranches.length)
          ? {
              ...b,
              label: `{{c${idx + 1}::${unwrapAllClozeText(b.label)}}}`,
            }
          : b,
      );
    }
    const processedBranches = rawBranches.map((b, bIdx) => {
      const labelSegs = parseClozeSegments(b.label).map((seg, sIdx) => {
        if (seg.type === 'cloze') {
          const blankId = `b-${bIdx}-lbl-${sIdx}`;
          blanks.push({
            id: blankId,
            index: blanks.length + 1,
            answer: unwrapAllClozeText(seg.answer).trim(),
            hint: seg.hint || b.relation,
          });
          return {
            ...seg,
            blankId,
            blankNumber: blanks.length,
          };
        }
        return seg;
      });
      const subSegsList = b.subnodes.map((sn, snIdx) =>
        parseClozeSegments(sn).map((seg, sIdx) => {
          if (seg.type === 'cloze') {
            const blankId = `b-${bIdx}-sub-${snIdx}-${sIdx}`;
            blanks.push({
              id: blankId,
              index: blanks.length + 1,
              answer: unwrapAllClozeText(seg.answer).trim(),
              hint: seg.hint || b.relation,
            });
            return {
              ...seg,
              blankId,
              blankNumber: blanks.length,
            };
          }
          return seg;
        }),
      );
      return {
        relation: b.relation,
        labelSegs,
        subSegsList,
      };
    });
    return {
      root: unwrapAllClozeText(mindmap.root || card?.title || 'Mapa Mental'),
      branches: processedBranches,
      blanks,
    };
  }, [mindmap, card]);

  const [answers, setAnswers] = useState({});
  const [activeBlankId, setActiveBlankId] = useState(null);

  useEffect(() => {
    setAnswers({});
    setActiveBlankId(null);
  }, [card?.id, card?.front, card?.back]);

  useEffect(() => {
    if (!hintFillTrigger || disabled || previewMode || !parsedMap.blanks.length) return;
    setAnswers((prev) => {
      const nextOpen = parsedMap.blanks.find(
        (b) => normalizeForCompare(prev[b.id] || '') !== normalizeForCompare(b.answer || ''),
      );
      if (!nextOpen) return prev;
      const updated = {
        ...prev,
        [nextOpen.id]: nextOpen.answer,
      };
      const afterOpen = parsedMap.blanks.find((b) => !updated[b.id]);
      if (afterOpen) setActiveBlankId(afterOpen.id);
      return updated;
    });
  }, [hintFillTrigger, disabled, previewMode, parsedMap.blanks]);

  const currentBlankId =
    activeBlankId && parsedMap.blanks.some((bl) => bl.id === activeBlankId)
      ? activeBlankId
      : parsedMap.blanks.find((bl) => !answers[bl.id])?.id || parsedMap.blanks[0]?.id || null;

  const currentBlankNumber = useMemo(() => {
    const found = parsedMap.blanks.find((bl) => bl.id === currentBlankId);
    return found ? found.index : 1;
  }, [parsedMap.blanks, currentBlankId]);

  // Banco de opções limpo e equilibrado (prioriza alternativas reais e coerentes sem misturar tópicos)
  const optionBank = useMemo(() => {
    const correctSet = parsedMap.blanks.map((b) => b.answer).filter(Boolean);
    const primaryTarget = correctSet[0] || '';
    const avgLen =
      correctSet.length > 0
        ? correctSet.reduce((acc, s) => acc + s.length, 0) / correctSet.length
        : 45;

    const cleanOptItem = (raw) =>
      unwrapAllClozeText(
        String(raw && typeof raw === 'object' ? raw.text ?? raw.label ?? '' : raw || ''),
      )
        .replace(/<br\s*\/?>[\s\S]*/i, '')
        .replace(/^[•▪▸‣·\-*]+\s*/, '')
        .trim();

    const rawDistractorInput = Array.isArray(card?.distractors)
      ? card.distractors
      : typeof card?.distractors === 'string' && card.distractors.trim()
        ? card.distractors.split(/[\n;]+/)
        : [];
    const rawDistractors = rawDistractorInput.map(cleanOptItem).filter(Boolean);

    const siblingCandidates = (Array.isArray(card?._siblingQuizPool) ? card._siblingQuizPool : [])
      .map(cleanOptItem)
      .filter((d) => Boolean(d) && isCoherentSiblingDistractor(d, primaryTarget, card));

    const synthFallbacks = primaryTarget
      ? synthesizeCoherentQuestionDistractors(primaryTarget, card).map(cleanOptItem).filter(Boolean)
      : [];

    const cleanPrimary = rawDistractors.filter((d) => !CARICATURE_DISTRACTOR_RE.test(d));
    const distractorSource =
      cleanPrimary.length >= 2
        ? [...cleanPrimary, ...synthFallbacks]
        : [...cleanPrimary, ...synthFallbacks, ...siblingCandidates, ...rawDistractors];

    const chosenDistractors = [];
    for (const cand of distractorSource) {
      if (chosenDistractors.length >= 3) break;
      const normCand = normalizeForCompare(cand);
      if (!normCand) continue;
      const collides = [...correctSet, ...chosenDistractors].some(
        (existing) => normalizeForCompare(existing) === normCand,
      );
      if (collides) continue;
      if (chosenDistractors.length < 2 && avgLen > 24 && cand.length > avgLen * 2.4) continue;
      chosenDistractors.push(cand);
    }

    const unique = Array.from(new Set([...correctSet, ...chosenDistractors]));
    const seed = String(card?.id ?? parsedMap.root ?? 'mm')
      .split('')
      .reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    return shuffleDeterministic(unique, seed);
  }, [parsedMap, card]);

  const guidingPrompt = useMemo(() => {
    const rawFront = unwrapAllClozeText(String(card?.front || '')).trim();
    if (!rawFront) return '';
    if (normalizeForCompare(rawFront) === normalizeForCompare(parsedMap.root)) return '';
    return rawFront;
  }, [card?.front, parsedMap.root]);

  const studyBullets = useMemo(() => {
    const lines = splitCleanStudyLines(card?.back || '');
    const exp = unwrapAllClozeText(String(card?.explanation || '')).trim();
    return {
      lines,
      explanation: exp,
      hasRichSummary: lines.length >= 2 || exp.length >= 40,
    };
  }, [card?.back, card?.explanation]);

  const allFilled =
    parsedMap.blanks.length > 0 && parsedMap.blanks.every((b) => Boolean(answers[b.id]));

  function handleSelectOption(optText) {
    if (disabled || previewMode || !currentBlankId) return;
    const nextAnswers = { ...answers };
    // Se essa opção já estava em outra lacuna, move para a lacuna atual sem duplicar
    for (const [k, val] of Object.entries(nextAnswers)) {
      if (val === optText && k !== currentBlankId) {
        delete nextAnswers[k];
      }
    }
    nextAnswers[currentBlankId] = optText;
    setAnswers(nextAnswers);
    const nextEmpty = parsedMap.blanks.find((bl) => !nextAnswers[bl.id]);
    if (nextEmpty) {
      setActiveBlankId(nextEmpty.id);
    }
  }

  function handleClearSingleBlank(blankId, e) {
    if (e) e.stopPropagation();
    if (disabled || previewMode) return;
    setAnswers((prev) => {
      const copy = { ...prev };
      delete copy[blankId];
      return copy;
    });
    setActiveBlankId(blankId);
  }

  function handleVerifyMap() {
    if (!parsedMap.blanks.length || disabled) return;
    let hits = 0;
    const detailsList = [];
    for (const bl of parsedMap.blanks) {
      const chosen = (answers[bl.id] || '').trim();
      const ok = normalizeForCompare(chosen) === normalizeForCompare(bl.answer);
      if (ok) hits += 1;
      else detailsList.push(`Lacuna ${bl.index}: "${bl.answer}"`);
    }
    const accuracy = hits / parsedMap.blanks.length;
    onSubmitResult?.({
      correct: hits === parsedMap.blanks.length,
      accuracy,
      details:
        hits === parsedMap.blanks.length
          ? 'Todas as conexões do mapa mental foram preenchidas corretamente.'
          : `Você acertou ${hits} de ${parsedMap.blanks.length}. ${detailsList.join(' · ')}`,
    });
  }

  // Atalhos de teclado 1..9, Backspace e Enter para fluidez igual ao modo Quiz
  useEffect(() => {
    if (previewMode || disabled || !parsedMap.blanks.length) return undefined;
    function onKeyDown(e) {
      const tag = (e.target?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = String(e.key || '');
      if (/^[1-9]$/.test(key)) {
        const idx = Number(key) - 1;
        if (idx >= 0 && idx < optionBank.length) {
          e.preventDefault();
          e.stopPropagation();
          handleSelectOption(optionBank[idx]);
        }
      } else if (key === 'Backspace' && currentBlankId && answers[currentBlankId]) {
        e.preventDefault();
        handleClearSingleBlank(currentBlankId);
      } else if (key === 'Enter' && allFilled) {
        e.preventDefault();
        e.stopPropagation();
        handleVerifyMap();
      }
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [previewMode, disabled, parsedMap, optionBank, currentBlankId, answers, allFilled]);

  if (!mindmap || !parsedMap.branches.length) return null;

  function renderSegments(segs) {
    return segs.map((seg, i) => {
      if (seg.type !== 'cloze') {
        return jsx`<${RichMathText}
          key=${i}
          text=${seg.value} />`;
      }
      if (previewMode) {
        return jsx`<span
          key=${i}
          className="ag-mm-slot ag-mm-slot-ok">
          <${Check} className="w-3.5 h-3.5 shrink-0" />
          <${RichMathText} text=${seg.answer} />
        </span>`;
      }
      const chosen = answers[seg.blankId] || '';
      const isFocused = currentBlankId === seg.blankId && !disabled;
      const expected = parsedMap.blanks.find((b) => b.id === seg.blankId)?.answer || seg.answer;
      const isCorrect =
        disabled && chosen && normalizeForCompare(chosen) === normalizeForCompare(expected);
      const isWrong = disabled && !isCorrect;

      if (disabled) {
        if (isCorrect) {
          return jsx`<span key=${i} className="ag-mm-slot ag-mm-slot-ok">
            <${Check} className="w-3.5 h-3.5 shrink-0" />
            <span><${RichMathText} text=${chosen} /></span>
          </span>`;
        }
        if (isWrong) {
          return jsx`<span key=${i} className="inline-flex flex-wrap items-center gap-1.5 my-0.5">
            ${
              chosen &&
              jsx`<span className="ag-mm-slot ag-mm-slot-err line-through opacity-85">
                <${RichMathText} text=${chosen} />
              </span>`
            }
            <span className="ag-mm-slot ag-mm-slot-ok">
              <${Check} className="w-3.5 h-3.5 shrink-0" />
              <span><${RichMathText} text=${expected} /></span>
            </span>
          </span>`;
        }
      }

      const slotStateCls = chosen
        ? isFocused
          ? 'ag-mm-slot-active'
          : 'ag-mm-slot-filled'
        : isFocused
          ? 'ag-mm-slot-active'
          : 'ag-mm-slot-empty';

      return jsx`<button
        key=${i}
        type="button"
        onClick=${() => setActiveBlankId(seg.blankId)}
        className=${`ag-mm-slot ${slotStateCls}`}>
        <span className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0">
          ${seg.blankNumber}
        </span>
        <span>
          ${
            chosen
              ? jsx`<${RichMathText} text=${chosen} />`
              : isFocused
                ? 'Escolha uma opção abaixo'
                : 'Toque para preencher'
          }
        </span>
        ${
          chosen &&
          jsx`<span
            role="button"
            tabIndex=${0}
            title="Limpar esta lacuna"
            onClick=${(e) => handleClearSingleBlank(seg.blankId, e)}
            className="p-0.5 rounded hover:bg-indigo-200 text-indigo-700 shrink-0">
            <${X} className="w-3 h-3" />
          </span>`
        }
      </button>`;
    });
  }

  const gridColsCls =
    parsedMap.branches.length >= 3
      ? 'grid-cols-1 md:grid-cols-3'
      : 'grid-cols-1 sm:grid-cols-2';

  return jsx`<div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-sm space-y-5 animate-pop">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-1 min-w-0 flex-1">
        <div className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600">
          <${GitBranch} className="w-4 h-4" />
          <span>${previewMode ? 'Esquema Visual do Conceito' : 'Mapa Mental Interativo'}</span>
        </div>
        ${
          guidingPrompt &&
          jsx`<p className="text-sm sm:text-base font-semibold text-slate-700 leading-snug">
            <${RichMathText} text=${guidingPrompt} />
          </p>`
        }
      </div>

      ${
        !previewMode &&
        !disabled &&
        Object.keys(answers).length > 0 &&
        jsx`<button
          type="button"
          onClick=${() => {
            setAnswers({});
            setActiveBlankId(parsedMap.blanks[0]?.id || null);
          }}
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-600 inline-flex items-center gap-1 cursor-pointer shrink-0">
          <${RotateCcw} className="w-3.5 h-3.5" />
          Limpar tudo
        </button>`
      }
    </div>

    <div className="ag-mm-canvas">
      <div className="flex flex-col items-center">
        <div className="ag-mm-root">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-200 mb-0.5">
            Tema central
          </div>
          <div className="text-base sm:text-lg font-bold leading-snug">
            <${RichMathText} text=${parsedMap.root} />
          </div>
        </div>
        <div className="ag-mm-stem" />
        ${parsedMap.branches.length > 1 && jsx`<div className="ag-mm-rail" />`}
      </div>

      <div className=${`grid ${gridColsCls} gap-3.5 pt-3`}>
        ${parsedMap.branches.map((branch, bIdx) => {
          const theme = BRANCH_THEMES[bIdx % BRANCH_THEMES.length];
          return jsx`<div
            key=${bIdx}
            className=${`ag-mm-branch ${theme.branchCls}`}>
            <div className="flex items-center justify-between gap-2">
              <span className=${`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${theme.badge}`}>
                <span>${bIdx + 1}.</span>
                <span><${RichMathText} text=${branch.relation} /></span>
              </span>
            </div>

            <div className="text-sm sm:text-base font-semibold text-slate-900 leading-relaxed">
              ${renderSegments(branch.labelSegs)}
            </div>

            ${
              branch.subSegsList.length > 0 &&
              jsx`<ul className="ag-mm-sublist">
                ${branch.subSegsList.map(
                  (subSegs, sIdx) => jsx`<li
                    key=${sIdx}
                    className="flex items-start gap-2 text-xs sm:text-sm text-slate-700 leading-relaxed">
                    <span className=${`w-2 h-2 rounded-full mt-1.5 shrink-0 ${theme.dot}`} />
                    <span className="min-w-0 flex-1">${renderSegments(subSegs)}</span>
                  </li>`,
                )}
              </ul>`
            }
          </div>`;
        })}
      </div>
    </div>

    ${
      (disabled || previewMode) &&
      studyBullets.hasRichSummary &&
      jsx`<div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-2">
        <div className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-700">
          <${Info} className="w-4 h-4" />
          <span>Resumo completo em palavras simples</span>
        </div>
        ${
          studyBullets.lines.length > 0 &&
          jsx`<ul className="space-y-1.5 text-xs sm:text-sm text-slate-700 leading-relaxed">
            ${studyBullets.lines.map(
              (line, idx) => jsx`<li key=${idx} className="flex items-start gap-2">
                <span className="text-indigo-500 font-bold shrink-0">•</span>
                <span><${RichMathText} text=${line} /></span>
              </li>`,
            )}
          </ul>`
        }
      </div>`
    }

    ${
      !previewMode &&
      !disabled &&
      jsx`<div className="pt-1 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <${Sparkles} className="w-3.5 h-3.5 text-indigo-600" />
            <span>
              Preenchendo a <strong className="text-indigo-700">Lacuna ${currentBlankNumber}</strong> — escolha o conceito correto:
            </span>
          </span>
          <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-bold">
            ${Object.keys(answers).length} de ${parsedMap.blanks.length} preenchidas
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          ${optionBank.map((opt, idx) => {
            const assignedEntry = Object.entries(answers).find(([, val]) => val === opt);
            const assignedBlankObj = assignedEntry
              ? parsedMap.blanks.find((b) => b.id === assignedEntry[0])
              : null;
            const usedByCurrent = currentBlankId && answers[currentBlankId] === opt;

            const stateCls = usedByCurrent
              ? 'bg-indigo-600 text-white border-indigo-600'
              : assignedBlankObj
                ? 'bg-indigo-50 text-indigo-900 border-indigo-300 opacity-85'
                : 'btn-duo-neutral text-slate-800';

            return jsx`<button
              key=${opt}
              type="button"
              onClick=${() => handleSelectOption(opt)}
              className=${`p-3 rounded-xl border text-left text-xs sm:text-sm font-medium flex items-start gap-2.5 transition cursor-pointer ${stateCls}`}>
              <span
                className=${`w-6 h-6 rounded-md text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5 ${
                  usedByCurrent
                    ? 'bg-white/20 text-white'
                    : assignedBlankObj
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 border border-slate-200 text-slate-600'
                }`}>
                ${assignedBlankObj ? `#${assignedBlankObj.index}` : idx + 1}
              </span>
              <span className="leading-snug min-w-0 flex-1 break-words">
                <${RichMathText} text=${opt} />
              </span>
            </button>`;
          })}
        </div>

        <button
          type="button"
          disabled=${!allFilled}
          onClick=${handleVerifyMap}
          className=${`w-full py-3.5 rounded-2xl font-bold text-sm sm:text-base flex items-center justify-center gap-2 cursor-pointer ${
            allFilled ? 'btn-duo-green' : 'bg-slate-200 text-slate-400 cursor-not-allowed'
          }`}>
          <${CheckCircle2} className="w-5 h-5" />
          Confirmar resposta
        </button>
      </div>`
    }
  </div>`;
}

registerOnAG({ MindMapClozePlayer });
export { MindMapClozePlayer };
