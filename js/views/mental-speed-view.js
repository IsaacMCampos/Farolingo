/**
 * ============================================================================
 * FAROLINGO — Player "Speed Mental (De Cabeça)" (Inspirado em MatSpeed & Zetamac)
 * Arquivo: js/views/mental-speed-view.js
 * ============================================================================
 *
 * Treino contínuo/infinito (ou na quantidade exata escolhida) de questões
 * práticas e curtas a partir dos conteúdos selecionados,
 * com suporte a:
 *   - Auto-avanço instantâneo ao digitar a resposta exata (estilo Zetamac)
 *   - Validação de respostas curtas ao pressionar Enter
 *   - Sprint cronometrado opcional (60s / 120s Zetamac / 300s) ou ritmo livre
 *   - Alternância 1-clique entre Digitação, Opções Rápidas (1–4) ou Híbrido
 */

import { Icons, React, jsx, registerOnAG, triggerConfetti } from '../env.js';
import { RichMathText } from '../components/rich-math-text.js';
import {
  checkPracticalMentalAnswer,
  materializePracticalMentalQuestion,
  preparePracticalMentalPool,
} from '../core/mental-speed-engine.js';
import { formatFolderBreadcrumb } from '../utils/deck-tree.js';


const { useCallback, useEffect, useMemo, useRef, useState } = React;
const {
  ArrowLeft,
  ArrowRight,
  Clock,
  Eye,
  Flame,
  Lightbulb,
  Play,
  RotateCcw,
  Sparkles,
  Target,
  Trophy,
} = Icons;

function formatClockSeconds(totalSec = 0) {
  const s = Math.max(0, Math.floor(Number(totalSec || 0)));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

const TIMER_MODES = [
  { id: 0, label: 'Livre' },
  { id: 60, label: '60s' },
  { id: 120, label: '120s (Zetamac)' },
  { id: 300, label: '5 min' },
];

export function MentalSpeedView({ sessionData = {}, onExit }) {
  const rawPool = useMemo(
    () => preparePracticalMentalPool(sessionData.mentalCards || [], sessionData.order || 'random'),
    [sessionData.mentalCards, sessionData.order],
  );

  const initialTarget =
    sessionData.infinite || !sessionData.targetCount || Number(sessionData.targetCount) <= 0
      ? null
      : Number(sessionData.targetCount);

  const [pool, setPool] = useState(rawPool);
  const [targetCount, setTargetCount] = useState(initialTarget);
  const [customQtyDraft, setCustomQtyDraft] = useState(initialTarget ? String(initialTarget) : '');
  const [timerDurationSec, setTimerDurationSec] = useState(0); // 0 = livre progressivo
  const [elapsedMs, setElapsedMs] = useState(0);
  const droppedCards = (sessionData.mentalCards || []).length - rawPool.length;
  const [inputMode, setInputMode] = useState('typing'); // 'typing' | 'options' | 'hybrid'
  const [instantAutoAdvance, setInstantAutoAdvance] = useState(true);

  // Estado da fila contínua / infinita
  const cursorRef = useRef(rawPool.length > 0 ? 1 : 0);
  const occurrencesRef = useRef(
    rawPool.length > 0 ? { [rawPool[0].id]: 1 } : {},
  );
  const retryQueueRef = useRef([]);
  const reviewedCardIdsRef = useRef(new Set());
  const questionStartMsRef = useRef(Date.now());
  const inputRef = useRef(null);

  const [sequenceNum, setSequenceNum] = useState(1);
  const [currentItem, setCurrentItem] = useState(() =>
    rawPool.length > 0
      ? materializePracticalMentalQuestion(rawPool[0], 0, 1)
      : null,
  );
  const [typedValue, setTypedValue] = useState('');
  const [flashSuccess, setFlashSuccess] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [feedbackState, setFeedbackState] = useState(null); // null | { correct: false, chosen, note }
  const [lastSolvedItem, setLastSolvedItem] = useState(null);
  const [showLastSolution, setShowLastSolution] = useState(false);
  const [finished, setFinished] = useState(false);

  // Estatísticas ao vivo estilo MatSpeed / Zetamac
  const [solvedCount, setSolvedCount] = useState(0);
  const [wrongCount, setWrongCount] = useState(0);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const [totalSolveTimeMs, setTotalSolveTimeMs] = useState(0);
  const [missedCardMap, setMissedCardMap] = useState({});

  // Relógio que pausa automaticamente durante revisão de erro ou tela final
  const isClockPaused = Boolean(feedbackState) || finished || pool.length === 0;

  useEffect(() => {
    if (isClockPaused) return undefined;
    let last = Date.now();
    const id = setInterval(() => {
      const now = Date.now();
      const delta = Math.min(1000, Math.max(0, now - last));
      last = now;
      setElapsedMs((prev) => {
        const next = prev + delta;
        if (timerDurationSec > 0 && next >= timerDurationSec * 1000) {
          setFinished(true);
          return timerDurationSec * 1000;
        }
        return next;
      });
    }, 100);
    return () => clearInterval(id);
  }, [isClockPaused, timerDurationSec]);

  const showAnswerInput = inputMode !== 'options' || !currentItem?.options.length;
  useEffect(() => {
    if (!feedbackState && !finished && showAnswerInput) {
      const focusId = setTimeout(() => inputRef.current?.focus?.(), 20);
      return () => clearTimeout(focusId);
    }
    return undefined;
  }, [currentItem?.instanceId, feedbackState, finished, showAnswerInput]);

  const recordFirstReviewIfApplicable = useCallback(
    (cardId, correct, responseMs) => {
      if (sessionData.freeReview) return;
      if (!cardId || reviewedCardIdsRef.current.has(cardId)) return;
      reviewedCardIdsRef.current.add(cardId);
      fetch('/api/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardId,
          reviewId: `${sessionData.sessionId || 'mental-speed'}:${cardId}`,
          rating: correct ? 3 : 1,
          correct,
          mode: 'typing',
          responseTimeMs: Math.max(500, Math.round(responseMs || 3000)),
        }),
      }).catch(() => {});
    },
    [sessionData.freeReview, sessionData.sessionId],
  );

  const pullNextQuestion = useCallback(
    (nextSeq, activePool = pool) => {
      if (!activePool.length) {
        setCurrentItem(null);
        return;
      }
      let chosenCard = null;
      if (retryQueueRef.current.length > 0 && nextSeq % 3 === 0) {
        chosenCard = retryQueueRef.current.shift();
      } else {
        const idx = cursorRef.current % activePool.length;
        cursorRef.current += 1;
        chosenCard = activePool[idx];
      }

      const prevOcc = Number(occurrencesRef.current[chosenCard.id] || 0);
      occurrencesRef.current[chosenCard.id] = prevOcc + 1;

      setSequenceNum(nextSeq);
      setCurrentItem(materializePracticalMentalQuestion(chosenCard, prevOcc, nextSeq));
      setTypedValue('');
      setShowHint(false);
      setFeedbackState(null);
      setShowLastSolution(false);
      questionStartMsRef.current = Date.now();
    },
    [pool],
  );

  const restartRun = useCallback(
    (customPool = rawPool, nextTimerSec = timerDurationSec, nextTarget = targetCount) => {
      const freshPool = preparePracticalMentalPool(customPool, 'random');
      setPool(freshPool);
      cursorRef.current = 1;
      occurrencesRef.current = freshPool[0] ? { [freshPool[0].id]: 1 } : {};
      retryQueueRef.current = [];
      setSolvedCount(0);
      setWrongCount(0);
      setStreak(0);
      setBestStreak(0);
      setElapsedMs(0);
      setTotalSolveTimeMs(0);
      setMissedCardMap({});
      setFinished(false);
      setFeedbackState(null);
      setLastSolvedItem(null);
      setShowLastSolution(false);
      setTimerDurationSec(nextTimerSec);
      setTargetCount(nextTarget);
      setSequenceNum(1);
      setTypedValue('');
      questionStartMsRef.current = Date.now();
      setCurrentItem(
        freshPool[0]
          ? materializePracticalMentalQuestion(freshPool[0], 0, 1)
          : null,
      );
    },
    [rawPool, timerDurationSec, targetCount],
  );

  const activePrompt = currentItem?.front || '';
  const activeAnswer = currentItem?.shortAnswer || '';
  const activeOptions = currentItem?.options || [];
  const activeHint = currentItem?.hint || '';

  const completeCorrectQuestion = useCallback(() => {
    if (!currentItem) return;

    const spentMs = Math.max(250, Date.now() - questionStartMsRef.current);
    const nextSolved = solvedCount + 1;
    const nextStreak = streak + 1;
    setSolvedCount(nextSolved);
    setStreak(nextStreak);
    setBestStreak((b) => Math.max(b, nextStreak));
    setTotalSolveTimeMs((t) => t + spentMs);
    setLastSolvedItem(currentItem);
    setFlashSuccess(true);
    setTimeout(() => setFlashSuccess(false), 240);

    recordFirstReviewIfApplicable(currentItem.cardId, true, spentMs);

    if (targetCount !== null && nextSolved >= targetCount) {
      setFinished(true);
      triggerConfetti?.({ particleCount: 70, spread: 65, origin: { y: 0.6 } });
      return;
    }

    pullNextQuestion(sequenceNum + 1);
  }, [
    currentItem,
    solvedCount,
    streak,
    targetCount,
    sequenceNum,
    recordFirstReviewIfApplicable,
    pullNextQuestion,
  ]);

  const registerMistake = useCallback(
    (chosenLabel = '') => {
      if (!currentItem) return;
      const spentMs = Math.max(400, Date.now() - questionStartMsRef.current);
      setWrongCount((w) => w + 1);
      setStreak(0);
      const sourceCard = pool.find((c) => c.id === currentItem.cardId);
      if (sourceCard) {
        retryQueueRef.current.push(sourceCard);
        setMissedCardMap((prev) => ({ ...prev, [sourceCard.id]: sourceCard }));
      }
      recordFirstReviewIfApplicable(currentItem.cardId, false, spentMs);
      setFeedbackState({
        correct: false,
        chosen: chosenLabel,
      });
    },
    [currentItem, pool, recordFirstReviewIfApplicable],
  );

  function handleTypingChange(e) {
    const val = e.target.value;
    setTypedValue(val);

    if (!currentItem || feedbackState) return;
    if (instantAutoAdvance && checkPracticalMentalAnswer(val, currentItem, { instant: true })) {
      completeCorrectQuestion();
    }
  }

  function handleTypingSubmit(e) {
    e?.preventDefault?.();
    if (!currentItem) return;
    if (feedbackState) {
      pullNextQuestion(sequenceNum + 1);
      return;
    }
    if (!typedValue.trim()) return;

    if (checkPracticalMentalAnswer(typedValue, currentItem)) {
      completeCorrectQuestion();
    } else {
      registerMistake(typedValue.trim());
    }
  }

  function handleOptionPick(opt) {
    if (!currentItem || feedbackState) return;
    if (opt.isCorrect) {
      completeCorrectQuestion();
    } else {
      registerMistake(opt.text);
    }
  }

  // Atalhos de teclado globais (1..4 para opções quando não estiver digitando números, Enter/Espaço após erro, Esc para sair)
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape') {
        onExit?.();
        return;
      }
      if (finished) return;
      if (feedbackState && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        pullNextQuestion(sequenceNum + 1);
        return;
      }
      const tag = String(e.target?.tagName || '').toLowerCase();
      const isTypingInInput = tag === 'input' || tag === 'textarea';
      if (inputMode !== 'typing' && !feedbackState && !isTypingInInput && ['1', '2', '3', '4'].includes(e.key)) {
        const idx = Number(e.key) - 1;
        if (activeOptions[idx]) {
          e.preventDefault();
          handleOptionPick(activeOptions[idx]);
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const avgSecPerQuestion =
    solvedCount > 0 ? (totalSolveTimeMs / solvedCount / 1000).toFixed(1).replace('.', ',') : '—';
  const questionsPerMin =
    elapsedMs >= 2000 && solvedCount > 0
      ? ((solvedCount / (elapsedMs / 60000)) || 0).toFixed(1).replace('.', ',')
      : '—';
  const remainingSec =
    timerDurationSec > 0
      ? Math.max(0, Math.ceil((timerDurationSec * 1000 - elapsedMs) / 1000))
      : null;
  const accuracyPct =
    solvedCount + wrongCount > 0
      ? Math.round((solvedCount / (solvedCount + wrongCount)) * 100)
      : 100;

  const missedList = Object.values(missedCardMap);

  if (pool.length === 0) {
    return jsx`<div className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto p-4 sm:p-6">
      <div className="ag-speed-shell py-8 space-y-4 animate-pop">
        <div className="rounded-2xl bg-white border border-slate-200 p-6 text-center space-y-3">
          <h2 className="text-lg font-bold text-slate-900">Nenhum exercício prático nesta seleção</h2>
          <p className="text-xs sm:text-sm text-slate-600">
            Selecione outros baralhos ou adicione questões curtas de aplicação ao conteúdo. O Speed Mental não usa definições como substituto.
          </p>
          <button
            type="button"
            onClick=${onExit}
            className="px-4 py-2.5 rounded-xl btn-duo-primary text-xs font-bold cursor-pointer">
            Voltar para Praticar
          </button>
        </div>
      </div>
    </div>`;
  }

  return jsx`<div className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto p-3 sm:p-6">
    <div className="ag-speed-shell space-y-4 animate-pop">
    <header className="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick=${onExit}
            title="Sair do Speed Mental (Esc)"
            className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
            <${ArrowLeft} className="w-4 h-4" />
            <span>Sair</span>
          </button>

          <div>
            <div className="flex items-center gap-1.5">
              <${Flame} className="w-4 h-4 text-amber-500" />
              <h1 className="text-sm sm:text-base font-extrabold text-slate-900">
                Speed Mental · De Cabeça
              </h1>
            </div>
            <p className="text-xs text-slate-500">
              ${sessionData.deckTitle || 'Conteúdos selecionados'} · ${rawPool.length} ${rawPool.length === 1 ? 'cartão com exercício' : 'cartões com exercícios'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-extrabold tabular-nums inline-flex items-center gap-1.5">
            <${Target} className="w-3.5 h-3.5 text-indigo-600" />
            <span>
              ${targetCount === null ? `${solvedCount} resolvidas (∞)` : `${solvedCount} / ${targetCount}`}
            </span>
          </div>

          <div className="px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-extrabold tabular-nums inline-flex items-center gap-1">
            <${Flame} className="w-3.5 h-3.5 text-amber-600" />
            <span>${streak}</span>
          </div>

          <div className="px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 text-slate-800 text-xs font-bold tabular-nums inline-flex items-center gap-1.5">
            <${Clock} className="w-3.5 h-3.5 text-slate-600" />
            <span>
              ${
                remainingSec !== null
                  ? formatClockSeconds(remainingSec)
                  : formatClockSeconds(elapsedMs / 1000)
              }
            </span>
            ${
              solvedCount > 0 &&
              jsx`<span className="text-slate-500">· ${avgSecPerQuestion}s/q</span>`
            }
          </div>

          ${
            !finished &&
            solvedCount > 0 &&
            jsx`<button
              type="button"
              onClick=${() => setFinished(true)}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer">
              Concluir
            </button>`
          }
        </div>
      </div>

      ${droppedCards > 0 && jsx`<p className="text-xs text-slate-500">
        ${droppedCards} ${droppedCards === 1 ? 'cartão sem exercício prático ficou de fora' : 'cartões sem exercício prático ficaram de fora'}.
      </p>`}
      <details className="pt-3 border-t border-slate-100 text-xs">
        <summary className="cursor-pointer font-semibold text-slate-600">Configurar treino</summary>
        <div className="mt-2 space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-500 mr-1">Meta:</span>
            <div className="ag-seg-group">
              ${[null, 10, 25, 50, 100].map((preset) => {
                const active = targetCount === preset;
                return jsx`<button
                  key=${preset === null ? 'inf' : preset}
                  type="button"
                  onClick=${() => {
                    setTargetCount(preset);
                    setCustomQtyDraft(preset ? String(preset) : '');
                    if (finished && (preset === null || solvedCount < preset)) {
                      setFinished(false);
                    }
                  }}
                  className=${`ag-seg-btn ${active ? 'ag-seg-btn-active' : ''}`}>
                  ${preset === null ? '∞ Infinito' : preset}
                </button>`;
              })}
            </div>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              placeholder="Qtd livre"
              title="Digite qualquer quantidade positiva de questões, sem limite fixo"
              aria-label="Quantidade personalizada de questões"
              value=${customQtyDraft}
              onChange=${(e) => {
                const digits = String(e.target.value || '').replace(/\D+/g, '');
                setCustomQtyDraft(digits);
                const n = Number(digits);
                if (Number.isSafeInteger(n) && n >= 1) {
                  setTargetCount(n);
                  if (finished && solvedCount < n) setFinished(false);
                }
              }}
              className="ag-speed-qty-input" />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="ag-seg-group">
              ${TIMER_MODES.map((tm) => {
                const active = timerDurationSec === tm.id;
                return jsx`<button
                  key=${tm.id}
                  type="button"
                  onClick=${() => restartRun(pool, tm.id, targetCount)}
                  className=${`ag-seg-btn ${active ? 'ag-seg-btn-active' : ''}`}>
                  ${tm.label}
                </button>`;
              })}
            </div>

            <div className="ag-seg-group">
              <button
                type="button"
                onClick=${() => setInputMode('typing')}
                className=${`ag-seg-btn ${inputMode === 'typing' ? 'ag-seg-btn-active' : ''}`}>
                Digitar
              </button>
              <button
                type="button"
                onClick=${() => setInputMode('hybrid')}
                className=${`ag-seg-btn ${inputMode === 'hybrid' ? 'ag-seg-btn-active' : ''}`}>
                Híbrido
              </button>
              <button
                type="button"
                onClick=${() => setInputMode('options')}
                className=${`ag-seg-btn ${inputMode === 'options' ? 'ag-seg-btn-active' : ''}`}>
                Opções (1–4)
              </button>
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-slate-600">
            <input type="checkbox" checked=${instantAutoAdvance} onChange=${(e) => setInstantAutoAdvance(e.target.checked)} />
            Avançar ao digitar a resposta exata
          </label>
        </div>
      </details>
    </header>

    ${
      finished
        ? jsx`<section className="rounded-2xl bg-white border border-slate-200 p-6 sm:p-8 space-y-6 animate-pop">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-5">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                  <${Trophy} className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-xl font-extrabold text-slate-900">
                    Resumo do Speed Mental
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600">
                    ${
                      timerDurationSec > 0
                        ? `Sprint cronometrado de ${timerDurationSec}s concluído!`
                        : 'Sessão de raciocínio e cálculo de cabeça concluída!'
                    }
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                ${
                  missedList.length > 0 &&
                  jsx`<button
                    type="button"
                    onClick=${() => restartRun(missedList, 0, missedList.length * 2)}
                    className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                    <${RotateCcw} className="w-3.5 h-3.5" />
                    <span>Treinar erros (${missedList.length})</span>
                  </button>`
                }
                <button
                  type="button"
                  onClick=${() => restartRun(rawPool, timerDurationSec, targetCount)}
                  className="px-4 py-2.5 rounded-xl btn-duo-primary text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                  <${Play} className="w-3.5 h-3.5 fill-current" />
                  <span>Nova rodada</span>
                </button>
                <button
                  type="button"
                  onClick=${() => {
                    setTargetCount(null);
                    setCustomQtyDraft('');
                    setTimerDurationSec(0);
                    setFinished(false);
                    pullNextQuestion(sequenceNum + 1);
                  }}
                  className="px-4 py-2.5 rounded-xl btn-duo-neutral text-slate-800 text-xs font-bold cursor-pointer">
                  Continuar no ∞ Infinito
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
                <div className="text-xs font-semibold text-slate-500">Questões vencidas</div>
                <div className="text-2xl font-extrabold text-indigo-700 tabular-nums">${solvedCount}</div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
                <div className="text-xs font-semibold text-slate-500">Ritmo médio</div>
                <div className="text-2xl font-extrabold text-slate-900 tabular-nums">${avgSecPerQuestion}s</div>
                <div className="text-xs text-slate-500">${questionsPerMin} q/min</div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
                <div className="text-xs font-semibold text-slate-500">Precisão</div>
                <div className="text-2xl font-extrabold text-emerald-700 tabular-nums">${accuracyPct}%</div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
                <div className="text-xs font-semibold text-slate-500">Maior sequência</div>
                <div className="text-2xl font-extrabold text-amber-600 tabular-nums">${bestStreak}</div>
              </div>
            </div>
          </section>`
        : currentItem &&
          jsx`<section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-7 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span title=${formatFolderBreadcrumb(currentItem.deckTitle)}>
                Questão ${sequenceNum} · ${String(currentItem.deckTitle).split(/::| › /).at(-1)}
              </span>
              ${activeHint && !feedbackState && jsx`<button
                type="button" onClick=${() => setShowHint((v) => !v)} aria-expanded=${showHint}
                className="text-xs font-semibold text-indigo-700 inline-flex items-center gap-1 cursor-pointer">
                <${Lightbulb} className="w-4 h-4" /> Dica
              </button>`}
            </div>
            <div className="py-2 space-y-3">
              <div className="text-lg sm:text-2xl font-extrabold text-slate-900 leading-relaxed">
                <${RichMathText} text=${activePrompt} />
              </div>
              ${
                currentItem.imageUrl &&
                jsx`<div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex justify-center">
                  <img
                    src=${currentItem.imageUrl}
                    alt="Esquema da questão"
                    className="max-h-48 object-contain rounded-lg" />
                </div>`
              }
            </div>

            ${
              showHint &&
              activeHint &&
              !feedbackState &&
              jsx`<div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm font-medium flex items-start gap-2">
                <${Lightbulb} className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div><${RichMathText} text=${activeHint} /></div>
              </div>`
            }

            ${
              !feedbackState
                ? jsx`<div className="space-y-4">
                    ${
                      showAnswerInput &&
                      jsx`<form onSubmit=${handleTypingSubmit} className="space-y-2.5">
                        <div className="flex flex-col sm:flex-row gap-2.5">
                          <input
                            ref=${inputRef}
                            type="text"
                            autoComplete="off"
                            autoCorrect="off"
                            spellCheck=${false}
                            value=${typedValue}
                            onChange=${handleTypingChange}
                            placeholder="Sua resposta"
                            aria-label="Sua resposta"
                            className=${`ag-speed-input ${flashSuccess ? 'ag-speed-flash-ok' : ''}`} />
                          <button
                            type="submit"
                            className="px-5 py-3 rounded-2xl btn-duo-primary text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer">
                            <span>Confirmar</span>
                            <${ArrowRight} className="w-4 h-4" />
                          </button>
                        </div>
                      </form>`
                    }

                    ${
                      inputMode !== 'typing' &&
                      activeOptions.length > 0 &&
                      jsx`<div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        ${activeOptions.map(
                          (opt, idx) => jsx`<button
                            key=${`${currentItem.instanceId}-opt-${idx}`}
                            type="button"
                            onClick=${() => handleOptionPick(opt)}
                            className="p-3.5 rounded-xl border-2 border-slate-200 hover:border-indigo-400 bg-white hover:bg-indigo-50/40 text-left flex items-start gap-2.5 cursor-pointer transition">
                            <span className="w-6 h-6 rounded-lg bg-slate-100 text-slate-700 text-xs font-extrabold flex items-center justify-center shrink-0">
                              ${idx + 1}
                            </span>
                            <span className="text-xs sm:text-sm font-bold text-slate-800 leading-snug">
                              <${RichMathText} text=${opt.text} />
                            </span>
                          </button>`,
                        )}
                      </div>`
                    }

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick=${() => registerMistake('Pediu a solução')}
                        className="text-xs font-semibold text-slate-500 hover:text-indigo-700 inline-flex items-center gap-1 cursor-pointer">
                        <${Eye} className="w-3.5 h-3.5" />
                        <span>Ver solução</span>
                      </button>

                      ${
                        lastSolvedItem &&
                        jsx`<button
                          type="button"
                          onClick=${() => setShowLastSolution((v) => !v)}
                          className="text-xs font-semibold text-emerald-700 hover:underline inline-flex items-center gap-1 cursor-pointer">
                          <${Sparkles} className="w-3.5 h-3.5" />
                          <span>${showLastSolution ? 'Ocultar anterior' : 'Ver resolução da anterior'}</span>
                        </button>`
                      }
                    </div>

                    ${
                      showLastSolution &&
                      lastSolvedItem &&
                      jsx`<div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1.5 text-xs sm:text-sm text-emerald-950 animate-pop">
                        <div className="font-bold text-emerald-800">
                          Questão anterior: <${RichMathText} text=${lastSolvedItem.front} inline />
                        </div>
                        <div className="leading-relaxed">
                          <${RichMathText} text=${lastSolvedItem.fullBack || lastSolvedItem.shortAnswer} />
                        </div>
                      </div>`
                    }
                  </div>`
                : jsx`<div className="rounded-2xl bg-rose-50 border border-rose-200 p-4 sm:p-5 space-y-3.5 animate-pop">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-extrabold uppercase tracking-wider text-rose-700">
                        Resposta esperada de cabeça
                      </span>
                      <span className="text-xs text-rose-700 font-semibold">
                        Relógio pausado para você conferir sem pressa
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-white border border-rose-200 text-base sm:text-lg font-extrabold text-slate-900">
                      <${RichMathText} text=${activeAnswer} />
                    </div>

                    <div className="p-3.5 rounded-xl bg-white/90 border border-slate-200 space-y-2 text-xs sm:text-sm text-slate-800 leading-relaxed">
                      <div className="font-bold text-slate-700">Como resolver:</div>
                      <div>
                        <${RichMathText} text=${String(currentItem.fullBack || activeAnswer || '').replace(/---\s*passo\s*---/gi, '<br>• ')} />
                      </div>
                      ${
                        currentItem.explanation &&
                        currentItem.explanation !== currentItem.fullBack &&
                        jsx`<div className="pt-2 border-t border-slate-100 text-slate-600">
                          <${RichMathText} text=${currentItem.explanation} />
                        </div>`
                      }
                    </div>

                    <button
                      type="button"
                      onClick=${() => pullNextQuestion(sequenceNum + 1)}
                      className="w-full py-3 rounded-xl btn-duo-primary text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer">
                      <span>Próxima questão (Enter)</span>
                      <${ArrowRight} className="w-4 h-4" />
                    </button>
                  </div>`
            }
          </section>`
    }
    </div>
  </div>`;
}

registerOnAG({ MentalSpeedView });
