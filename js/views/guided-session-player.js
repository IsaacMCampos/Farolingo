import { Icons, React, jsx, registerOnAG, triggerConfetti } from '../env.js';
import { CardEditorModal } from '../components/card-editor-modal.js';
import { HtmlSandboxRunner } from '../components/html-sandbox-runner.js';
import { MindMapClozePlayer } from '../components/mind-map-cloze-player.js';
import { ModalPortal, hasOpenModal } from '../components/modal-portal.js';
import { Molecule3DViewer } from '../components/molecule-3d-viewer.js';
import { RichMathText } from '../components/rich-math-text.js';
import { ScratchpadDrawer } from '../components/scratchpad-drawer.js';
import { StepByStepReveal, parseProgressiveResolution } from '../components/step-by-step-reveal.js';
import { ANKI_FLAGS, getFlagMeta } from '../core/anki-power-features.js';
import { buildCompleteWordBankBlocks, extractCoreAnswerOnly, extractQuizThesisLine } from '../core/card-fields.js';
import { buildCleanClozeDistractors, maskClozeAsBlank, mergeBrokenMathBlocks, parseClozeSegments, repairCorruptedLatexControlChars, splitPreservingMath, stripLatexToPlainMath, unwrapAllClozeText } from '../core/math-text.js';
import { generateStableId } from '../core/identity.js';
import { buildBalancedQuizSet, buildSmartClozeFallback, deriveCardSmartHint, evaluateSmartTypingRecall, extractQuizAnswerSummary, hasConceptPolarityConflict, isBrokenOrStaleClozeSentence } from '../core/smart-hints.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { pushToast } from '../services/diagnostics.js';
import { themeService } from '../services/theme.js';
import { shuffleArray, similarityRatio } from '../utils/answer-matching.js';
import { hasInteractiveHtmlControls } from '../utils/latex-render.js';
import {
  canRecordPronunciation,
  detectTextLanguage,
  getShortLangBadge,
  speakText,
  startPronunciationRecording,
  stopSpeaking,
} from '../utils/speech.js';

const { useEffect, useMemo, useRef, useState } = React;
const {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Dices,
  EyeOff,
  Flame,
  FolderOpen,
  GitBranch,
  Heart,
  Info,
  Keyboard,
  Lightbulb,
  PauseCircle,
  PenTool,
  Pencil,
  Play,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trophy,
  Undo2,
  Volume2,
  X,
} = Icons;
/**
 * Subcomponente isolado para o relógio de resposta por cartão (E2):
 * atualiza apenas este pequeno badge a cada 1s, sem re-renderizar o cartão nem o KaTeX!
 */
const StepElapsedBadge = React.memo(function StepElapsedBadge({
  accumulatedMsRef,
  lastTickMsRef,
  isTimerPaused,
  isTimerFrozen,
  frozenMs,
  stepKey,
}) {
  const [displaySec, setDisplaySec] = useState(0);

  useEffect(() => {
    setDisplaySec(Math.floor((accumulatedMsRef.current || 0) / 1000));
  }, [stepKey]);

  useEffect(() => {
    if (isTimerFrozen) {
      setDisplaySec(Math.floor((frozenMs || accumulatedMsRef.current || 0) / 1000));
      return undefined;
    }
    lastTickMsRef.current = Date.now();
    if (isTimerPaused) return undefined;
    const id = setInterval(() => {
      const now = Date.now();
      const delta = Math.max(0, Math.min(2000, now - lastTickMsRef.current));
      lastTickMsRef.current = now;
      accumulatedMsRef.current += delta;
      setDisplaySec(Math.floor(accumulatedMsRef.current / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [isTimerPaused, isTimerFrozen, frozenMs, stepKey]);

  const label =
    displaySec >= 60
      ? `${Math.floor(displaySec / 60)}m${String(displaySec % 60).padStart(2, '0')}s`
      : `${displaySec}s`;

  return jsx`<div
    title=${
      isTimerFrozen
        ? 'Tempo de resposta pausado no instante da confirmação'
        : 'Tempo de resposta neste cartão'
    }
    className=${`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold tabular-nums shrink-0 ${
      isTimerFrozen
        ? 'bg-emerald-50 border border-emerald-200 text-emerald-700'
        : 'bg-slate-100 text-slate-600'
    }`}>
    ${
      isTimerFrozen
        ? jsx`<${Check} className="w-3.5 h-3.5 text-emerald-600" />`
        : jsx`<${Clock} className="w-3.5 h-3.5 text-slate-400" />`
    }
    <span>${label}</span>
  </div>`;
});

function GuidedSessionPlayer({ sessionData, profile, decks = [], onClose, onSessionFinished }) {
  const [steps, setSteps] = useState(() => sessionData?.steps || []);
  const [currentIndex, setCurrentIndex] = useState(() =>
    Math.max(0, Math.min((sessionData?.steps?.length || 1) - 1, Number(sessionData?._savedStepIndex || 0))),
  );
  const [combo, setCombo] = useState(0);
  const [maxCombo, setMaxCombo] = useState(1);
  const [sessionXp, setSessionXp] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [showHintBanner, setShowHintBanner] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [showManualIntervals, setShowManualIntervals] = useState(false);
  const [finished, setFinished] = useState(false);
  const [editingCard, setEditingCard] = useState(null);
  const [stepResetNonce, setStepResetNonce] = useState(0);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);

  // Sessão rápida por tempo disponível (5, 10 ou 20 min)
  const quickLimitSec = sessionData?.quickSessionMinutes
    ? Math.max(60, Math.round(Number(sessionData.quickSessionMinutes) * 60))
    : null;
  const [sessionElapsedSec, setSessionElapsedSec] = useState(0);

  // Gravação local de pronúncia
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [recordedAudioUrl, setRecordedAudioUrl] = useState('');
  const recorderRef = useRef(null);
  const recordedAudioUrlRef = useRef('');
  const reviewInFlightRef = useRef(false);

  function cleanupVoiceRecording() {
    if (recorderRef.current) {
      try {
        recorderRef.current.stop().then((u) => {
          if (u && typeof URL !== 'undefined' && URL.revokeObjectURL) {
            try {
              URL.revokeObjectURL(u);
            } catch {}
          }
        }).catch(() => {});
      } catch {}
      recorderRef.current = null;
    }
    if (recordedAudioUrlRef.current && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      try {
        URL.revokeObjectURL(recordedAudioUrlRef.current);
      } catch {}
      recordedAudioUrlRef.current = '';
    }
  }

  useEffect(() => () => cleanupVoiceRecording(), []);

  // Assistente rápido p/ cartões com 3+ erros (dica rápida ou quebra em 2)
  const [quickHintOpen, setQuickHintOpen] = useState(false);
  const [quickHintDraft, setQuickHintDraft] = useState('');
  const [hardActionNotice, setHardActionNotice] = useState('');

  // Preferências visuais/gestos (compatível com Onigiri)
  const [designCfg, setDesignCfg] = useState(() => themeService.getDesignConfig());
  const gestureStartRef = useRef(null);

  useEffect(() => themeService.subscribe(({ design }) => design && setDesignCfg(design)), []);

  // Estados específicos por tipo de exercício
  const [selectedQuizOption, setSelectedQuizOption] = useState(null);
  const [pickedWordIndices, setPickedWordIndices] = useState([]);
  const [typedValue, setTypedValue] = useState('');
  const [selectedLeftPair, setSelectedLeftPair] = useState(null);
  const [selectedRightPair, setSelectedRightPair] = useState(null);
  const [matchedCardIds, setMatchedCardIds] = useState([]);
  const [matchedRightCardIds, setMatchedRightCardIds] = useState([]);
  const [pairMistakesCount, setPairMistakesCount] = useState(0);
  const [pairMistakeFlash, setPairMistakeFlash] = useState(false);
  const [zoomedImageUrl, setZoomedImageUrl] = useState('');
  const [isFlashcardFlipped, setIsFlashcardFlipped] = useState(false);
  const [answerConfirmed, setAnswerConfirmed] = useState(false);
  const [revealedStepsCount, setRevealedStepsCount] = useState(1);
  const [undoBannerMsg, setUndoBannerMsg] = useState('');
  const [cardFlagOverrides, setCardFlagOverrides] = useState({});
  const [showShortcutsHelp, setShowShortcutsHelp] = useState(false);
  const [mentalDraft, setMentalDraft] = useState('');
  const [showScratchpad, setShowScratchpad] = useState(false);
  const [variantOffset, setVariantOffset] = useState(0);
  const [stepHintLevel, setStepHintLevel] = useState(0);
  const [eliminatedOptions, setEliminatedOptions] = useState([]);
  const [hintedPairCardId, setHintedPairCardId] = useState(null);
  const [mindmapHintTrigger, setMindmapHintTrigger] = useState(0);
  const accumulatedMsRef = useRef(0);
  const lastTickMsRef = useRef(Date.now());
  const timerLockedRef = useRef(false);
  const errorCountsRef = useRef({});
  const rescuedCardsRef = useRef(new Set());
  // Histórico por stepId para suportar "← Voltar" / "↺ Refazer" e estatísticas finais de tempo médio
  const stepRecordsRef = useRef({});
  const isBlindExam = Boolean(sessionData?.blindExam);
  const isFreeReview = Boolean(sessionData?.freeReview);
  const currentStep = steps[currentIndex] || null;
  const rawCard = currentStep?.card || null;

  // Rotaciona valores numéricos automaticamente em Questões Práticas com `variants` (anti-decoreba de gabarito!)
  const card = useMemo(() => {
    if (!rawCard) return null;
    const variants = Array.isArray(rawCard.variants) ? rawCard.variants : [];
    if (variants.length === 0) return rawCard;
    const pool = [
      {
        front: rawCard.front,
        back: rawCard.back,
        distractors: rawCard.distractors || [],
      },
      ...variants,
    ];
    const idx = (Number(rawCard.reps || 0) + variantOffset) % pool.length;
    if (idx === 0) {
      return {
        ...rawCard,
        _variantIdx: 0,
        _variantTotal: pool.length,
      };
    }
    const chosen = pool[idx];
    return {
      ...rawCard,
      front: chosen.front || rawCard.front,
      back: chosen.back || rawCard.back,
      quiz_answer: chosen.quiz_answer || '',
      cloze_sentence: chosen.cloze_sentence || '',
      cloze_target: chosen.cloze_target || '',
      match_right: '',
      distractors:
        Array.isArray(chosen.distractors) && chosen.distractors.length > 0
          ? chosen.distractors
          : [],
      _parentDistractors: rawCard.distractors || [],
      _variantIdx: idx,
      _variantTotal: pool.length,
    };
  }, [rawCard, variantOffset]);

  useEffect(() => {
    if (variantOffset > 0) {
      setSelectedQuizOption(null);
      setTypedValue('');
      setEliminatedOptions([]);
      setShowHintBanner('');
      setStepHintLevel(0);
    }
  }, [variantOffset]);

  // Resolução em etapas (`{{c1::...}}` + `{{c2::...}}` ou `---passo---`) no verso do cartão
  const progressiveBack = useMemo(
    () => parseProgressiveResolution(card?.back || ''),
    [card?.back],
  );
  const isClozeOriginCard = Boolean(
    card &&
      (card.note_type === 'cloze' ||
        (Array.isArray(card.tags) && card.tags.includes('modo-cloze')) ||
        /\{\{c\d+::/i.test(card.front || '')),
  );
  const safeFrontText = useMemo(() => {
    if (!card?.front) return '';
    if (!/\{\{c\d+::/i.test(card.front)) return card.front;
    const ord = Number(card.cloze_ord || 0);
    if (ord > 0) {
      const segs = parseClozeSegments(card.front);
      if (segs.some((s) => s.type === 'cloze' && Number(s.clozeNum) === ord)) {
        return segs
          .map((s) =>
            s.type === 'cloze'
              ? Number(s.clozeNum) === ord
                ? s.hint
                  ? `[${s.hint}]`
                  : '[...]'
                : s.answer
              : s.value,
          )
          .join('');
      }
    }
    return maskClozeAsBlank(card.front);
  }, [card?.front, card?.cloze_ord]);
  useEffect(() => {
    setVariantOffset(0);
  }, [currentIndex, currentStep?.stepId]);
  useEffect(() => {
    stopSpeaking();
    cleanupVoiceRecording();
    setRecordingVoice(false);
    reviewInFlightRef.current = false;
    accumulatedMsRef.current = 0;
    lastTickMsRef.current = Date.now();
    timerLockedRef.current = false;
    setLiveElapsedMs(0);
    setAnswerConfirmed(false);
    setHintsUsed(0);
    setShowHintBanner('');
    setFeedback(null);
    setShowManualIntervals(false);
    setSelectedQuizOption(null);
    setPickedWordIndices([]);
    setTypedValue('');
    setSelectedLeftPair(null);
    setSelectedRightPair(null);
    setMatchedCardIds([]);
    setMatchedRightCardIds([]);
    setPairMistakesCount(0);
    setIsFlashcardFlipped(false);
    setRevealedStepsCount(1);
    setMentalDraft('');
    setStepHintLevel(0);
    setEliminatedOptions([]);
    setHintedPairCardId(null);
    setMindmapHintTrigger(0);
    setQuickHintOpen(false);
    setQuickHintDraft('');
    setHardActionNotice('');
    setRecordedAudioUrl('');
  }, [currentIndex, currentStep?.stepId, stepResetNonce]);

  // Cronômetro discreto por card — para IMEDIATAMENTE assim que o usuário confirma a resposta (ou vira o flashcard)
  const isTimerPaused = Boolean(
    finished ||
      answerConfirmed ||
      feedback ||
      (currentStep?.stepType === 'flashcard' && isFlashcardFlipped) ||
      editingCard ||
      showShortcutsHelp ||
      zoomedImageUrl ||
      !currentStep ||
      currentStep.stepType === 'teach',
  );

  function freezeResponseTimer() {
    if (!timerLockedRef.current) {
      if (!isTimerPaused) {
        accumulatedMsRef.current += Math.max(
          0,
          Math.min(2000, Date.now() - lastTickMsRef.current),
        );
      }
      timerLockedRef.current = true;
    }
    lastTickMsRef.current = Date.now();
    setLiveElapsedMs(accumulatedMsRef.current);
    setAnswerConfirmed(true);
  }

  function revealFlashcardAnswer() {
    freezeResponseTimer();
    setIsFlashcardFlipped(true);
    setRevealedStepsCount(1);
  }

  useEffect(() => {
    if (!quickLimitSec || finished || isTimerPaused) return undefined;
    const id = setInterval(() => {
      setSessionElapsedSec((s) => s + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [quickLimitSec, finished, isTimerPaused]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    function onSessionHardwareBack(e) {
      if (hasOpenModal()) return;
      if (zoomedImageUrl) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setZoomedImageUrl('');
      } else if (showScratchpad) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setShowScratchpad(false);
      } else if (showShortcutsHelp) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setShowShortcutsHelp(false);
      } else if (quickHintOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setQuickHintOpen(false);
      }
    }
    window.addEventListener('farolingo:hardware-back', onSessionHardwareBack, true);
    return () => window.removeEventListener('farolingo:hardware-back', onSessionHardwareBack, true);
  }, [zoomedImageUrl, showScratchpad, showShortcutsHelp, quickHintOpen]);

  async function handleToggleVoiceRecord() {
    if (recordingVoice && recorderRef.current) {
      const url = await recorderRef.current.stop();
      recorderRef.current = null;
      setRecordingVoice(false);
      if (recordedAudioUrlRef.current && typeof URL !== 'undefined' && URL.revokeObjectURL) {
        try {
          URL.revokeObjectURL(recordedAudioUrlRef.current);
        } catch {}
      }
      recordedAudioUrlRef.current = url || '';
      setRecordedAudioUrl(url);
      try {
        new Audio(url).play();
      } catch {}
      return;
    }
    try {
      cleanupVoiceRecording();
      setRecordedAudioUrl('');
      recorderRef.current = await startPronunciationRecording();
      setRecordingVoice(true);
    } catch {}
  }

  async function handleQuickSplitHardCard() {
    if (!card?.id) return;
    const res = await fetch(`/api/cards/${card.id}/split`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (data?.firstCard) {
      handleInlineCardSaved(data.firstCard);
      scheduleBackgroundCloudPush();
      setHardActionNotice('Cartão dividido em 2 menores para facilitar as próximas revisões!');
    }
  }

  async function handleSaveQuickMnemonic(e) {
    e?.preventDefault();
    if (!card?.id || !quickHintDraft.trim()) return;
    const res = await fetch(`/api/cards/${card.id}/quick-hint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hint: quickHintDraft.trim() }),
    });
    const data = await res.json();
    if (data?.card) {
      handleInlineCardSaved(data.card);
      scheduleBackgroundCloudPush();
      setQuickHintOpen(false);
      setHardActionNotice('Dica rápida salva neste cartão!');
    }
  }

  function handleFlashcardGestureStart(e) {
    if (designCfg.mobileGestures === false) return;
    if (e.target.closest('button, input, textarea, a')) return;
    const pt = e.touches ? e.touches[0] : e;
    gestureStartRef.current = { x: pt.clientX, y: pt.clientY, ts: Date.now() };
  }

  function handleFlashcardGestureEnd(e) {
    if (!gestureStartRef.current) return;
    if (e.target.closest('button, input, textarea, a')) {
      gestureStartRef.current = null;
      return;
    }
    const pt = e.changedTouches ? e.changedTouches[0] : e;
    const dx = pt.clientX - gestureStartRef.current.x;
    const dy = pt.clientY - gestureStartRef.current.y;
    const dt = Date.now() - gestureStartRef.current.ts;
    gestureStartRef.current = null;

    // Toque simples para virar o cartão
    if (!isFlashcardFlipped && Math.abs(dx) < 16 && Math.abs(dy) < 16 && dt < 380) {
      if (designCfg.clickToReveal !== false) {
        revealFlashcardAnswer();
      }
      return;
    }

    // Deslizar no cartão já virado: direita = Lembrei (3), esquerda = Rever (1)
    if (isFlashcardFlipped && !feedback && designCfg.mobileGestures !== false) {
      if (Math.abs(dx) >= 72 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        submitCardReview({
          correct: dx > 0,
          manualRating: dx > 0 ? 3 : 1,
        });
      }
    }
  }

  // Cancela qualquer fala ativa ao desmontar o player e persiste progresso da etapa em sessionStorage (E6 + G6)
  useEffect(() => () => stopSpeaking(), []);

  useEffect(() => {
    try {
      if (typeof sessionStorage === 'undefined') return;
      if (finished) {
        sessionStorage.removeItem('farolingo_active_session_v1');
      } else if (sessionData && steps.length > 0) {
        sessionStorage.setItem(
          'farolingo_active_session_v1',
          JSON.stringify({ ...sessionData, steps, _savedStepIndex: currentIndex }),
        );
      }
    } catch {}
  }, [currentIndex, steps, finished]);

  // Conjunto balanceado de alternativas para Múltipla Escolha (impede chute pelo tamanho!)
  const balancedQuiz = useMemo(() => {
    if (!card) return { correctOption: '', distractors: [] };
    return buildBalancedQuizSet(card, card._siblingQuizPool || []);
  }, [card]);

  const quizCorrectDisplay = balancedQuiz.correctOption;

  // Opções embaralhadas para Quiz
  const quizOptions = useMemo(() => {
    if (!card || !quizCorrectDisplay) return [];
    const raw = [quizCorrectDisplay, ...(balancedQuiz.distractors || [])].map((item) =>
      unwrapAllClozeText(item),
    );
    return shuffleArray(Array.from(new Set(raw.filter(Boolean))));
  }, [card, quizCorrectDisplay, balancedQuiz.distractors, currentStep?.stepId, stepResetNonce]);

  const [brokenImageSrc, setBrokenImageSrc] = useState('');
  const clozeParsed = useMemo(() => {
    if (!card)
      return {
        segments: [],
        target: '',
        showQuestionHeading: false,
      };
    const frontHasExplicitCloze = /\{\{c\d+::/i.test(String(card.front || ''));
    const smartFallback = buildSmartClozeFallback(card);
    const useFallback =
      !frontHasExplicitCloze && isBrokenOrStaleClozeSentence(card.cloze_sentence, card);
    const fallbackTarget = unwrapAllClozeText(
      (useFallback ? smartFallback.target : card.cloze_target) || smartFallback.target || card.back,
    ).trim();
    const rawSentence = useFallback
      ? smartFallback.sentence
      : card.cloze_sentence || smartFallback.sentence;

    let segments = parseClozeSegments(rawSentence);
    const activeClozeOrd = Number(card.cloze_ord || 0);
    if (
      activeClozeOrd > 0 &&
      segments.some((s) => s.type === 'cloze' && Number(s.clozeNum) === activeClozeOrd)
    ) {
      segments = segments.map((s) =>
        s.type === 'cloze' && Number(s.clozeNum) !== activeClozeOrd
          ? { type: 'text', value: s.answer || '' }
          : s,
      );
    }
    let firstCloze = segments.find((s) => s.type === 'cloze');
    if (!firstCloze) {
      const cleanSentence = unwrapAllClozeText(rawSentence);
      const pos = fallbackTarget ? cleanSentence.indexOf(fallbackTarget) : -1;
      if (pos !== -1 && fallbackTarget) {
        segments = [
          ...(pos > 0
            ? [
                {
                  type: 'text',
                  value: cleanSentence.slice(0, pos),
                },
              ]
            : []),
          {
            type: 'cloze',
            clozeNum: 1,
            answer: fallbackTarget,
            hint: '',
          },
          ...(pos + fallbackTarget.length < cleanSentence.length
            ? [
                {
                  type: 'text',
                  value: cleanSentence.slice(pos + fallbackTarget.length),
                },
              ]
            : []),
        ];
      } else {
        segments = [
          {
            type: 'text',
            value: 'Resposta: ',
          },
          {
            type: 'cloze',
            clozeNum: 1,
            answer: fallbackTarget,
            hint: '',
          },
        ];
      }
      firstCloze = segments.find((s) => s.type === 'cloze');
    }

    const visibleOutside = segments
      .filter((s) => s.type === 'text')
      .map((s) => s.value || '')
      .join(' ')
      .replace(/[:\s\-–—]+$/g, '')
      .trim();
    const normVisible = stripLatexToPlainMath(visibleOutside)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    const normFront = stripLatexToPlainMath(safeFrontText)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

    let showQuestionHeading = Boolean(normFront && !normVisible.includes(normFront));
    if (
      segments.length === 2 &&
      segments[0].type === 'text' &&
      segments[1].type === 'cloze' &&
      normFront &&
      normVisible === normFront
    ) {
      segments = [{ type: 'text', value: 'Resposta: ' }, segments[1]];
      showQuestionHeading = true;
    }

    return {
      segments,
      target: firstCloze?.answer || fallbackTarget,
      showQuestionHeading,
    };
  }, [card, safeFrontText]);
  const clozeOptions = useMemo(() => {
    if (!card) return [];
    const target = clozeParsed.target || unwrapAllClozeText(card.cloze_target || card.back);
    const coherentQuiz = buildBalancedQuizSet(card, card._siblingQuizPool || []);
    const normTarget = stripLatexToPlainMath(target).toLowerCase().trim();
    const normQuizAns = stripLatexToPlainMath(coherentQuiz.correctOption).toLowerCase().trim();

    let cleanDistractors;
    if (
      normTarget === normQuizAns ||
      (coherentQuiz.correctOption.length > 0 &&
        target.length >= coherentQuiz.correctOption.length * 0.72)
    ) {
      const direct = coherentQuiz.distractors.filter(
        (d) => stripLatexToPlainMath(d).toLowerCase().trim() !== normTarget,
      );
      cleanDistractors =
        direct.length >= 3
          ? direct.slice(0, 3)
          : [
              ...direct,
              ...buildCleanClozeDistractors(target, coherentQuiz.distractors).filter(
                (x) => !direct.includes(x),
              ),
            ].slice(0, 3);
    } else {
      cleanDistractors = buildCleanClozeDistractors(target, coherentQuiz.distractors);
    }

    return shuffleArray([target, ...cleanDistractors]);
  }, [card, clozeParsed, currentStep?.stepId, variantOffset]);
  const wordBankTargetBlocks = useMemo(() => {
    if (!card) return [];
    const thesisSource = extractQuizThesisLine(card.back, card.quiz_answer || '');
    const completeFromBack = buildCompleteWordBankBlocks(thesisSource || card.back, 8);
    const savedBlocks = Array.isArray(card.word_bank?.correctBlocks)
      ? card.word_bank.correctBlocks
      : [];
    if (savedBlocks.length > 0) {
      const hasCorruptedOrFormula = savedBlocks.some((b) => {
        const s = String(b || '');
        return (
          repairCorruptedLatexControlChars(s) !== s ||
          /\n|<br/i.test(s) ||
          /(?<!\\)\$|\\frac/.test(s)
        );
      });
      if (!hasCorruptedOrFormula && savedBlocks.length <= 10) {
        const saved = mergeBrokenMathBlocks(savedBlocks).map((b) =>
          unwrapAllClozeText(String(b || ''))
            .replace(/^[•▪▸‣·\-*]+\s*/, '')
            .trim(),
        );
        const savedPlain = stripLatexToPlainMath(saved.join(' '));
        const fullPlain = stripLatexToPlainMath(thesisSource || extractCoreAnswerOnly(card.back));
        if (saved.length > 0 && savedPlain.length >= fullPlain.length * 0.85) {
          return saved;
        }
      }
    }
    return completeFromBack.length > 0 ? completeFromBack : splitPreservingMath(thesisSource || card.back);
  }, [card]);
  const wordBankPool = useMemo(() => {
    if (!card) return [];
    const cleanChip = (tok) =>
      unwrapAllClozeText(String(tok || ''))
        .replace(/^[•▪▸‣·\-*]+\s*/, '')
        .trim();
    const isCleanVerbalChip = (tok) =>
      Boolean(tok) &&
      !/^[•▪▸‣·\-*]+$/.test(tok) &&
      !/(?<!\\)\$|\\frac|=/.test(tok) &&
      !['porém', 'nunca', 'oposto', 'inverso'].includes(tok.toLowerCase());
    const rawSavedDist = (Array.isArray(card.word_bank?.distractorBlocks)
      ? card.word_bank.distractorBlocks
      : []
    )
      .map(cleanChip)
      .filter((b) => isCleanVerbalChip(b) && !wordBankTargetBlocks.includes(b));
    const cardDist = (Array.isArray(card.distractors) ? card.distractors : [])
      .flatMap((d) => buildCompleteWordBankBlocks(d, 4).slice(0, 2))
      .map(cleanChip)
      .filter((b) => isCleanVerbalChip(b) && !wordBankTargetBlocks.includes(b));
    const siblingDist = (Array.isArray(card._siblingQuizPool) ? card._siblingQuizPool : [])
      .flatMap((s) => buildCompleteWordBankBlocks(s, 5).slice(0, 2))
      .map(cleanChip)
      .filter((b) => isCleanVerbalChip(b) && !wordBankTargetBlocks.includes(b))
      .slice(0, 3);
    const distractors = Array.from(
      new Set(
        rawSavedDist.length >= 2
          ? rawSavedDist
          : [...rawSavedDist, ...cardDist, ...siblingDist].slice(0, 4),
      ),
    ).slice(0, 4);
    return shuffleArray(
      [...wordBankTargetBlocks, ...distractors].map((text, idx) => ({
        id: `${idx}-${text}`,
        text,
      })),
    );
  }, [card, wordBankTargetBlocks, currentStep?.stepId]);
  const shuffledRightPairs = useMemo(() => {
    if (currentStep?.stepType !== 'match_pairs') return [];
    return shuffleArray(currentStep.pairs || []);
  }, [currentStep]);
  async function submitCardReview({
    correct,
    accuracy = null,
    almostNote = '',
    manualRating = null,
  }) {
    if (!card || !currentStep || reviewInFlightRef.current) return;
    if (
      typeof correct !== 'boolean' ||
      (accuracy !== null &&
        (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 1)) ||
      (manualRating !== null &&
        (!Number.isInteger(manualRating) || manualRating < 1 || manualRating > 4))
    ) {
      pushToast({ tone: 'error', message: 'Revisão inválida; nenhum progresso foi alterado.' });
      return;
    }
    reviewInFlightRef.current = true;
    freezeResponseTimer();
    const elapsed = Math.max(800, accumulatedMsRef.current);
    setLiveElapsedMs(elapsed);
    let spawnedStepIds = [];
    try {
      const res = await fetch('/api/review', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          cardId: card.id,
          reviewId: `${sessionData.sessionId || 'session'}:${currentStep.stepId}`,
          visitId: `${sessionData.sessionId || 'session'}:${currentStep.stepId}`,
          correct,
          accuracy,
          responseTimeMs: elapsed,
          hintsUsed,
          attempts: 1,
          manualRating,
          exerciseMode: currentStep.stepType,
          consolidationOnly: Boolean(currentStep?.consolidationOnly),
          freeReview: isFreeReview,
        }),
      });
      const data = await res.json().catch(() => null);
      if (
        !res.ok ||
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data) ||
        data.ok === false
      ) {
        throw new Error(data?.error || `Falha ao salvar a revisão (HTTP ${res.status}).`);
      }
      if (correct) {
        setCombo((c) => {
          const next = c + 1;
          setMaxCombo((m) => Math.max(m, next));
          return next;
        });
        setCorrectCount((c) => c + 1);
      } else {
        setCombo(0);
        const nextErrs = (errorCountsRef.current[card.id] || 0) + 1;
        errorCountsRef.current[card.id] = nextErrs;
        const updatedCardObj = data.card || card;
        const totalLapses = Number(updatedCardObj.lapses || 0);

        // Se o usuário errar 2-3 vezes (na sessão ou acumulado), lança automaticamente um Card Teórico de Resgate + Frente e Verso!
        if (
          (nextErrs >= 2 || totalLapses >= 2) &&
          !rescuedCardsRef.current.has(`${card.id}-${nextErrs}`)
        ) {
          rescuedCardsRef.current.add(`${card.id}-${nextErrs}`);
          const rescueTeachId = `rescue-teach-${card.id}-${Date.now()}`;
          const rescueFlashId = `rescue-flash-${card.id}-${Date.now() + 1}`;
          spawnedStepIds = [rescueTeachId, rescueFlashId];
          setSteps((prev) => {
            const copy = [...prev];
            copy.splice(
              currentIndex + 1,
              0,
              {
                stepId: rescueTeachId,
                stepType: 'teach',
                isRetry: true,
                instructionBanner:
                  'Releia a explicação com calma antes de tentar novamente',
                card: updatedCardObj,
              },
              {
                stepId: rescueFlashId,
                stepType: 'flashcard',
                isRetry: true,
                instructionBanner:
                  'Agora tente responder sem olhar o verso',
                card: updatedCardObj,
              },
            );
            return copy;
          });
        } else if (!currentStep.isRetry) {
          // 1º erro: agenda repetição ao final da sessão começando pelo Frente -> Verso!
          const retryFlashId = `retry-flash-${card.id}-${Date.now()}`;
          spawnedStepIds = [retryFlashId];
          setSteps((prev) => [
            ...prev,
            {
              stepId: retryFlashId,
              stepType: 'flashcard',
              isRetry: true,
              instructionBanner:
                'Nova tentativa: pense na resposta antes de virar o cartão',
              card: updatedCardObj,
            },
          ]);
        }
      }
      const earnedXp = data.evaluation?.xpAwarded || (correct ? 12 : 5);
      setSessionXp((x) => x + earnedXp);
      scheduleBackgroundCloudPush();
      stepRecordsRef.current[currentStep.stepId] = {
        stepId: currentStep.stepId,
        cardId: card.id,
        prevSnapshot: data.prevSnapshot || null,
        elapsedMs: elapsed,
        masteryScore: data.evaluation?.masteryScore ?? (correct ? 85 : 25),
        correct: Boolean(correct),
        xpEarned: earnedXp,
        spawnedStepIds,
      };
      setFeedback({
        correct,
        almostNote,
        label: data.evaluation?.label || (correct ? 'Mandou bem!' : 'Vamos reforçar!'),
        coachMessage: data.evaluation?.coachMessage || '',
        understandingDiag: data.evaluation?.understandingDiag || '',
        masteryScore: data.evaluation?.masteryScore ?? null,
        responseTimeSec: data.evaluation?.responseTimeSec ?? Math.round(elapsed / 100) / 10,
        humanInterval: data.scheduled?.humanInterval || 'amanhã',
        retrievability: data.scheduled?.retrievability
          ? Math.round(data.scheduled.retrievability * 100)
          : 92,
        xp: earnedXp,
        updatedCard: data.card || card,
      });
    } catch (err) {
      // Uma falha de transporte não é uma resposta do usuário: não registrar
      // snapshot, XP, combo ou agendamento fictício. Libera o timer para nova tentativa.
      timerLockedRef.current = false;
      setAnswerConfirmed(false);
      lastTickMsRef.current = Date.now();
      pushToast({
        tone: 'error',
        message: err?.message || 'Não foi possível salvar a revisão; tente novamente.',
      });
    } finally {
      reviewInFlightRef.current = false;
    }
  }
  function handleHtmlSandboxComplete(payload) {
    // Somente os botões manuais do runner podem alterar o progresso. A
    // autoavaliação do iframe é apenas visual e nunca vira revisão/FSRS/XP.
    if (
      feedback ||
      !payload ||
      payload.source !== 'user' ||
      payload.automatic !== false ||
      typeof payload.correct !== 'boolean'
    ) {
      return;
    }
    submitCardReview({
      correct: payload.correct,
      accuracy: payload.accuracy ?? 0,
      almostNote: payload.details || '',
      manualRating: payload.manualRating || null,
    });
  }

  async function undoRecordedStep(stepObj) {
    if (!stepObj) return;
    const rec = stepRecordsRef.current[stepObj.stepId];
    if (!rec) return;
    delete stepRecordsRef.current[stepObj.stepId];
    if (rec.xpEarned) {
      setSessionXp((x) => Math.max(0, x - rec.xpEarned));
    }
    if (rec.correct) {
      setCorrectCount((c) => Math.max(0, c - 1));
    }
    if (rec.spawnedStepIds?.length) {
      const toRemove = new Set(rec.spawnedStepIds);
      setSteps((prev) => prev.filter((s) => !toRemove.has(s.stepId)));
    }
    if (Array.isArray(rec.pairSnapshots) && rec.pairSnapshots.length > 0) {
      try {
        await Promise.all(
          rec.pairSnapshots.map((item) =>
            fetch('/api/review/undo', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                cardId: item.cardId,
                prevSnapshot: item.prevSnapshot,
              }),
            }).catch(() => null),
          ),
        );
        scheduleBackgroundCloudPush();
      } catch {}
    } else if (rec.cardId && rec.prevSnapshot) {
      try {
        const res = await fetch('/api/review/undo', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            cardId: rec.cardId,
            prevSnapshot: rec.prevSnapshot,
          }),
        });
        const data = await res.json();
        if (data?.card) {
          setSteps((prev) =>
            prev.map((s) =>
              s.card?.id === data.card.id
                ? {
                    ...s,
                    card: data.card,
                  }
                : s,
            ),
          );
        }
        scheduleBackgroundCloudPush();
      } catch {
        // Ignora erro offline silencioso
      }
    }
  }
  async function handleRedoCurrentStep() {
    if (!currentStep) return;
    await undoRecordedStep(currentStep);
    setStepResetNonce((n) => n + 1);
  }
  async function handleAcceptTypedAsCorrect() {
    if (!currentStep || !card || feedback?.correct) return;
    await undoRecordedStep(currentStep);
    errorCountsRef.current[card.id] = Math.max(0, (errorCountsRef.current[card.id] || 1) - 1);
    await submitCardReview({
      correct: true,
      accuracy: 0.92,
      almostNote: 'Resposta considerada correta por equivalência!',
    });
  }
  async function handleGoBackStep() {
    // Se respondeu o card atual e clicou em "Desfazer / Voltar": reverte o cálculo FSRS e o XP imediatamente!
    if (feedback && currentStep) {
      await undoRecordedStep(currentStep);
      setStepResetNonce((n) => n + 1);
      setUndoBannerMsg('Última resposta desfeita');
      setTimeout(() => setUndoBannerMsg(''), 2200);
      return;
    }
    if (currentIndex <= 0) {
      setStepResetNonce((n) => n + 1);
      return;
    }
    const prevStep = steps[currentIndex - 1];
    await undoRecordedStep(prevStep);
    setCurrentIndex((i) => Math.max(0, i - 1));
    setUndoBannerMsg('Última resposta desfeita');
    setTimeout(() => setUndoBannerMsg(''), 2200);
  }
  function handleInlineCardSaved(updatedCard) {
    if (!updatedCard?.id) return;
    setSteps((prev) =>
      prev.map((s) =>
        s.card?.id === updatedCard.id
          ? {
              ...s,
              card: {
                ...s.card,
                ...updatedCard,
              },
            }
          : s,
      ),
    );
  }
  async function handleManualIntervalOverride(rating) {
    if (!card) return;
    // Se já houve revisão neste passo, desfaz antes de gravar o intervalo forçado manualmente
    const existingRec = stepRecordsRef.current[currentStep?.stepId];
    if (existingRec?.prevSnapshot) {
      await fetch('/api/review/undo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          cardId: card.id,
          prevSnapshot: existingRec.prevSnapshot,
        }),
      }).catch(() => {});
    }
    const res = await fetch('/api/review', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        cardId: card.id,
        reviewId: generateStableId('review'),
        correct: rating >= 2,
        manualRating: rating,
        forceManualRating: true,
        responseTimeMs: existingRec?.elapsedMs || liveElapsedMs || 6000,
        exerciseMode: currentStep.stepType,
      }),
    });
    const data = await res.json();
    if (data.scheduled) {
      if (existingRec && data.prevSnapshot) {
        existingRec.prevSnapshot = data.prevSnapshot;
      }
      setFeedback((prev) => ({
        ...prev,
        humanInterval: data.scheduled.humanInterval,
        coachMessage: `Intervalo ajustado manualmente! Próxima revisão agendada para ${data.scheduled.humanInterval}.`,
      }));
      setShowManualIntervals(false);
    }
  }
  async function handleCompleteTeachStep() {
    if (reviewInFlightRef.current) return;
    reviewInFlightRef.current = true;
    try {
      if (card?.id && !isFreeReview) {
        await fetch(`/api/cards/${card.id}/taught`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ freeReview: isFreeReview }),
        }).catch(() => {});
        scheduleBackgroundCloudPush();
        setSessionXp((x) => x + 4);
      }
      advanceNext();
    } finally {
      reviewInFlightRef.current = false;
    }
  }
  function advanceNext() {
    const timeIsUp = quickLimitSec !== null && sessionElapsedSec >= quickLimitSec;
    if (timeIsUp || currentIndex + 1 >= steps.length) {
      setFinished(true);
      triggerConfetti({
        particleCount: 90,
        spread: 70,
        origin: {
          y: 0.6,
        },
      });
      onSessionFinished?.();
    } else {
      setCurrentIndex((i) => i + 1);
    }
  }
  function handleUseHint() {
    const nextLevel = stepHintLevel + 1;
    setStepHintLevel(nextLevel);
    setHintsUsed((h) => h + 1);
    const stepType = currentStep?.stepType;

    // 1) Combinar Pares (`match_pairs`): seleciona um item restante e destaca seu par exato em dourado!
    if (stepType === 'match_pairs') {
      const unmatched = (currentStep?.pairs || []).filter(
        (p) => !matchedCardIds.includes(p.cardId),
      );
      if (unmatched.length === 0) return;
      const targetPair = unmatched.find((p) => p.cardId === selectedLeftPair) || unmatched[0];
      setSelectedLeftPair(targetPair.cardId);
      setHintedPairCardId(targetPair.cardId);
      setShowHintBanner(
        `Dica: Conecte "${targetPair.left}" ao par destacado em dourado na coluna da direita!`,
      );
      return;
    }
    if (!card) return;
    const baseClue = deriveCardSmartHint(card, nextLevel);

    // 2) Múltipla Escolha (`quiz`): elimina 1 alternativa incorreta a cada dica (até restarem 2) + exibe pista!
    if (stepType === 'quiz') {
      const wrongCandidates = quizOptions.filter(
        (opt) => !eliminatedOptions.includes(opt) && opt !== quizCorrectDisplay,
      );
      if (
        wrongCandidates.length > 1 ||
        (wrongCandidates.length === 1 && quizOptions.length > 2 && eliminatedOptions.length === 0)
      ) {
        const toEliminate = wrongCandidates[0];
        setEliminatedOptions((prev) => [...prev, toEliminate]);
        if (selectedQuizOption === toEliminate) {
          setSelectedQuizOption(null);
        }
        setShowHintBanner(`${baseClue} · (Eliminamos 1 alternativa incorreta!)`);
      } else {
        setShowHintBanner(deriveCardSmartHint(card, nextLevel + 1));
      }
      return;
    }

    // 3) Ordenar Blocos (`word_bank`): encaixa automaticamente o próximo bloco correto na bandeja!
    if (stepType === 'word_bank' && wordBankTargetBlocks.length > 0) {
      let validPrefix = 0;
      while (
        validPrefix < pickedWordIndices.length &&
        validPrefix < wordBankTargetBlocks.length &&
        wordBankPool[pickedWordIndices[validPrefix]]?.text === wordBankTargetBlocks[validPrefix]
      ) {
        validPrefix += 1;
      }
      const cleanPicked = pickedWordIndices.slice(0, validPrefix);
      if (validPrefix < wordBankTargetBlocks.length) {
        const neededText = wordBankTargetBlocks[validPrefix];
        const poolIdx = wordBankPool.findIndex(
          (item, idx) => !cleanPicked.includes(idx) && item.text === neededText,
        );
        if (poolIdx !== -1) {
          setPickedWordIndices([...cleanPicked, poolIdx]);
          setShowHintBanner(
            `Encaixamos o bloco #${validPrefix + 1} ("${neededText}")! ${baseClue}`,
          );
          return;
        }
      }
      setShowHintBanner(baseClue);
      return;
    }

    // 4) Cloze (`cloze`): elimina sugestão errada e, no 2º clique, inicia o preenchimento!
    if (stepType === 'cloze') {
      const target = clozeParsed.target || card.cloze_target || extractCoreAnswerOnly(card.back);
      const wrongOpts = clozeOptions.filter(
        (opt) => !eliminatedOptions.includes(opt) && opt !== target,
      );
      if (wrongOpts.length > 1) {
        setEliminatedOptions((prev) => [...prev, wrongOpts[0]]);
        setShowHintBanner(`${baseClue} · (1 sugestão incorreta removida!)`);
      } else {
        const plainTarget = stripLatexToPlainMath(target);
        if (plainTarget && !typedValue) {
          setTypedValue(plainTarget.slice(0, Math.max(2, Math.ceil(plainTarget.length * 0.4))));
        }
        setShowHintBanner(deriveCardSmartHint(card, nextLevel + 1));
      }
      return;
    }

    // 5) Mapa Mental com Lacunas (`mindmap_cloze`): 1º clique dá pista, 2º+ preenche 1 lacuna aberta!
    if (stepType === 'mindmap_cloze') {
      if (nextLevel >= 2) {
        setMindmapHintTrigger((t) => t + 1);
        setShowHintBanner(
          `Dica Nível ${nextLevel}: Preenchemos automaticamente uma lacuna do mapa mental! ${baseClue}`,
        );
      } else {
        setShowHintBanner(baseClue);
      }
      return;
    }

    // 6) Digitação (`typing`): 1º clique mostra pista, 2º+ revela início no campo de texto!
    if (stepType === 'typing') {
      if (nextLevel >= 2) {
        const plainAns = stripLatexToPlainMath(extractCoreAnswerOnly(card.back));
        const revealChars = Math.min(
          plainAns.length,
          Math.max(2, Math.ceil((plainAns.length * Math.min(nextLevel - 1, 2)) / 3)),
        );
        setTypedValue(plainAns.slice(0, revealChars));
        setShowHintBanner(
          `Preenchemos o início da resposta (${revealChars}/${plainAns.length} caracteres)!`,
        );
      } else {
        setShowHintBanner(baseClue);
      }
      return;
    }

    // 7) Flashcard / Oclusão / HTML Interativo: dicas progressivas Nível 1 -> Nível 2+
    setShowHintBanner(
      nextLevel > 1 ? `[Dica ${nextLevel}] ${deriveCardSmartHint(card, nextLevel)}` : baseClue,
    );
  }
  function checkQuizSelection() {
    if (!selectedQuizOption || !card) return;
    const isCorrect = selectedQuizOption === quizCorrectDisplay;
    submitCardReview({
      correct: isCorrect,
    });
  }
  function checkWordBank() {
    if (!card) return;
    const builtSentence = pickedWordIndices.map((idx) => wordBankPool[idx]?.text).join(' ');
    const targetSentence = wordBankTargetBlocks.join(' ');
    const sim = similarityRatio(builtSentence, targetSentence);
    const hasPolarityConflict = hasConceptPolarityConflict(builtSentence, targetSentence);
    const allBlocksCountMatch = pickedWordIndices.length === wordBankTargetBlocks.length;
    const isOk = !hasPolarityConflict && (allBlocksCountMatch ? sim >= 0.92 : sim >= 0.98);
    submitCardReview({
      correct: isOk,
      accuracy: sim,
      almostNote:
        isOk && sim < 1 ? `Pequena variação aceita! Forma ideal: ${targetSentence}` : '',
    });
  }
  function checkClozeAnswer(val) {
    const chosen = val ?? typedValue;
    if (!chosen || !card) return;
    const target = clozeParsed.target || card.cloze_target || card.back;
    const sim = similarityRatio(chosen, target);
    const clickedDistractorBtn =
      val !== undefined ? val !== target : clozeOptions.includes(chosen) && chosen !== target;
    const smartEval =
      !clickedDistractorBtn && chosen !== target
        ? evaluateSmartTypingRecall(
            chosen,
            {
              ...card,
              back: target,
              quiz_answer: target,
              cloze_target: target,
            },
            similarityRatio,
          )
        : null;
    const isOk = chosen === target || (!clickedDistractorBtn && Boolean(smartEval?.correct));
    const acc = chosen === target ? 1 : Math.max(sim, smartEval?.accuracy || 0);
    submitCardReview({
      correct: isOk,
      accuracy: acc,
      almostNote:
        isOk && chosen.trim().toLowerCase() !== target.trim().toLowerCase()
          ? smartEval?.almostNote || `Quase idêntico! Forma de referência: ${target}`
          : '',
    });
  }
  function checkTypingAnswer(e) {
    e?.preventDefault();
    if (!typedValue.trim() || !card) return;
    const evaluated = evaluateSmartTypingRecall(typedValue, card, similarityRatio);
    submitCardReview({
      correct: evaluated.correct,
      accuracy: evaluated.accuracy,
      almostNote: evaluated.almostNote,
    });
  }

  // Lógica Combinar Pares (Match Pairs)
  useEffect(() => {
    if (selectedLeftPair !== null && selectedRightPair !== null) {
      const pairsArr = currentStep?.pairs || [];
      const leftObj = pairsArr.find((p) => p.cardId === selectedLeftPair);
      const rightObj = pairsArr.find((p) => p.cardId === selectedRightPair);
      const normPairTxt = (s = '') =>
        String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/\s+/g, ' ')
          .trim();
      const isEquivalentRight =
        Boolean(leftObj && rightObj) && normPairTxt(leftObj.right) === normPairTxt(rightObj.right);

      if (selectedLeftPair === selectedRightPair || isEquivalentRight) {
        const nextMatchedLeft = [...matchedCardIds, selectedLeftPair];
        const nextMatchedRight = [...matchedRightCardIds, selectedRightPair];
        setMatchedCardIds(nextMatchedLeft);
        setMatchedRightCardIds(nextMatchedRight);
        if (hintedPairCardId === selectedLeftPair || hintedPairCardId === selectedRightPair) {
          setHintedPairCardId(null);
        }
        setSelectedLeftPair(null);
        setSelectedRightPair(null);
        if (nextMatchedLeft.length >= pairsArr.length && pairsArr.length > 0 && !reviewInFlightRef.current) {
          reviewInFlightRef.current = true;
          freezeResponseTimer();
          const elapsed = Math.max(1200, accumulatedMsRef.current);
          const perCardMs = Math.max(800, Math.round(elapsed / pairsArr.length));
          const roundAccuracy =
            pairMistakesCount === 0 ? 1 : Math.max(0.65, 1 - pairMistakesCount * 0.15);
          const roundMastery = Math.max(62, 98 - pairMistakesCount * 10);
          const stepIdSnapshot = currentStep.stepId;

          Promise.all(
            pairsArr.map((p) =>
              fetch('/api/review', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  cardId: p.cardId,
                  reviewId: `${sessionData.sessionId || 'session'}:${stepIdSnapshot}:pair:${p.cardId}`,
                  visitId: `${sessionData.sessionId || 'session'}:${stepIdSnapshot}:pair:${p.cardId}`,
                  correct: true,
                  accuracy: roundAccuracy,
                  responseTimeMs: perCardMs,
                  hintsUsed,
                  attempts: 1 + pairMistakesCount,
                  manualRating: pairMistakesCount === 0 ? 3 : 2,
                  exerciseMode: 'match_pairs',
                  freeReview: isFreeReview,
                }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .catch(() => null),
            ),
          )
            .then((responses) => {
              const pairSnapshots = [];
              responses.forEach((data, idx) => {
                if (data?.prevSnapshot && pairsArr[idx]?.cardId) {
                  pairSnapshots.push({
                    cardId: pairsArr[idx].cardId,
                    prevSnapshot: data.prevSnapshot,
                  });
                }
              });
              if (stepRecordsRef.current[stepIdSnapshot]) {
                stepRecordsRef.current[stepIdSnapshot].pairSnapshots = pairSnapshots;
              }
              scheduleBackgroundCloudPush();
            })
            .finally(() => {
              reviewInFlightRef.current = false;
            });

          const bonusXp = pairMistakesCount === 0 ? 20 : 14;
          setSessionXp((x) => x + bonusXp);
          setCorrectCount((c) => c + 1);
          setCombo((c) => {
            const next = c + 1;
            setMaxCombo((m) => Math.max(m, next));
            return next;
          });
          stepRecordsRef.current[currentStep.stepId] = {
            stepId: currentStep.stepId,
            cardId: null,
            prevSnapshot: null,
            elapsedMs: elapsed,
            masteryScore: roundMastery,
            correct: true,
            xpEarned: bonusXp,
            spawnedStepIds: [],
          };
          setFeedback({
            correct: true,
            label: 'Todos os pares conectados!',
            coachMessage:
              pairMistakesCount === 0
                ? 'Excelente velocidade de associação! Você conectou todos os conceitos sem hesitar.'
                : `Todos os pares foram conectados (${pairMistakesCount} ${pairMistakesCount === 1 ? 'tentativa ajustada' : 'tentativas ajustadas'}). Confira o resumo completo abaixo!`,
            humanInterval: isFreeReview ? 'Prática livre' : 'Memória consolidada',
            retrievability: roundMastery,
            responseTimeSec: Math.round(elapsed / 100) / 10,
            xp: bonusXp,
            isPairsBonus: true,
          });
        }
      } else {
        setPairMistakesCount((m) => m + 1);
        setPairMistakeFlash(true);
        setTimeout(() => {
          setPairMistakeFlash(false);
          setSelectedLeftPair(null);
          setSelectedRightPair(null);
        }, 450);
      }
    }
  }, [selectedLeftPair, selectedRightPair, matchedCardIds, currentStep]);

  const activeCardFlag = rawCard
    ? cardFlagOverrides[rawCard.id] !== undefined
      ? cardFlagOverrides[rawCard.id]
      : Number(rawCard.flag || 0)
    : 0;
  const activeFlagMeta = getFlagMeta(activeCardFlag);

  async function handleToggleCardFlag(flagNum) {
    if (!rawCard) return;
    try {
      const res = await fetch(`/api/cards/${rawCard.id}/flag`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flag: flagNum }),
      });
      const data = await res.json();
      if (data.ok) {
        setCardFlagOverrides((prev) => ({ ...prev, [rawCard.id]: data.flag }));
        const meta = getFlagMeta(data.flag);
        setUndoBannerMsg(data.flag > 0 ? `${meta.label} marcada!` : 'Bandeira removida!');
        setTimeout(() => setUndoBannerMsg(''), 2200);
        scheduleBackgroundCloudPush('card-flag');
      }
    } catch {}
  }

  async function handleBuryCurrentCard() {
    if (!rawCard) return;
    try {
      await fetch(`/api/cards/${rawCard.id}/bury`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ burySiblings: true }),
      });
      setUndoBannerMsg('Cartão oculto até amanhã (Bury)!');
      setTimeout(() => setUndoBannerMsg(''), 2400);
      scheduleBackgroundCloudPush('card-bury');
      advanceNext();
    } catch {}
  }

  async function handleSuspendCurrentCard() {
    if (!rawCard) return;
    try {
      await fetch(`/api/cards/${rawCard.id}/suspend`, { method: 'POST' });
      setUndoBannerMsg('Cartão pausado (Suspended)!');
      setTimeout(() => setUndoBannerMsg(''), 2400);
      scheduleBackgroundCloudPush('card-suspend');
      advanceNext();
    } catch {}
  }

  // Atalhos de teclado 100% completos: Espaço/Enter, 1-4, Ctrl+1..4 (Bandeiras), -/= (Ocultar hoje), @ (Pausar), H (Dica), E (Editar), R (Áudio/Refazer), ? (Ajuda), Esc inteligente
  useEffect(() => {
    function onKeyDown(e) {
      if (e.defaultPrevented) return;
      if (finished || editingCard || zoomedImageUrl || showShortcutsHelp || hasOpenModal()) return;
      const isScratchFullscreen = Boolean(
        document.querySelector('[data-scratchpad-fullscreen="true"]'),
      );
      const activeEl = document.activeElement;
      const activeTag = activeEl?.tagName?.toLowerCase() || '';
      const isTypingField =
        activeTag === 'input' || activeTag === 'textarea' || activeEl?.isContentEditable;

      const keyStr = String(e.key || '');
      if (!keyStr) return;

      // Esc inteligente: fecha painéis auxiliares abertos antes de encerrar a sessão inteira
      if (keyStr === 'Escape') {
        if (isScratchFullscreen) return;
        e.preventDefault();
        if (quickHintOpen) {
          setQuickHintOpen(false);
          return;
        }
        if (showManualIntervals) {
          setShowManualIntervals(false);
          return;
        }
        if (showScratchpad) {
          setShowScratchpad(false);
          return;
        }
        if (isTypingField && activeEl?.blur) {
          activeEl.blur();
          return;
        }
        onClose?.();
        return;
      }

      // Ctrl+Z / Cmd+Z: quando o rascunho não está aberto, desfaz última resposta e reverte FSRS + XP
      if (
        !isTypingField &&
        !showScratchpad &&
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        keyStr.toLowerCase() === 'z'
      ) {
        if (currentIndex > 0 || feedback) {
          e.preventDefault();
          handleGoBackStep();
        }
        return;
      }

      // Ctrl+1..6 / Ctrl+0 (Anki Flags): marca ou limpa Bandeira Colorida imediatamente!
      if (!isTypingField && (e.metaKey || e.ctrlKey) && !e.shiftKey && /^[0-6]$/.test(keyStr) && rawCard) {
        e.preventDefault();
        handleToggleCardFlag(Number(keyStr));
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      // Se a lousa infinita estiver em Tela Cheia, reserva Espaço/M/Esc para a lousa (permitindo apenas S fechar)
      if (isScratchFullscreen && e.key !== 's' && e.key !== 'S') return;

      // Tecla `?`: abrir/fechar guia completo de atalhos estilo Anki
      if (!isTypingField && e.key === '?') {
        e.preventDefault();
        setShowShortcutsHelp((v) => !v);
        return;
      }

      // Tecla `-` ou `=`: Ocultar cartão até amanhã (Anki Bury)
      if (!isTypingField && (e.key === '-' || e.key === '=') && rawCard) {
        e.preventDefault();
        handleBuryCurrentCard();
        return;
      }

      // Tecla `@`: Pausar/Suspender cartão imediatamente (Anki Suspend)
      if (!isTypingField && e.key === '@' && rawCard) {
        e.preventDefault();
        handleSuspendCurrentCard();
        return;
      }

      // Tecla `R` antes do feedback: repetir áudio / leitura TTS (Anki Replay Audio)
      if (!isTypingField && !feedback && (e.key === 'r' || e.key === 'R') && card) {
        e.preventDefault();
        speakText(
          card.audio_text || (isFlashcardFlipped ? card.back : card.front),
          card.audio_lang || 'auto',
        );
        return;
      }

      // Tecla Z ou Seta Esquerda: desfazer última resposta / voltar 1 cartão
      if (!isTypingField && (e.key === 'z' || e.key === 'Z') && (currentIndex > 0 || feedback)) {
        e.preventDefault();
        handleGoBackStep();
        return;
      }

      // Tecla E: abrir editor do card ativo durante a sessão
      if (!isTypingField && (e.key === 'e' || e.key === 'E') && rawCard) {
        e.preventDefault();
        setEditingCard(rawCard);
        return;
      }

      // Tecla S: abrir/fechar Mini-Rascunho Rápido na tela
      if (!isTypingField && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        setShowScratchpad((v) => !v);
        return;
      }

      // Tecla H: pedir dica rápida (funciona em todos os modos práticos, incluindo Combinar Pares!)
      if (
        !isTypingField &&
        !feedback &&
        (e.key === 'h' || e.key === 'H') &&
        currentStep?.stepType !== 'teach'
      ) {
        e.preventDefault();
        handleUseHint();
        return;
      }

      // Seta Esquerda: voltar um card e resetar resposta
      if (!isTypingField && e.key === 'ArrowLeft' && (currentIndex > 0 || feedback)) {
        e.preventDefault();
        handleGoBackStep();
        return;
      }

      // Tecla R quando feedback está aberto: refazer resposta deste mesmo card
      if (!isTypingField && feedback && (e.key === 'r' || e.key === 'R')) {
        e.preventDefault();
        handleRedoCurrentStep();
        return;
      }

      // Quando a gaveta de feedback já está aberta: Espaço ou Enter avança!
      if (feedback && !isTypingField && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        advanceNext();
        return;
      }

      // Card Teórico (teach): Espaço ou Enter avança para a prática!
      if (
        !feedback &&
        !isTypingField &&
        currentStep?.stepType === 'teach' &&
        (e.key === 'Enter' || e.key === ' ')
      ) {
        e.preventDefault();
        handleCompleteTeachStep();
        return;
      }

      // Múltipla Escolha (quiz): 1-4 seleciona alternativa, Espaço/Enter confirma
      if (!feedback && !isTypingField && currentStep?.stepType === 'quiz') {
        const num = Number(e.key);
        if (num >= 1 && num <= quizOptions.length) {
          const candOpt = quizOptions[num - 1];
          if (!eliminatedOptions.includes(candOpt)) {
            e.preventDefault();
            setSelectedQuizOption(candOpt);
          }
        } else if ((e.key === 'Enter' || e.key === ' ') && selectedQuizOption) {
          e.preventDefault();
          checkQuizSelection();
        }
        return;
      }

      // Completar Lacuna (cloze): 1-4 escolhe sugestão rápida quando fora do campo de texto
      if (!feedback && !isTypingField && currentStep?.stepType === 'cloze') {
        const num = Number(e.key);
        if (num >= 1 && num <= clozeOptions.length) {
          const chosen = clozeOptions[num - 1];
          if (!eliminatedOptions.includes(chosen)) {
            e.preventDefault();
            setTypedValue(chosen);
            checkClozeAnswer(chosen);
          }
        }
        return;
      }

      // Montar resposta (word_bank): 1-9 escolhe bloco disponível, Backspace desfaz último bloco, Enter/Espaço confirma
      if (!feedback && !isTypingField && currentStep?.stepType === 'word_bank') {
        const num = Number(e.key);
        if (num >= 1 && num <= 9) {
          const availableIndices = wordBankPool
            .map((_, idx) => idx)
            .filter((idx) => !pickedWordIndices.includes(idx));
          if (num <= availableIndices.length) {
            e.preventDefault();
            setPickedWordIndices((prev) => [...prev, availableIndices[num - 1]]);
          }
          return;
        }
        if (e.key === 'Backspace' && pickedWordIndices.length > 0) {
          e.preventDefault();
          setPickedWordIndices((prev) => prev.slice(0, -1));
          return;
        }
        if (pickedWordIndices.length > 0 && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          checkWordBank();
        }
        return;
      }

      // Frente → Verso (flashcard): Espaço/Enter vira (ou revela próximo passo), 1-4 avalia
      if (!feedback && currentStep?.stepType === 'flashcard') {
        if (!isFlashcardFlipped && !isTypingField && (e.key === ' ' || e.key === 'Enter')) {
          e.preventDefault();
          revealFlashcardAnswer();
        } else if (
          isFlashcardFlipped &&
          progressiveBack.isMultiStep &&
          revealedStepsCount < progressiveBack.totalSteps &&
          !isTypingField &&
          (e.key === ' ' || e.key === 'Enter')
        ) {
          e.preventDefault();
          setRevealedStepsCount((c) => Math.min(progressiveBack.totalSteps, c + 1));
        } else if (isFlashcardFlipped && !isTypingField && ['1', '2', '3', '4'].includes(e.key)) {
          e.preventDefault();
          const r = Number(e.key);
          submitCardReview({
            correct: r >= 2,
            manualRating: r,
          });
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });
  if (finished) {
    const answeredRecords = Object.values(stepRecordsRef.current);
    const avgTimeSec =
      answeredRecords.length > 0
        ? Math.round(
            answeredRecords.reduce((acc, r) => acc + (r.elapsedMs || 0), 0) /
              answeredRecords.length /
              100,
          ) / 10
        : 0;
    const avgMasteryPct =
      answeredRecords.length > 0
        ? Math.round(
            answeredRecords.reduce((acc, r) => acc + (r.masteryScore ?? 80), 0) /
              answeredRecords.length,
          )
        : 90;
    return jsx`<div
className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
<div
  className="bg-white rounded-3xl max-w-lg w-full p-8 text-center shadow-2xl border-2 border-indigo-100 animate-pop">
  <div
    className="w-20 h-20 mx-auto rounded-3xl bg-amber-100 text-amber-600 flex items-center justify-center mb-5 shadow-inner">
    <${Trophy}
      className="w-11 h-11" />
  </div>
  <h2
    className="text-3xl font-extrabold text-slate-900">
    Sessão concluída!
  </h2>
  <p
    className="text-slate-600 mt-2 text-sm leading-relaxed">
    Suas respostas foram salvas e as próximas revisões já estão agendadas no intervalo ideal.
  </p>
  <div
    className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 my-6">
    <div
      className="rounded-2xl bg-amber-50 border border-amber-200 p-3">
      <div
        className="text-[11px] font-bold uppercase text-amber-700">
        XP Ganho
      </div>
      <div
        className="text-xl font-black text-amber-600 mt-1">
        +
        ${sessionXp}
      </div>
    </div>
    <div
      className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3">
      <div
        className="text-[11px] font-bold uppercase text-emerald-700">
        Dominados
      </div>
      <div
        className="text-xl font-black text-emerald-600 mt-1">
        ${correctCount}
      </div>
    </div>
    <div
      className="rounded-2xl bg-sky-50 border border-sky-200 p-3">
      <div
        className="text-[11px] font-bold uppercase text-sky-700">
        Tempo Médio
      </div>
      <div
        className="text-xl font-black text-sky-700 mt-1">
        ${avgTimeSec}
        s/card
      </div>
    </div>
    <div
      className="rounded-2xl bg-indigo-50 border border-indigo-200 p-3">
      <div
        className="text-[11px] font-bold uppercase text-indigo-700">
        Domínio Real
      </div>
      <div
        className="text-xl font-black text-indigo-600 mt-1">
        ${avgMasteryPct}
        %
      </div>
    </div>
  </div>
  <div
    className="text-xs font-semibold text-slate-500 mb-5">
    ${'Combo máximo na sessão: '}
    <strong>
      ${Math.max(1, maxCombo)}
      x
    </strong>
  </div>
  <div className="space-y-2.5">
    ${
      steps.length > 0 &&
      stepRecordsRef.current[steps[steps.length - 1]?.stepId]?.prevSnapshot &&
      jsx`<button
        type="button"
        onClick=${async () => {
          const lastIdx = Math.max(0, steps.length - 1);
          await undoRecordedStep(steps[lastIdx]);
          setFinished(false);
          setCurrentIndex(lastIdx);
          setStepResetNonce((n) => n + 1);
        }}
        className="w-full py-3 rounded-2xl btn-duo-neutral font-bold text-xs sm:text-sm text-slate-700 inline-flex items-center justify-center gap-2 cursor-pointer">
        <${Undo2} className="w-4 h-4 text-indigo-600" />
        Desfazer última resposta e rever cartão
      </button>`
    }
    <button
      type="button"
      onClick=${onClose}
      className="w-full py-4 rounded-2xl btn-duo-green font-extrabold text-base cursor-pointer">
      Voltar para Minha Trilha 
    </button>
  </div>
</div>
</div>`;
  }
  if (!currentStep) {
    return jsx`<div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white rounded-3xl p-6 text-center shadow-2xl border border-slate-200 space-y-4">
        <h2 className="text-lg font-bold text-slate-900">
          Nenhum cartão encontrado nesta sessão
        </h2>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
          Não há cartões correspondentes ao filtro selecionado neste momento.
        </p>
        <button
          type="button"
          onClick=${onClose}
          className="w-full py-3 rounded-2xl btn-duo-green font-bold text-sm cursor-pointer">
          Voltar
        </button>
      </div>
    </div>`;
  }
  const progressPct = Math.round(((currentIndex + (feedback ? 1 : 0.2)) / steps.length) * 100);
  const remainingQuickSec = quickLimitSec !== null ? Math.max(0, quickLimitSec - sessionElapsedSec) : null;
  const formattedQuickRemaining =
    remainingQuickSec !== null
      ? `${Math.floor(remainingQuickSec / 60)}:${String(remainingQuickSec % 60).padStart(2, '0')}`
      : null;
  const isTimerFrozenForStep = Boolean(
    answerConfirmed ||
      feedback ||
      (currentStep?.stepType === 'flashcard' && isFlashcardFlipped),
  );
  const stageWidthClass =
    designCfg.reviewerCardWidth === 'narrow'
      ? 'max-w-xl'
      : designCfg.reviewerCardWidth === 'wide'
        ? 'max-w-4xl'
        : designCfg.reviewerCardWidth === 'full'
          ? 'max-w-6xl'
          : currentStep?.stepType === 'mindmap_cloze'
            ? 'max-w-4xl'
            : 'max-w-2xl';
  return jsx`<div
className="fixed inset-0 z-50 bg-slate-50 flex flex-col overflow-hidden">
<header
  className="bg-white border-b border-slate-200 px-3 sm:px-8 py-2.5 flex items-center gap-2 sm:gap-3">
  <button
    type="button"
    onClick=${onClose}
    title="Sair da sessão"
    className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer shrink-0">
    <${X}
      className="w-5 h-5" />
  </button>
  <button
    type="button"
    disabled=${currentIndex === 0 && !feedback}
    onClick=${handleGoBackStep}
    title="Desfazer última resposta e voltar 1 cartão (Ctrl+Z ou Z)"
    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer shrink-0">
    <${Undo2}
      className="w-3.5 h-3.5" />
    <span
      className="hidden sm:inline">
      Desfazer
    </span>
  </button>
  ${
    isFreeReview &&
    jsx`<span
      title="Revisão livre: nenhuma data de agendamento, XP ou estatística será alterada."
      className="hidden lg:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-semibold shrink-0">
      Revisão livre
    </span>`
  }
  ${
    undoBannerMsg &&
    jsx`<span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold shrink-0 animate-pop">
      ${undoBannerMsg}
    </span>`
  }
  <div
    className="flex-1 h-2.5 bg-slate-200 rounded-full overflow-hidden">
    <div
      className="h-full rounded-full bg-emerald-500 transition-all duration-300"
      style=${{
        width: `${Math.min(100, Math.max(6, progressPct))}%`,
      }} />
  </div>
  <span className="hidden md:inline text-xs font-semibold text-slate-500 tabular-nums shrink-0">
    ${currentIndex + 1}/${steps.length}
  </span>
  ${
    formattedQuickRemaining !== null &&
    jsx`<div
title="Tempo restante da sessão rápida"
className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-bold tabular-nums shrink-0">
<${Clock}
  className="w-3.5 h-3.5" />
<span>
  ${remainingQuickSec === 0 ? 'Concluindo cartão' : formattedQuickRemaining}
</span>
</div>`
  }
  ${
    currentStep.stepType !== 'teach' &&
    formattedQuickRemaining === null &&
    jsx`<${StepElapsedBadge}
      accumulatedMsRef=${accumulatedMsRef}
      lastTickMsRef=${lastTickMsRef}
      isTimerPaused=${isTimerPaused}
      isTimerFrozen=${isTimerFrozenForStep}
      frozenMs=${liveElapsedMs}
      stepKey=${`${currentIndex}-${currentStep?.stepId || ''}-${stepResetNonce}`} />`
  }
  <div className="inline-flex items-center gap-1.5 shrink-0">
    <button
      type="button"
      onClick=${() => setShowScratchpad((s) => !s)}
      title="Rascunho rápido de contas e anotações (Tecla S)"
      className=${`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
        showScratchpad
          ? 'border-indigo-500 bg-indigo-50 text-indigo-800'
          : 'border-slate-200 bg-white hover:bg-slate-100 text-slate-700'
      }`}>
      <${PenTool} className="w-3.5 h-3.5" />
      <span className="hidden lg:inline">Rascunho</span>
    </button>
    ${
      rawCard &&
      jsx`<div className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 bg-white">
        ${[1, 2, 3, 4].map((fNum) => {
          const fm = getFlagMeta(fNum);
          const selected = activeCardFlag === fNum;
          return jsx`<button
            key=${fNum}
            type="button"
            onClick=${() => handleToggleCardFlag(fNum)}
            title=${`${fm.label} (${fm.shortcut})`}
            className=${`w-4 h-4 rounded-full flex items-center justify-center cursor-pointer transition ${
              selected ? 'ring-2 ring-slate-900 scale-110' : 'opacity-55 hover:opacity-100'
            }`}>
            <span className=${`w-2.5 h-2.5 rounded-full ${fm.dotBg}`} />
          </button>`;
        })}
      </div>`
    }
    ${
      rawCard &&
      jsx`<button
        type="button"
        onClick=${handleBuryCurrentCard}
        title="Ocultar este cartão até amanhã (Tecla -)"
        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">
        <${EyeOff} className="w-3.5 h-3.5 text-slate-500" />
        <span className="hidden lg:inline">Ocultar</span>
      </button>`
    }
    ${
      rawCard &&
      jsx`<button
        type="button"
        onClick=${() => setEditingCard(rawCard)}
        title="Editar este cartão sem sair da sessão (Tecla E)"
        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">
        <${Pencil} className="w-3.5 h-3.5 text-slate-500" />
        <span className="hidden lg:inline">Editar</span>
      </button>`
    }
    <button
      type="button"
      onClick=${() => setShowShortcutsHelp(true)}
      title="Atalhos de teclado (Tecla ?)"
      className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 cursor-pointer">
      <${Keyboard} className="w-4 h-4" />
    </button>
  </div>
  ${
    combo >= 2 &&
    jsx`<div
      className="hidden lg:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-orange-50 border border-orange-200 text-orange-700 font-bold text-xs shrink-0">
      <${Flame} className="w-3.5 h-3.5 fill-orange-500 text-orange-600" />
      ${combo}x
    </div>`
  }
  ${
    !profile?.relaxed_mode &&
    jsx`<div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 text-xs font-bold text-slate-700 shrink-0">
      <${Heart} className="w-3.5 h-3.5 text-rose-500 fill-rose-500" />
      <span>${profile?.hearts ?? 5}</span>
    </div>`
  }
</header>
<main
  className="flex-1 overflow-y-auto px-4 py-5 sm:py-7">
  <div
    className=${`${stageWidthClass} mx-auto space-y-4 ag-reviewer-stage`}>
    <div
      className="flex flex-wrap items-center justify-between gap-2.5 bg-white border border-slate-200 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-700">
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <${Sparkles} className="w-4 h-4 text-indigo-600 shrink-0" />
        <span className="font-medium text-slate-700">
          ${currentStep.instructionBanner}
        </span>
        ${
          activeCardFlag > 0 &&
          jsx`<span className=${`px-2 py-0.5 rounded-full border text-[10px] font-bold ${activeFlagMeta.badgeCls}`}>
            ${activeFlagMeta.label}
          </span>`
        }
      </div>
      <div className="flex items-center gap-2 shrink-0">
        ${
          card?._variantTotal > 1 &&
          !feedback &&
          jsx`<button
            type="button"
            onClick=${() => {
              setVariantOffset((v) => v + 1);
              setIsFlashcardFlipped(false);
              setSelectedQuizOption(null);
            }}
            title="Sortear outros valores numéricos para não decorar o gabarito"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 cursor-pointer">
            <${Dices} className="w-3.5 h-3.5" />
            Outros valores (${(card._variantIdx || 0) + 1}/${card._variantTotal})
          </button>`
        }
        ${
          currentStep.stepType !== 'teach' &&
          !feedback &&
          jsx`<button
            type="button"
            onClick=${handleUseHint}
            title="Pedir dica progressiva (Tecla H)"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">
            <${Lightbulb} className="w-3.5 h-3.5 text-amber-500" />
            ${stepHintLevel > 0 ? `Dica (${stepHintLevel})` : 'Dica'}
          </button>`
        }
      </div>
    </div>
    ${
      isBlindExam &&
      !feedback &&
      jsx`<div
className="rounded-2xl bg-slate-900 text-slate-100 px-4 py-2.5 text-xs font-bold flex items-center justify-between gap-2">
<span>
  Modo Prova Misturado: identifique o método/fórmula sem ver o nome da subpasta!
</span>
<span
  className="px-2 py-0.5 rounded-lg bg-white/15 text-amber-300">
  Subpasta oculta
</span>
</div>`
    }
    ${
      showScratchpad &&
      jsx`<${ScratchpadDrawer}
stepKey=${currentStep.stepId}
questionPreview=${card?.front || currentStep.instructionBanner || ''}
onClose=${() => setShowScratchpad(false)} />`
    }
    ${
      showHintBanner &&
      jsx`<div
key=${`hint-${stepHintLevel}-${showHintBanner}`}
className="rounded-2xl bg-amber-50 border-2 border-amber-300 px-4 py-3 text-xs sm:text-sm text-amber-950 font-semibold flex items-start justify-between gap-2 animate-pop shadow-2xs">
<div
  className="flex items-start gap-2 min-w-0">
  <${Lightbulb}
    className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
  <span
    className="leading-relaxed break-words">
    <${RichMathText}
      text=${showHintBanner} />
  </span>
</div>
<button
  type="button"
  onClick=${() => setShowHintBanner('')}
  title="Ocultar aviso de dica"
  className="text-amber-700/70 hover:text-amber-950 p-0.5 cursor-pointer shrink-0">
  <${X}
    className="w-3.5 h-3.5" />
</button>
</div>`
    }
    ${
      card?.molecule_3d &&
      currentStep.stepType !== 'match_pairs' &&
      jsx`<${Molecule3DViewer}
moleculeData=${card.molecule_3d} />`
    }
    ${
      card?.image_url &&
      brokenImageSrc !== card.image_url &&
      currentStep.stepType !== 'match_pairs' &&
      jsx`<div
className="bg-white rounded-3xl border-2 border-indigo-100 p-3 sm:p-4 shadow-sm text-center space-y-2 animate-pop">
<img
  src=${card.image_url}
  alt=${card.image_caption || card.title || 'Ilustração do cartão'}
  onError=${() => setBrokenImageSrc(card.image_url)}
  onClick=${() => setZoomedImageUrl(card.image_url)}
  className="max-h-60 w-auto max-w-full mx-auto rounded-2xl object-contain cursor-zoom-in border border-slate-100" />
${
  card.image_caption &&
  jsx`<div
className="text-xs font-semibold text-slate-500">
${''}
${card.image_caption}
${' '}
<span
  className="text-indigo-500 font-bold">
  (toque para ampliar)
</span>
</div>`
}
</div>`
    }
    ${
      currentStep.stepType === 'teach' &&
      card &&
      jsx`<div
className="bg-white rounded-3xl border-2 border-indigo-200 p-6 sm:p-8 shadow-sm space-y-5 animate-pop">
<div
  className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-100 text-indigo-800 text-xs font-extrabold uppercase tracking-wide">
  Passo Guiado · Aprenda Primeiro
</div>
<div
  className="flex items-start justify-between gap-3">
  <h2
    className="text-xl sm:text-2xl font-extrabold text-slate-900 leading-snug">
    <${RichMathText}
      text=${unwrapAllClozeText(card.front)} />
  </h2>
  ${
    (card.audio_text || card.back) &&
    jsx`<button
type="button"
onClick=${() => speakText(card.audio_text || card.back, card.audio_lang || 'pt-BR')}
className="p-3 rounded-2xl bg-indigo-50 text-indigo-600 hover:bg-indigo-100 shrink-0 cursor-pointer"
title="Ouvir pronúncia / leitura">
<${Volume2}
  className="w-5 h-5" />
</button>`
  }
</div>
<div
  className="rounded-2xl bg-emerald-50 border-2 border-emerald-200 p-5">
  <div
    className="text-xs font-bold uppercase text-emerald-700 mb-2">
    Ideia Central / Resposta
  </div>
  ${
    hasInteractiveHtmlControls(card.back)
      ? jsx`<${HtmlSandboxRunner}
cardId=${`teach-back-${card.id}`}
html=${card.back}
compact
previewMode />`
      : jsx`<div
className=${/<br\s*\/?>|\n/i.test(card.back || '') || (card.back || '').length > 95 ? 'text-base sm:text-lg font-semibold text-emerald-950 leading-relaxed' : 'text-lg sm:text-xl font-bold text-emerald-950 leading-relaxed'}>
<${RichMathText}
  text=${card.back} />
</div>`
  }
</div>
${
  Array.isArray(card.mindmap?.branches) &&
  card.mindmap.branches.length > 0 &&
  jsx`<${MindMapClozePlayer}
card=${card}
previewMode />`
}
${
  card.explanation &&
  jsx`<div
className="rounded-2xl bg-slate-50 border border-slate-200 p-4 text-sm text-slate-700 leading-relaxed">
<strong
  className="text-slate-900 block mb-1">
  Explicação Passo a Passo:
</strong>
<${RichMathText}
  text=${card.explanation} />
</div>`
}
${
  card.mnemonic &&
  jsx`<div
className="rounded-2xl bg-amber-50/80 border border-amber-200 p-4 text-sm text-amber-950">
<strong
  className="block mb-0.5">
  Atalho de Memória:
</strong>
<${RichMathText}
  text=${card.mnemonic} />
</div>`
}
<button
  type="button"
  onClick=${handleCompleteTeachStep}
  className="w-full py-4 rounded-2xl btn-duo-primary font-extrabold text-base flex items-center justify-center gap-2 cursor-pointer">
  Entendi! Vamos praticar esse conceito (+4 XP)
  <${ArrowRight}
    className="w-5 h-5" />
</button>
</div>`
    }
    ${
      currentStep.stepType === 'quiz' &&
      card &&
      jsx`<div
className="bg-white rounded-3xl border-2 border-slate-200 p-6 sm:p-8 shadow-sm space-y-6 animate-pop">
<div
  className="flex items-start justify-between gap-3">
  <h2
    className="text-xl sm:text-2xl font-extrabold text-slate-900 leading-snug">
    <${RichMathText}
      text=${safeFrontText} />
  </h2>
  ${
    card.audio_text &&
    jsx`<button
type="button"
onClick=${() => speakText(card.audio_text, card.audio_lang || 'en-US')}
className="p-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer">
<${Volume2}
  className="w-5 h-5" />
</button>`
  }
</div>
<div
  className="space-y-3">
  ${quizOptions.map((opt, idx) => {
    const isEliminated = eliminatedOptions.includes(opt) && !feedback;
    const isSelected = selectedQuizOption === opt;
    const isCorrectOpt = opt === quizCorrectDisplay;
    let styleClass = 'btn-duo-neutral text-slate-800';
    if (feedback) {
      if (isCorrectOpt) {
        styleClass = 'bg-emerald-50 border-2 border-emerald-500 text-emerald-900 font-bold';
      } else if (isSelected && !isCorrectOpt) {
        styleClass = 'bg-rose-50 border-2 border-rose-400 text-rose-900';
      }
    } else if (isEliminated) {
      styleClass =
        'bg-slate-100 border-2 border-dashed border-slate-200 text-slate-400 line-through opacity-55 cursor-not-allowed';
    } else if (isSelected) {
      styleClass =
        'bg-indigo-50 border-2 border-indigo-500 border-b-4 text-indigo-950 font-semibold';
    }
    return jsx`<button
key=${opt}
type="button"
disabled=${Boolean(feedback) || isEliminated}
onClick=${() => setSelectedQuizOption(opt)}
className=${`w-full text-left p-4 rounded-2xl flex items-start gap-3.5 cursor-pointer h-auto whitespace-normal break-words ${styleClass}`}>
<span
  className="w-7 h-7 rounded-lg border border-slate-300 bg-white text-xs font-extrabold flex items-center justify-center shrink-0 text-slate-600 mt-0.5">
  ${idx + 1}
</span>
<span
  className="text-sm sm:text-base leading-relaxed min-w-0 break-words">
  <${RichMathText}
    text=${opt} />
</span>
</button>`;
  })}
</div>
${
  !feedback &&
  jsx`<button
type="button"
disabled=${!selectedQuizOption}
onClick=${checkQuizSelection}
className=${`w-full py-4 rounded-2xl font-extrabold text-base cursor-pointer ${selectedQuizOption ? 'btn-duo-green' : 'bg-slate-200 text-slate-400 cursor-not-allowed'}`}>
Verificar Resposta
</button>`
}
</div>`
    }
    ${
      currentStep.stepType === 'word_bank' &&
      card &&
      jsx`<div
className="bg-white rounded-3xl border-2 border-slate-200 p-6 sm:p-8 shadow-sm space-y-6 animate-pop">
<div
  className="flex items-start justify-between gap-3">
    <div>
    <span
      className="text-xs font-bold uppercase text-indigo-600">
      Monte a resposta tocando nos blocos
    </span>
    <h2
      className="text-xl sm:text-2xl font-extrabold text-slate-900 mt-1">
      <${RichMathText}
        text=${safeFrontText} />
    </h2>
  </div>
  ${
    card.audio_text &&
    jsx`<button
type="button"
onClick=${() => speakText(card.audio_text, card.audio_lang || 'en-US')}
className="p-2.5 rounded-xl bg-indigo-50 text-indigo-600 hover:bg-indigo-100 cursor-pointer">
<${Volume2}
  className="w-5 h-5" />
</button>`
  }
</div>
<div
  className="min-h-24 rounded-2xl bg-slate-50 border-2 border-dashed border-slate-300 p-4 flex flex-wrap gap-2 items-center">
  ${
    pickedWordIndices.length === 0 &&
    jsx`<span
className="text-slate-400 text-sm">
Toque nos blocos abaixo na ordem correta...
</span>`
  }
  ${pickedWordIndices.map(
    (poolIdx, pos) => jsx`<button
key=${`${poolIdx}-${pos}`}
type="button"
disabled=${Boolean(feedback)}
onClick=${() => setPickedWordIndices((prev) => prev.filter((_, i) => i !== pos))}
className="px-3.5 py-2 rounded-xl bg-indigo-600 text-white font-bold text-sm shadow-sm hover:bg-indigo-700 cursor-pointer">
<${RichMathText}
  text=${wordBankPool[poolIdx]?.text || ''} />
</button>`,
  )}
</div>
<div
  className="flex flex-wrap gap-2.5 justify-center pt-2">
  ${wordBankPool.map((item, idx) => {
    const used = pickedWordIndices.includes(idx);
    return jsx`<button
key=${item.id}
type="button"
disabled=${used || Boolean(feedback)}
onClick=${() => setPickedWordIndices((prev) => [...prev, idx])}
className=${`px-4 py-2.5 rounded-xl text-sm font-bold cursor-pointer ${used ? 'bg-slate-100 text-transparent border-2 border-slate-200 select-none cursor-default' : 'btn-duo-neutral text-slate-800'}`}>
<span
  className=${used ? 'opacity-0 pointer-events-none' : ''}>
  <${RichMathText}
    text=${item.text} />
</span>
</button>`;
  })}
</div>
${
  !feedback &&
  jsx`<button
type="button"
disabled=${pickedWordIndices.length === 0}
onClick=${checkWordBank}
className=${`w-full py-4 rounded-2xl font-extrabold text-base cursor-pointer ${pickedWordIndices.length > 0 ? 'btn-duo-green' : 'bg-slate-200 text-slate-400 cursor-not-allowed'}`}>
Confirmar Sequência
</button>`
}
</div>`
    }
    ${
      currentStep.stepType === 'cloze' &&
      card &&
      jsx`<div
className="bg-white rounded-3xl border-2 border-slate-200 p-6 sm:p-8 shadow-sm space-y-6 animate-pop">
<div
  className="flex items-start justify-between gap-3">
  <div
    className="min-w-0 flex-1 space-y-1">
    <span
      className="text-xs font-bold uppercase text-emerald-600">
      Complete a lacuna da frase
    </span>
    ${
      clozeParsed.showQuestionHeading &&
      safeFrontText &&
      jsx`<h2
className="text-xl sm:text-2xl font-extrabold text-slate-900 leading-snug mt-1">
<${RichMathText}
  text=${safeFrontText} />
</h2>`
    }
  </div>
  ${
    card.audio_text &&
    jsx`<button
type="button"
onClick=${() => speakText(card.audio_text, card.audio_lang || 'en-US')}
className="p-2.5 rounded-xl bg-indigo-50 text-indigo-600 hover:bg-indigo-100 cursor-pointer">
<${Volume2}
  className="w-5 h-5" />
</button>`
  }
</div>
<div
  className=${`p-5 rounded-2xl bg-slate-50 border border-slate-200 text-slate-800 leading-relaxed ${clozeParsed.segments.some((s) => s.type === 'text' && /\n|<br/i.test(s.value || '')) ? 'text-base sm:text-lg font-semibold' : 'text-lg sm:text-xl font-bold'}`}>
  ${clozeParsed.segments.map((seg, idx) =>
    seg.type === 'cloze'
      ? feedback
        ? jsx`<span key=${idx} className="inline-flex flex-wrap items-baseline gap-1.5 mx-1.5 align-baseline">
            ${
              !feedback.correct &&
              typedValue &&
              jsx`<span className="inline-block px-2.5 py-0.5 rounded-xl bg-rose-100 border border-rose-300 text-rose-800 line-through text-sm font-bold">
                <${RichMathText} text=${typedValue} inline />
              </span>`
            }
            <span className="inline-block px-3 py-0.5 rounded-xl bg-emerald-100 border-2 border-emerald-500 text-emerald-900 font-extrabold">
              <${RichMathText} text=${seg.answer || clozeParsed.target || card.back} inline />
            </span>
          </span>`
        : jsx`<span
key=${idx}
className="inline-block mx-1.5 px-3 py-0.5 rounded-xl bg-indigo-100 border-2 border-indigo-400 text-indigo-800 font-extrabold align-baseline">
${
  typedValue
    ? jsx`<${RichMathText}
text=${typedValue}
inline />`
    : seg.hint
      ? `[ ${seg.hint} ]`
      : '______'
}
</span>`
      : jsx`<${RichMathText}
key=${idx}
text=${seg.value}
inlineFlow />`,
  )}
</div>
<div
  className="space-y-2">
  <div
    className="text-xs font-semibold text-slate-500">
    ${feedback ? 'Gabarito da lacuna:' : 'Toque em uma sugestão rápida ou digite abaixo:'}
  </div>
  <div
    className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
    ${clozeOptions.map((opt) => {
      const isEliminated = eliminatedOptions.includes(opt) && !feedback;
      const targetAns = clozeParsed.target || card.cloze_target || card.back;
      const isCorrectOpt = opt === targetAns;
      const isSelectedOpt = typedValue === opt;
      let optCls = 'btn-duo-neutral text-slate-800 cursor-pointer';
      if (feedback) {
        if (isCorrectOpt) {
          optCls = 'bg-emerald-50 border-2 border-emerald-500 text-emerald-900 font-extrabold cursor-default';
        } else if (isSelectedOpt) {
          optCls = 'bg-rose-50 border-2 border-rose-400 text-rose-900 cursor-default';
        } else {
          optCls = 'btn-duo-neutral text-slate-500 opacity-65 cursor-default';
        }
      } else if (isEliminated) {
        optCls =
          'bg-slate-100 border-2 border-dashed border-slate-200 text-slate-400 line-through opacity-55 cursor-not-allowed';
      }
      return jsx`<button
key=${opt}
type="button"
disabled=${Boolean(feedback) || isEliminated}
onClick=${() => {
  setTypedValue(opt);
  checkClozeAnswer(opt);
}}
className=${`p-3.5 rounded-2xl text-sm font-bold h-auto whitespace-normal break-words leading-relaxed ${optCls}`}>
<${RichMathText}
  text=${opt} />
</button>`;
    })}
  </div>
</div>
${
  !feedback &&
  jsx`<div
className="flex gap-2 pt-1">
<input
  type="text"
  value=${typedValue}
  onChange=${(e) => setTypedValue(e.target.value)}
  onKeyDown=${(e) => e.key === 'Enter' && checkClozeAnswer()}
  placeholder="Ou digite o termo da lacuna..."
  className="flex-1 px-4 py-3 rounded-2xl border-2 border-slate-200 focus:border-indigo-500 focus:outline-none text-sm font-medium" />
<button
  type="button"
  onClick=${() => checkClozeAnswer()}
  disabled=${!typedValue.trim()}
  className="px-6 py-3 rounded-2xl btn-duo-primary font-bold text-sm cursor-pointer disabled:opacity-40">
  Validar
</button>
</div>`
}
</div>`
    }
    ${
      currentStep.stepType === 'typing' &&
      card &&
      jsx`<form
onSubmit=${checkTypingAnswer}
className="bg-white rounded-3xl border-2 border-slate-200 p-6 sm:p-8 shadow-sm space-y-5 animate-pop">
<div className="space-y-1">
  <span
    className="text-xs font-bold uppercase text-indigo-600">
    Recordação Ativa Escrita
  </span>
  ${
    extractQuizThesisLine(card.back, card.quiz_answer || '').length > 48 &&
    jsx`<p className="text-xs text-slate-500 font-medium">
      Explique a ideia principal com suas próprias palavras (não precisa decorar palavra por palavra).
    </p>`
  }
</div>
<h2
  className="text-xl sm:text-2xl font-extrabold text-slate-900 leading-snug">
  <${RichMathText}
    text=${safeFrontText} />
</h2>
<input
  type="text"
  autoFocus
  disabled=${Boolean(feedback)}
  value=${typedValue}
  onChange=${(e) => setTypedValue(e.target.value)}
  placeholder="Digite sua resposta ou os pontos-chave..."
  className="w-full px-4 py-4 rounded-2xl border-2 border-slate-300 focus:border-indigo-500 focus:outline-none text-base font-semibold" />
${
  !feedback &&
  jsx`<button
type="submit"
disabled=${!typedValue.trim()}
className=${`w-full py-4 rounded-2xl font-extrabold text-base cursor-pointer ${typedValue.trim() ? 'btn-duo-green' : 'bg-slate-200 text-slate-400 cursor-not-allowed'}`}>
Confirmar Resposta Escrita
</button>`
}
</form>`
    }
    ${
      currentStep.stepType === 'flashcard' &&
      card &&
      jsx`<div
onTouchStart=${handleFlashcardGestureStart}
onTouchEnd=${handleFlashcardGestureEnd}
className="bg-white rounded-3xl border-2 border-indigo-200 p-6 sm:p-8 shadow-sm space-y-5 animate-pop">
<div
  className="flex flex-wrap items-center justify-between gap-2">
  <span
    className="px-3 py-1 rounded-full bg-indigo-100 text-indigo-800 text-xs font-extrabold uppercase">
    Cartão Frente e Verso
  </span>
  ${
    designCfg.mobileGestures !== false &&
    jsx`<span className="sm:hidden text-[11px] font-semibold text-slate-400">
      ${!isFlashcardFlipped ? 'Toque para virar' : 'Deslize: ← Rever · Lembrei →'}
    </span>`
  }
</div>
<div
  className="flex items-start justify-between gap-3">
  <h2
    className="text-xl sm:text-2xl font-extrabold text-slate-900 leading-snug">
    <${RichMathText}
      text=${safeFrontText} />
  </h2>
  <div className="flex items-center gap-1.5 shrink-0">
  ${
    (card.audio_text || card.front) &&
    jsx`<button
type="button"
onClick=${() => speakText(card.audio_text || card.front, card.audio_lang || 'auto')}
className="px-2.5 py-2 rounded-xl bg-indigo-50 text-indigo-700 hover:bg-indigo-100 inline-flex items-center gap-1 text-xs font-bold cursor-pointer"
title="Ouvir pronúncia automática no idioma do texto">
<${Volume2}
  className="w-4 h-4" />
<span className="text-[10px]">${getShortLangBadge(card.audio_lang || detectTextLanguage(card.audio_text || card.front))}</span>
</button>`
  }
  ${
    canRecordPronunciation() &&
    jsx`<button
type="button"
onClick=${handleToggleVoiceRecord}
title=${recordingVoice ? 'Parar e ouvir minha pronúncia' : 'Gravar minha voz para comparar pronúncia'}
className=${`px-2.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
  recordingVoice
    ? 'bg-rose-600 text-white animate-pulse'
    : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
}`}>
${recordingVoice ? jsx`<${PauseCircle} className="w-4 h-4" />` : jsx`<${Play} className="w-3.5 h-3.5" />`}
<span className="hidden sm:inline">${recordingVoice ? 'Parar' : 'Minha voz'}</span>
</button>`
  }
  ${
    recordedAudioUrl &&
    !recordingVoice &&
    jsx`<button
type="button"
onClick=${() => {
  try {
    new Audio(recordedAudioUrl).play();
  } catch {}
}}
className="px-2 py-2 rounded-xl bg-emerald-50 text-emerald-700 hover:bg-emerald-100 text-[11px] font-bold cursor-pointer">
Ouvir gravação
</button>`
  }
  </div>
</div>
${
  !isFlashcardFlipped
    ? jsx`<div
className="space-y-4 pt-1">
<div
  className="space-y-1.5">
  <label
    className="block text-xs font-bold text-slate-500">
    Rascunho mental opcional (escreva palavras-chave antes de virar para evitar a ilusão de saber):
  </label>
  <input
    type="text"
    value=${mentalDraft}
    onChange=${(e) => setMentalDraft(e.target.value)}
    onKeyDown=${(e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        revealFlashcardAnswer();
      }
    }}
    placeholder="Pense em silêncio ou anote seu palpite e aperte Enter..."
    className="w-full px-4 py-3 rounded-2xl border border-slate-200 bg-slate-50 text-sm font-medium focus:bg-white focus:border-indigo-400 focus:outline-none" />
</div>
<button
  type="button"
  onClick=${revealFlashcardAnswer}
  className="w-full py-4 rounded-2xl btn-duo-primary font-extrabold text-base flex items-center justify-center gap-2.5 cursor-pointer">
  <${RotateCw}
    className="w-5 h-5" />
  Já formulei a resposta → Virar Cartão (Espaço)
</button>
</div>`
    : jsx`<div
className="space-y-4 pt-2 border-t-2 border-dashed border-slate-200 animate-pop">
${
  mentalDraft.trim() &&
  jsx`<div
className="rounded-2xl bg-slate-100 px-4 py-2.5 text-xs text-slate-700">
<strong>
  Seu rascunho antes de virar:
</strong>
${' '}
${mentalDraft}
</div>`
}
<div
  className="rounded-2xl bg-emerald-50 border-2 border-emerald-200 p-5 space-y-2">
  <div
    className="flex items-center justify-between gap-2">
    <div
      className="text-xs font-extrabold uppercase text-emerald-700">
      Verso · Resposta Correta
    </div>
    ${
      card.back &&
      jsx`<button
type="button"
onClick=${() => speakText(card.back, 'auto')}
className="px-2 py-1 rounded-lg bg-white/80 hover:bg-white text-emerald-800 inline-flex items-center gap-1 text-[11px] font-bold cursor-pointer"
title="Ouvir pronúncia da resposta">
<${Volume2} className="w-3.5 h-3.5" />
${getShortLangBadge(detectTextLanguage(card.back))}
</button>`
    }
  </div>
  ${
    hasInteractiveHtmlControls(card.back)
      ? jsx`<${HtmlSandboxRunner}
cardId=${`flash-back-${card.id}`}
html=${card.back}
compact
previewMode />`
      : progressiveBack.isMultiStep
        ? jsx`<${StepByStepReveal}
            parsed=${progressiveBack}
            revealedCount=${revealedStepsCount}
            onRevealNext=${() =>
              setRevealedStepsCount((c) => Math.min(progressiveBack.totalSteps, c + 1))}
            onRevealUpTo=${(targetStep) =>
              setRevealedStepsCount((c) => Math.max(c, targetStep))}
            onRevealAll=${() => setRevealedStepsCount(progressiveBack.totalSteps)} />`
        : jsx`<div className="space-y-3">
${
  isClozeOriginCard &&
  clozeParsed.segments.some((s) => s.type === 'cloze') &&
  jsx`<div className="rounded-xl bg-white/85 border border-emerald-200 p-3.5 text-sm sm:text-base font-semibold text-slate-800 leading-relaxed">
    ${clozeParsed.segments.map((seg, sIdx) =>
      seg.type === 'cloze'
        ? jsx`<span
            key=${sIdx}
            className="inline-block mx-1 px-2.5 py-0.5 rounded-lg bg-emerald-100 border border-emerald-400 text-emerald-950 font-extrabold">
            <${RichMathText} text=${seg.answer} inline />
          </span>`
        : jsx`<${RichMathText} key=${sIdx} text=${seg.value} inlineFlow />`,
    )}
  </div>`
}
<div
  className=${/<br\s*\/?>|\n/i.test(card.back || '') || (card.back || '').length > 95 ? 'text-base sm:text-lg font-semibold text-emerald-950 leading-relaxed' : 'text-lg sm:text-xl font-bold text-emerald-950 leading-relaxed'}>
  <${RichMathText}
    text=${card.back || clozeParsed.target} />
</div>
</div>`
  }
</div>
${
  card.explanation &&
  (!progressiveBack.isMultiStep || revealedStepsCount >= progressiveBack.totalSteps) &&
  jsx`<div
className="rounded-2xl bg-slate-50 border border-slate-200 p-4 text-xs sm:text-sm text-slate-700 leading-relaxed">
<strong
  className=${/<br\s*\/?>|\n/i.test(card.explanation) ? 'text-slate-900 block mb-1' : 'text-slate-900'}>
  Embasamento completo:
  ${' '}
</strong>
<${RichMathText}
  text=${card.explanation} />
</div>`
}
${
  card.mnemonic &&
  (!progressiveBack.isMultiStep || revealedStepsCount >= progressiveBack.totalSteps) &&
  jsx`<div
className="rounded-2xl bg-amber-50/80 border border-amber-200 p-4 text-xs sm:text-sm text-amber-950 leading-relaxed">
<strong className="block mb-0.5">
  Resumo / Atalho de memória:
</strong>
<${RichMathText}
  text=${card.mnemonic} />
</div>`
}
${
  Array.isArray(card.mindmap?.branches) &&
  card.mindmap.branches.length > 0 &&
  (!progressiveBack.isMultiStep || revealedStepsCount >= progressiveBack.totalSteps) &&
  jsx`<${MindMapClozePlayer}
card=${card}
previewMode />`
}
${
  !feedback &&
  (!progressiveBack.isMultiStep || revealedStepsCount >= progressiveBack.totalSteps) &&
  jsx`<div
className="space-y-2 pt-1">
<div
  className="text-xs font-extrabold uppercase text-slate-500 text-center">
  Avalie honestamente sua recordação (Teclas 1 a 4):
</div>
<div
  className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
  ${[
    {
      r: 1,
      title: '1 · Esqueci',
      ivl: card.intervalPreview?.[1] || '5 min',
      cls: 'bg-rose-50 hover:bg-rose-100 border-2 border-rose-300 text-rose-900',
    },
    {
      r: 2,
      title: '2 · Difícil',
      ivl: card.intervalPreview?.[2] || '15 min',
      cls: 'bg-amber-50 hover:bg-amber-100 border-2 border-amber-300 text-amber-900',
    },
    {
      r: 3,
      title: '3 · Lembrei Bem',
      ivl: card.intervalPreview?.[3] || 'amanhã',
      cls: 'bg-emerald-50 hover:bg-emerald-100 border-2 border-emerald-400 text-emerald-950',
    },
    {
      r: 4,
      title: '4 · Fácil',
      ivl: card.intervalPreview?.[4] || '4 dias',
      cls: 'bg-indigo-50 hover:bg-indigo-100 border-2 border-indigo-300 text-indigo-950',
    },
  ].map(
    (btn) => jsx`<button
key=${btn.r}
type="button"
onClick=${() =>
  submitCardReview({
    correct: btn.r >= 2,
    manualRating: btn.r,
  })}
className=${`p-3 rounded-2xl text-center transition cursor-pointer ${btn.cls}`}>
<div
  className="font-extrabold text-xs sm:text-sm">
  ${btn.title}
</div>
<div
  className="text-[11px] font-bold opacity-80 mt-0.5">
  ${''}
  ${btn.ivl}
</div>
</button>`,
  )}
</div>
</div>`
}
</div>`
}
</div>`
    }
    ${
      currentStep.stepType === 'html_interactive' &&
      card &&
      jsx`<div
className="space-y-3 animate-pop">
<div
  className="px-1">
  <h2
    className="text-lg sm:text-xl font-extrabold text-slate-900">
    <${RichMathText}
      text=${card.title} />
  </h2>
  <p
    className="text-xs sm:text-sm text-slate-600">
    <${RichMathText}
      text=${card.front} />
  </p>
</div>
<${HtmlSandboxRunner}
  cardId=${card.id}
  html=${card.html_content}
  css=${card.css_content}
  js=${card.js_content}
  fallbackTitle=${card.title}
  fallbackFront=${card.front}
  fallbackBack=${card.back}
  fallbackDistractors=${card.distractors}
  fallbackExplanation=${card.explanation}
  onHint=${(msg) => setShowHintBanner(msg)}
  onComplete=${handleHtmlSandboxComplete} />
</div>`
    }
    ${
      currentStep.stepType === 'mindmap_cloze' &&
      card &&
      jsx`<${MindMapClozePlayer}
key=${`${currentStep.stepId}-${stepResetNonce}`}
card=${card}
disabled=${Boolean(feedback)}
hintFillTrigger=${mindmapHintTrigger}
onSubmitResult=${({ correct, accuracy, details }) =>
  submitCardReview({
    correct,
    accuracy,
    almostNote: details,
  })} />`
    }
    ${
      currentStep.stepType === 'match_pairs' &&
      jsx`<div
className="bg-white rounded-3xl border-2 border-slate-200 p-5 sm:p-7 shadow-sm space-y-5 animate-pop">
<div>
  <span
    className="text-xs font-extrabold uppercase text-amber-600">
    Rodada Dinâmica · Combinar Pares
  </span>
  <h2
    className="text-xl font-extrabold text-slate-900 mt-1">
    Toque em um item da esquerda e conecte ao seu par da direita!
  </h2>
</div>
<div
  className=${`grid grid-cols-1 sm:grid-cols-2 gap-3.5 transition-transform items-start ${pairMistakeFlash ? 'scale-[0.99]' : ''}`}>
  <div
    className="space-y-2.5">
    ${(currentStep.pairs || []).map((p) => {
      const done = matchedCardIds.includes(p.cardId);
      const active = selectedLeftPair === p.cardId;
      const isHinted = hintedPairCardId === p.cardId && !done;
      return jsx`<button
key=${`L-${p.cardId}`}
type="button"
disabled=${done}
onClick=${() => setSelectedLeftPair(p.cardId)}
className=${`w-full p-4 rounded-2xl text-left text-sm font-bold cursor-pointer transition-all h-auto whitespace-normal break-words leading-relaxed ${done ? 'bg-emerald-50 border-2 border-emerald-300 text-emerald-700 opacity-60 cursor-default' : active ? 'bg-indigo-600 text-white border-2 border-indigo-700 shadow-md' : isHinted ? 'bg-amber-50 border-2 border-amber-400 ring-2 ring-amber-300 text-amber-950' : 'btn-duo-neutral text-slate-800'}`}>
<${RichMathText}
  text=${p.left} />
</button>`;
    })}
  </div>
  <div
    className="space-y-2.5">
    ${shuffledRightPairs.map((p) => {
      const done = matchedRightCardIds.includes(p.cardId);
      const active = selectedRightPair === p.cardId;
      const isHinted = hintedPairCardId === p.cardId && !done;
      return jsx`<button
key=${`R-${p.cardId}`}
type="button"
disabled=${done}
onClick=${() => setSelectedRightPair(p.cardId)}
className=${`w-full p-4 rounded-2xl text-left text-sm font-semibold cursor-pointer transition-all h-auto whitespace-normal break-words leading-relaxed ${done ? 'bg-emerald-50 border-2 border-emerald-300 text-emerald-700 opacity-60 cursor-default' : active ? 'bg-indigo-600 text-white border-2 border-indigo-700 shadow-md' : isHinted ? 'bg-amber-50 border-2 border-amber-400 ring-3 ring-amber-300 text-amber-950 shadow-sm' : 'btn-duo-neutral text-slate-700'}`}>
<${RichMathText}
  text=${p.right} />
</button>`;
    })}
  </div>
</div>
</div>`
    }
  </div>
</main>
${
  feedback &&
  jsx`<footer
className=${`border-t-2 px-4 sm:px-8 py-5 animate-pop max-h-[54vh] overflow-y-auto ${feedback.correct ? 'bg-emerald-50 border-emerald-300 text-emerald-950' : 'bg-rose-50 border-rose-300 text-rose-950'}`}>
<div
  className="max-w-2xl mx-auto space-y-3">
  <div
    className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
    <div
      className="flex items-start gap-3 flex-1 min-w-0">
      ${
        feedback.correct
          ? jsx`<${CheckCircle2}
className="w-8 h-8 text-emerald-600 shrink-0 mt-0.5" />`
          : jsx`<${AlertCircle}
className="w-8 h-8 text-rose-600 shrink-0 mt-0.5" />`
      }
      <div
        className="space-y-1.5 flex-1 min-w-0">
        <div
          className="flex flex-wrap items-center gap-2">
          <span
            className="font-extrabold text-lg">
            ${feedback.label}
          </span>
          <span
            className="px-2.5 py-0.5 rounded-full bg-white/80 text-xs font-extrabold border border-current/20">
            +
            ${feedback.xp}
            ${' XP'}
          </span>
          <span
            className="px-2.5 py-0.5 rounded-full bg-white/80 text-xs font-bold">
            ${'Próxima revisão: '}
            ${feedback.humanInterval}
          </span>
          ${
            feedback.masteryScore !== null &&
            feedback.masteryScore !== undefined &&
            jsx`<span
className="px-2.5 py-0.5 rounded-full bg-white/80 text-xs font-bold">
${'Domínio: '}
${feedback.masteryScore}
${'% · '}
${feedback.responseTimeSec}
s
</span>`
          }
        </div>
        ${
          isBlindExam &&
          card?.deck_title &&
          jsx`<div
className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">
<${FolderOpen}
  className="w-3.5 h-3.5" />
${'Subpasta revelada: '}
${card.deck_title}
</div>`
        }
        ${
          feedback.almostNote &&
          jsx`<div
className="text-xs font-bold text-emerald-800">
<${RichMathText}
  text=${feedback.almostNote} />
</div>`
        }
        ${
          card &&
          currentStep?.stepType !== 'flashcard' &&
          (() => {
            const cleanBackNorm = unwrapAllClozeText(card.back || '').trim().toLowerCase();
            const rawExp = String(card.explanation || '').trim();
            const hasDistinctExp =
              Boolean(rawExp) &&
              rawExp.toLowerCase() !== cleanBackNorm &&
              rawExp.toLowerCase() !== `${card.title || ''}: ${cleanBackNorm}.`.trim().toLowerCase();
            const unwrappedClozeCtx = card.cloze_sentence
              ? unwrapAllClozeText(card.cloze_sentence).trim()
              : '';
            const showClozeCtxAsGrounding =
              !hasDistinctExp &&
              Boolean(unwrappedClozeCtx) &&
              unwrappedClozeCtx.toLowerCase() !== cleanBackNorm &&
              unwrappedClozeCtx.length > cleanBackNorm.length + 12;

            return jsx`<div className="rounded-2xl bg-white/90 border border-black/10 p-4 text-xs sm:text-sm space-y-2.5 text-slate-800">
              <div className="space-y-1">
                <div className="font-extrabold uppercase text-[11px] opacity-75">
                  Resposta e Resolução Completa:
                </div>
                <div className="font-semibold text-slate-900 leading-relaxed">
                  <${RichMathText} text=${card.back} />
                </div>
              </div>
              ${
                hasDistinctExp &&
                jsx`<div className="pt-2 border-t border-slate-200 space-y-1">
                  <div className="font-extrabold uppercase text-[10px] text-slate-500">
                    Embasamento / Por que funciona:
                  </div>
                  <div className="text-slate-700 leading-relaxed">
                    <${RichMathText} text=${rawExp} />
                  </div>
                </div>`
              }
              ${
                showClozeCtxAsGrounding &&
                jsx`<div className="pt-2 border-t border-slate-200 space-y-1">
                  <div className="font-extrabold uppercase text-[10px] text-slate-500">
                    Frase completa contextualizada:
                  </div>
                  <div className="text-slate-700 leading-relaxed">
                    <${RichMathText} text=${unwrappedClozeCtx} />
                  </div>
                </div>`
              }
              ${
                card.mnemonic &&
                jsx`<div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-bold text-amber-900">
                  <span className="uppercase text-[10px] tracking-wide opacity-80 block">
                    Resumo / Atalho de Memória:
                  </span>
                  <${RichMathText} text=${card.mnemonic} />
                </div>`
              }
            </div>`;
          })()
        }
        ${
          feedback.isPairsBonus &&
          Array.isArray(currentStep?.pairs) &&
          currentStep.pairs.length > 0 &&
          jsx`<div className="rounded-2xl bg-white/90 border border-black/10 p-4 text-xs sm:text-sm space-y-2.5 text-slate-800">
            <div className="font-extrabold uppercase text-[11px] opacity-75">
              Embasamento Completo dos Pares Conectados:
            </div>
            <div className="space-y-2">
              ${currentStep.pairs.map(
                (p) => jsx`<div key=${p.cardId} className="pt-1.5 border-t border-slate-200 space-y-0.5">
                  <div className="font-bold text-slate-900">
                    <${RichMathText} text=${p.left} />
                  </div>
                  <div className="font-semibold text-emerald-800 leading-relaxed">
                    <${RichMathText} text=${p.back || p.right} />
                  </div>
                  ${
                    p.explanation &&
                    jsx`<div className="text-slate-600 leading-relaxed">
                      <${RichMathText} text=${p.explanation} />
                    </div>`
                  }
                </div>`,
              )}
            </div>
          </div>`
        }
          ${
            feedback.understandingDiag &&
            jsx`<p
  className="text-[11px] font-semibold opacity-75">
  ${''}
  ${feedback.understandingDiag}
</p>`
          }
          ${
            !feedback.correct &&
            card &&
            ((feedback.updatedCard?.lapses || card.lapses || 0) >= 3 ||
              (errorCountsRef.current[card.id] || 0) >= 3) &&
            jsx`<div className="rounded-xl bg-white/90 border border-rose-200 p-3 space-y-2 text-slate-800">
              <div className="text-xs font-bold text-rose-800">
                Este cartão já acumulou 3 ou mais erros. Cartões menores ou com dica são bem mais fáceis de fixar:
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick=${handleQuickSplitHardCard}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                  <${GitBranch} className="w-3.5 h-3.5" />
                  Dividir em 2 cartões menores
                </button>
                <button
                  type="button"
                  onClick=${() => {
                    setQuickHintDraft(card.hint || card.mnemonic || '');
                    setQuickHintOpen((v) => !v);
                  }}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                  <${Lightbulb} className="w-3.5 h-3.5 text-amber-500" />
                  Adicionar dica rápida
                </button>
              </div>
              ${
                quickHintOpen &&
                jsx`<form onSubmit=${handleSaveQuickMnemonic} className="flex gap-2 pt-1">
                  <input
                    type="text"
                    value=${quickHintDraft}
                    onChange=${(e) => setQuickHintDraft(e.target.value)}
                    placeholder="Ex.: Lembre da palavra-chave..."
                    className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs bg-white" />
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer">
                    <${Check} className="w-3.5 h-3.5" />
                    Salvar
                  </button>
                </form>`
              }
              ${
                hardActionNotice &&
                jsx`<div className="text-xs font-bold text-emerald-700">${hardActionNotice}</div>`
              }
            </div>`
          }
      </div>
    </div>
    <div
      className="flex flex-col sm:items-end gap-2 shrink-0">
      <button
        type="button"
        onClick=${advanceNext}
        className=${`px-7 py-3.5 rounded-2xl font-extrabold text-sm sm:text-base cursor-pointer ${feedback.correct ? 'btn-duo-green' : 'bg-rose-600 hover:bg-rose-700 text-white border-b-4 border-rose-800'}`}>
        Continuar (Espaço) →
      </button>
      <div
        className="flex flex-wrap items-center gap-3">
        ${
          !feedback.correct &&
          !feedback.isPairsBonus &&
          (currentStep?.stepType === 'typing' || currentStep?.stepType === 'cloze') &&
          jsx`<button
type="button"
onClick=${handleAcceptTypedAsCorrect}
title="Sua resposta estava correta com outras palavras ou notação equivalente? Clique para validar como acerto"
className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/90 border border-emerald-300 text-emerald-800 text-[11px] font-bold cursor-pointer">
<${Check} className="w-3 h-3" />
Considerar correta
</button>`
        }
        ${
          !feedback.isPairsBonus &&
          jsx`<button
type="button"
onClick=${handleRedoCurrentStep}
title="Desfazer avaliação e responder este card novamente (Tecla R)"
className="inline-flex items-center gap-1 text-[11px] font-bold opacity-80 hover:opacity-100 cursor-pointer">
<${RotateCcw}
  className="w-3 h-3" />
Refazer resposta [R]
</button>`
        }
        ${
          !feedback.isPairsBonus &&
          card?.intervalPreview &&
          jsx`<button
type="button"
onClick=${() => setShowManualIntervals((s) => !s)}
className="inline-flex items-center gap-1 text-[11px] font-semibold opacity-75 hover:opacity-100 cursor-pointer">
<${SlidersHorizontal}
  className="w-3 h-3" />
Ajustar intervalo
</button>`
        }
      </div>
    </div>
  </div>
  ${
    showManualIntervals &&
    card?.intervalPreview &&
    jsx`<div
className="pt-2 border-t border-black/10 flex flex-wrap items-center gap-2 text-xs">
<span
  className="font-bold mr-1">
  Escolher intervalo:
</span>
${[
  {
    r: 1,
    label: 'Rever logo',
    ivl: card.intervalPreview[1],
  },
  {
    r: 2,
    label: 'Difícil',
    ivl: card.intervalPreview[2],
  },
  {
    r: 3,
    label: 'Bom',
    ivl: card.intervalPreview[3],
  },
  {
    r: 4,
    label: 'Fácil',
    ivl: card.intervalPreview[4],
  },
].map(
  (btn) => jsx`<button
key=${btn.r}
type="button"
onClick=${() => handleManualIntervalOverride(btn.r)}
className="px-3 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-800 font-bold hover:bg-slate-100 cursor-pointer">
${btn.label}
${' ('}
${btn.ivl}
)
</button>`,
)}
</div>`
  }
</div>
</footer>`
}
${
  editingCard &&
  jsx`<${CardEditorModal}
card=${editingCard}
decks=${decks}
onClose=${() => setEditingCard(null)}
onSaved=${(updatedCard) => {
  handleInlineCardSaved(updatedCard);
  setEditingCard(null);
}} />`
}
${
  showShortcutsHelp &&
  jsx`<${ModalPortal} onClose=${() => setShowShortcutsHelp(false)}>
<div className="ag-modal-dialog max-w-lg p-6 space-y-4 overflow-y-auto animate-pop">
  <div className="flex items-center justify-between">
    <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
      <${Keyboard} className="w-5 h-5 text-indigo-600" />
      Atalhos de Teclado (Padrão Anki + Farolingo)
    </h3>
    <button
      type="button"
      onClick=${() => setShowShortcutsHelp(false)}
      className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer">
      <${X} className="w-5 h-5" />
    </button>
  </div>
  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-700">
    ${[
      ['Espaço / Enter', 'Virar cartão ou avançar'],
      ['1 · 2 · 3 · 4', 'Errei / Difícil / Bom / Fácil'],
      ['Ctrl+Z ou Z', 'Desfazer última resposta'],
      ['E', 'Editar cartão na hora'],
      ['- ou =', 'Ocultar até amanhã (Bury)'],
      ['@', 'Pausar cartão (Suspend)'],
      ['Ctrl+1 .. Ctrl+6', 'Bandeiras coloridas Anki'],
      ['Ctrl+0', 'Remover bandeira'],
      ['R', 'Ouvir áudio / refazer'],
      ['S / H', 'Abrir rascunho / pedir dica'],
    ].map(
      ([k, desc]) => jsx`<div
        key=${k}
        className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 flex items-center justify-between gap-2">
        <kbd className="px-2 py-0.5 rounded bg-white border border-slate-300 font-bold text-slate-800 shrink-0">${k}</kbd>
        <span className="font-medium text-slate-600">${desc}</span>
      </div>`,
    )}
  </div>
</div>
</${ModalPortal}>`
}
${
  zoomedImageUrl &&
  jsx`<${ModalPortal} onClose=${() => setZoomedImageUrl('')}>
<div
  onClick=${() => setZoomedImageUrl('')}
  className="relative max-w-4xl max-h-[90vh] flex flex-col items-center gap-3 cursor-zoom-out">
  <img
    src=${zoomedImageUrl}
    alt="Imagem ampliada"
    className="max-w-full max-h-[82vh] rounded-2xl object-contain bg-white p-2 shadow-2xl" />
  <span
    className="text-xs font-bold text-white/90 bg-white/15 px-4 py-1.5 rounded-full">
    Toque em qualquer lugar ou pressione Esc para fechar
  </span>
</div>
</${ModalPortal}>`
}
</div>`;
}

registerOnAG({ GuidedSessionPlayer });
export { GuidedSessionPlayer };
