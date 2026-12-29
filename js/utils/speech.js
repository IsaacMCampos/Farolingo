/**
 * ============================================================================
 * FAROLINGO — Áudio Inteligente por Idioma e Gravação de Pronúncia
 * Arquivo: js/utils/speech.js
 * ============================================================================
 *
 * Funcionalidades:
 *   1) Detecta automaticamente o idioma provável do texto (Português, Inglês,
 *      Espanhol, Francês, Alemão, Italiano, Japonês ou Chinês) para escolher a
 *      voz correta na frente e no verso do cartão.
 *   2) Permite gravar a própria voz no microfone para ouvir e comparar a
 *      pronúncia ao estudar idiomas.
 */

import { registerOnAG } from '../env.js';
import { stripLatexToPlainMath } from '../core/math-text.js';

const SCRIPT_DETECTORS = [
  { lang: 'ja-JP', regex: /[\u3040-\u30ff\u31f0-\u31ff]/ },
  { lang: 'zh-CN', regex: /[\u4e00-\u9fff]/ },
];

const LANG_SCORERS = [
  {
    lang: 'es-ES',
    chars: /[¿¡ñ]/gi,
    words: new Set(['el', 'la', 'los', 'las', 'pero', 'después', 'dónde', 'donde', 'qué', 'cómo', 'están', 'tiene', 'libros', 'clase']),
  },
  {
    lang: 'pt-BR',
    chars: /[ãõç]/gi,
    words: new Set(['não', 'você', 'são', 'está', 'também', 'então', 'através', 'função', 'coração', 'qual', 'quais', 'isso', 'para', 'esqueça']),
  },
  {
    lang: 'fr-FR',
    chars: /[œæ]/gi,
    words: new Set(['le', 'les', 'des', 'une', 'dans', 'avec', 'pour', 'est', 'sont', 'pas', 'plus', 'être', 'très', 'même']),
  },
  {
    lang: 'de-DE',
    chars: /[ßäöü]/gi,
    words: new Set(['der', 'die', 'das', 'und', 'nicht', 'ein', 'eine', 'ist', 'sind', 'mit', 'auf', 'für', 'aber', 'oder']),
  },
  {
    lang: 'it-IT',
    chars: null,
    words: new Set(['il', 'gli', 'della', 'delle', 'nella', 'sono', 'questo', 'questa', 'anche', 'perché', 'più', 'così', 'essere']),
  },
  {
    lang: 'en-US',
    chars: null,
    words: new Set(['the', 'and', 'what', 'which', 'where', 'when', 'with', 'from', 'that', 'this', 'have', 'has', 'are', 'was', 'were', 'would', 'should', 'between', 'through', 'meaning']),
  },
];

/**
 * Detecta automaticamente o código BCP-47 mais adequado para pronunciar `text`.
 */
export function detectTextLanguage(text = '', fallback = 'pt-BR') {
  const clean = stripLatexToPlainMath(String(text || ''))
    .replace(/<[^>]+>/g, ' ')
    .trim();
  if (!clean) return fallback;

  for (const item of SCRIPT_DETECTORS) {
    if (item.regex.test(clean)) return item.lang;
  }

  const tokens = clean.toLowerCase().match(/\p{L}+/gu) || [];
  let bestLang = fallback;
  let bestScore = 0;

  for (const scorer of LANG_SCORERS) {
    let score = 0;
    if (scorer.chars) {
      const charMatches = clean.match(scorer.chars);
      if (charMatches) score += charMatches.length * 3;
    }
    for (const tok of tokens) {
      if (scorer.words.has(tok)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLang = scorer.lang;
    }
  }

  return bestLang;
}

export function getShortLangBadge(langCode = 'pt-BR') {
  const prefix = String(langCode || 'pt-BR').slice(0, 2).toUpperCase();
  const labels = {
    PT: 'PT',
    EN: 'EN',
    ES: 'ES',
    FR: 'FR',
    DE: 'DE',
    IT: 'IT',
    JA: 'JA',
    ZH: 'ZH',
  };
  return labels[prefix] || prefix;
}

function pickBestVoice(langCode) {
  if (typeof window === 'undefined' || !window.speechSynthesis?.getVoices) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  if (voices.length === 0) return null;
  const exact = voices.find((v) => v.lang?.toLowerCase() === langCode.toLowerCase());
  if (exact) return exact;
  const base = langCode.split('-')[0].toLowerCase();
  return voices.find((v) => v.lang?.toLowerCase().startsWith(base)) || null;
}

/**
 * Lê o texto em voz alta escolhendo automaticamente o idioma caso `lang` seja `'auto'`.
 */
export function speakText(text, lang = 'auto') {
  if (typeof window === 'undefined' || !text) return null;
  const spoken = stripLatexToPlainMath(String(text))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spoken) return null;
  const resolvedLang = !lang || lang === 'auto' ? detectTextLanguage(spoken) : lang;

  // No aplicativo Android (.apk), usa o sintetizador nativo do Android quando disponível
  if (window.FarolingoAndroidBridge?.speak) {
    try {
      window.FarolingoAndroidBridge.speak(spoken, resolvedLang);
      return resolvedLang;
    } catch {}
  }

  const isLocalNativePort =
    typeof location !== 'undefined' &&
    (location.hostname === 'localhost' || location.hostname === '127.0.0.1') &&
    Number(location.port) >= 45731 &&
    Number(location.port) <= 45799;

  if (!('speechSynthesis' in window) || !window.speechSynthesis) {
    if (isLocalNativePort) {
      fetch('/__farolingo_tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: spoken, lang: resolvedLang }),
      }).catch(() => {});
      return resolvedLang;
    }
    return null;
  }
  try {
    const voice = pickBestVoice(resolvedLang);
    const voicesCount = window.speechSynthesis.getVoices?.()?.length || 0;
    if (voicesCount === 0 && isLocalNativePort) {
      fetch('/__farolingo_tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: spoken, lang: resolvedLang }),
      }).catch(() => {});
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(spoken);
    utter.lang = resolvedLang;
    if (voice) utter.voice = voice;
    utter.rate = resolvedLang.startsWith('pt') ? 0.98 : 0.93;
    window.speechSynthesis.speak(utter);
    return resolvedLang;
  } catch {
    return null;
  }
}

/**
 * Verifica se o navegador suporta gravação local de voz (`MediaRecorder`).
 */
export function canRecordPronunciation() {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    Boolean(navigator?.mediaDevices?.getUserMedia)
  );
}

/**
 * Cria um gravador leve em memória para o usuário comparar sua própria pronúncia.
 */
export async function startPronunciationRecording() {
  if (!canRecordPronunciation()) {
    throw new Error('Seu navegador não permite gravação de microfone nesta página.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const chunks = [];
  const recorder = new MediaRecorder(stream);

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopPromise = new Promise((resolve) => {
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      const audioUrl = URL.createObjectURL(blob);
      resolve(audioUrl);
    };
  });

  recorder.start();

  return {
    stop: () => {
      if (recorder.state !== 'inactive') recorder.stop();
      return stopPromise;
    },
  };
}

/**
 * Interrompe imediatamente qualquer leitura TTS ou elemento `<audio>` em reprodução (E6).
 */
export function stopSpeaking() {
  if (typeof window === 'undefined') return;
  try {
    window.FarolingoAndroidBridge?.stopSpeaking?.();
  } catch {}
  try {
    if ('speechSynthesis' in window && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  } catch {}
  try {
    if (typeof document !== 'undefined') {
      document.querySelectorAll('audio').forEach((el) => {
        if (!el.paused) {
          el.pause();
          el.currentTime = 0;
        }
      });
    }
  } catch {}
}

registerOnAG({
  canRecordPronunciation,
  detectTextLanguage,
  getShortLangBadge,
  speakText,
  startPronunciationRecording,
  stopSpeaking,
});
