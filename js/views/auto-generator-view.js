import { Icons, React, jsx, registerOnAG } from '../env.js';
import { HtmlSandboxRunner } from '../components/html-sandbox-runner.js';
import { RichMathText } from '../components/rich-math-text.js';
import { buildNeuroscienceMasterPrompt } from '../core/master-prompt.js';
import { extractSectionsFromFile } from '../core/document-extractor.js';
import { cleanNotionMarkdown } from '../core/math-text.js';
import { PRESET_LOCAL_EXAMPLES, SAMPLE_AI_JSON_RESPONSE, SAMPLE_MULTIDISCIPLINARY_PACK } from '../data/import-examples.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { extractAllFolderPaths, formatFolderBreadcrumb, normalizeFolderPath } from '../utils/deck-tree.js';
import { copyTextCrossPlatform } from '../utils/download.js';
import { fileToCompactImageDataUri } from '../utils/image.js';
import { hasInteractiveHtmlControls } from '../utils/latex-render.js';

/**
 * ============================================================================
 * FAROLINGO — Tela "Criar Cartões" (Com IA ou Lista Simples)
 * Arquivo: js/views/auto-generator-view.js
 * ============================================================================
 *
 * Oferece dois caminhos claros para criar cartões rapidamente:
 *   1) Criar com IA: monta as instruções ideais para colar em qualquer IA
 *      junto das anotações do aluno e importa a resposta gerada.
 *   2) Lista simples: transforma pares "Pergunta: Resposta" em cartões sem IA.
 */
const { useMemo, useState } = React;
const {
  Brain,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  FileCode2,
  FileText,
  ImagePlus,
  ListChecks,
  Network,
  Play,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} = Icons;
function AutoGeneratorView({ decks, onCreatedAndStart, onRefresh }) {
  const [workflowTab, setWorkflowTab] = useState('ai_bridge'); // 'ai_bridge' | 'file_import' | 'local_fast'

  // Estado de extração direta de PDF / Word (.docx) / Slides (.pptx)
  const [docInfo, setDocInfo] = useState(null); // { baseTitle, fileType, sections }
  const [docFolderPrefix, setDocFolderPrefix] = useState('');
  const [selectedSectionIds, setSelectedSectionIds] = useState([]);
  const [extractingDoc, setExtractingDoc] = useState(false);
  const [docNotice, setDocNotice] = useState('');

  // Opções do gerador de instruções para IA
  const [promptMode, setPromptMode] = useState('create'); // 'create' | 'revise'
  const [reviseSourcePrefix, setReviseSourcePrefix] = useState('');
  const [loadingExistingJson, setLoadingExistingJson] = useState(false);
  const [subjectName, setSubjectName] = useState('');
  const [subjectArea, setSubjectArea] = useState('auto');
  const [exhaustiveness, setExhaustiveness] = useState('total');
  const [includeMindMaps, setIncludeMindMaps] = useState(true);
  const [includeHtmlLabs, setIncludeHtmlLabs] = useState(false);
  const [includeCodeAndFormulas, setIncludeCodeAndFormulas] = useState(true);
  const [includeImagesAndDiagrams, setIncludeImagesAndDiagrams] = useState(true);
  const [userMaterialForPrompt, setUserMaterialForPrompt] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // Estado de importação e pré-visualização
  const [title, setTitle] = useState('');
  const [parentFolder, setParentFolder] = useState('');
  const [targetDeckId, setTargetDeckId] = useState('');
  const existingFolders = useMemo(() => extractAllFolderPaths(decks || []), [decks]);

  function resolveEffectiveTitle(rawTitle = title) {
    const cleanT = normalizeFolderPath(rawTitle);
    const cleanP = normalizeFolderPath(parentFolder);
    if (!cleanP) return cleanT;
    if (!cleanT) return cleanP;
    if (cleanT === cleanP || cleanT.startsWith(`${cleanP}::`)) return cleanT;
    return `${cleanP}::${cleanT}`;
  }
  const [rawText, setRawText] = useState('');
  const [previewData, setPreviewData] = useState(null);
  const [includeReverse, setIncludeReverse] = useState(false);
  const [customImagesModified, setCustomImagesModified] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const masterPrompt = useMemo(
    () =>
      buildNeuroscienceMasterPrompt({
        subjectName,
        subjectArea,
        promptMode,
        includeHtmlLabs,
        includeMindMaps,
        includeCodeAndFormulas,
        includeImagesAndDiagrams,
        exhaustiveness,
        extraMaterial: userMaterialForPrompt,
      }),
    [
      subjectName,
      subjectArea,
      promptMode,
      includeHtmlLabs,
      includeMindMaps,
      includeCodeAndFormulas,
      includeImagesAndDiagrams,
      exhaustiveness,
      userMaterialForPrompt,
    ],
  );

  const reviseSourceOptions = useMemo(() => {
    const folderPaths = extractAllFolderPaths(decks || []);
    const deckPaths = (decks || [])
      .map((d) => normalizeFolderPath(d.title || ''))
      .filter(Boolean);
    const allUnique = Array.from(new Set([...folderPaths, ...deckPaths])).sort((a, b) =>
      a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' }),
    );
    return allUnique;
  }, [decks]);

  async function handleLoadExistingDeckForRevision(prefixValue) {
    setReviseSourcePrefix(prefixValue);
    if (!prefixValue) return;
    setLoadingExistingJson(true);
    setError('');
    try {
      const res = await fetch(`/api/export/json-decks?prefix=${encodeURIComponent(prefixValue)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha ao carregar baralho.');
      setUserMaterialForPrompt(JSON.stringify(data, null, 2));
      setSubjectName(prefixValue.replace(/::/g, ' › '));
      const lower = prefixValue.toLowerCase();
      if (/(hist[oó]ria|geografia|filosofia|sociologia|humanas|atualidades)/i.test(lower)) {
        setSubjectArea('humanas');
        setIncludeImagesAndDiagrams(true);
        setIncludeMindMaps(true);
      } else if (/(biologia|citologia|anatomia|fisiologia|ecologia|gen[eé]tica|sa[uú]de)/i.test(lower)) {
        setSubjectArea('biologia');
        setIncludeImagesAndDiagrams(true);
        setIncludeMindMaps(true);
      } else if (/(qu[ií]mica|org[aâ]nica|estequiometria)/i.test(lower)) {
        setSubjectArea('quimica');
      } else if (/(matem[aá]tica|f[ií]sica|c[aá]lculo|cinem[aá]tica|geometria|[aá]lgebra)/i.test(lower)) {
        setSubjectArea('exatas');
      }
    } catch (err) {
      setError(err.message || 'Erro ao carregar cartões existentes.');
    } finally {
      setLoadingExistingJson(false);
    }
  }

  async function handleCopyMasterPrompt() {
    const ok = await copyTextCrossPlatform(masterPrompt);
    if (ok) {
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 3200);
    }
  }

  async function handleAttachMaterialFiles(e) {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    const chunks = [];
    for (const f of files) {
      const lower = f.name.toLowerCase();
      if (f.type.startsWith('image/')) {
        chunks.push(
          `[IMAGEM DISPONÍVEL NAS ANOTAÇÕES: "${f.name}" — crie um cartão cobrindo este esquema visual e sinalize no image_caption para anexarmos "${f.name}"]`,
        );
      } else if (lower.endsWith('.pdf') || lower.endsWith('.docx') || lower.endsWith('.pptx')) {
        try {
          const extracted = await extractSectionsFromFile(f);
          const merged = extracted.sections.map((s) => `## ${s.title}\n${s.text}`).join('\n\n');
          chunks.push(`=== DOCUMENTO: ${f.name} ===\n${merged}`);
        } catch (err) {
          setError(err.message || 'Erro ao ler documento.');
        }
      } else {
        const content = await f.text();
        chunks.push(`=== ARQUIVO: ${f.name} ===\n${content}`);
      }
    }
    setUserMaterialForPrompt((prev) => [prev.trim(), ...chunks].filter(Boolean).join('\n\n'));
    e.target.value = '';
  }

  async function handleDirectDocumentPick(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setExtractingDoc(true);
    setError('');
    setDocNotice('');
    try {
      const extracted = await extractSectionsFromFile(file);
      setDocInfo(extracted);
      setDocFolderPrefix(extracted.baseTitle);
      setSelectedSectionIds(extracted.sections.map((s) => s.id));
    } catch (err) {
      setError(err.message || 'Não foi possível extrair texto deste arquivo.');
    } finally {
      setExtractingDoc(false);
      e.target.value = '';
    }
  }

  async function handleGenerateDecksFromDocument() {
    if (!docInfo?.sections?.length || selectedSectionIds.length === 0) return;
    setLoading(true);
    setError('');
    try {
      const chosen = docInfo.sections.filter((s) => selectedSectionIds.includes(s.id));
      let firstDeckId = null;
      let totalCreated = 0;
      const cleanRoot = (docFolderPrefix || docInfo.baseTitle || 'Apostila').trim();

      for (const sec of chosen) {
        if (!sec.suggestedPairsText.trim()) continue;
        const deckTitle = chosen.length === 1 ? cleanRoot : `${cleanRoot}::${sec.title}`;
        const res = await fetch('/api/autogenerate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: deckTitle,
            rawText: sec.suggestedPairsText,
            previewOnly: false,
          }),
        });
        const data = await res.json();
        if (res.ok && data.deckId) {
          if (!firstDeckId) firstDeckId = data.deckId;
          totalCreated += Number(data.createdCount ?? data.cardsCreated ?? sec.suggestedPairsCount ?? 0);
        }
      }

      scheduleBackgroundCloudPush();
      await onRefresh?.();
      setDocNotice(`${chosen.length} baralho(s) criados com ${totalCreated} cartões organizados!`);
      if (firstDeckId) {
        onCreatedAndStart?.(firstDeckId);
      }
    } catch (err) {
      setError(err.message || 'Erro ao gerar cartões do arquivo.');
    } finally {
      setLoading(false);
    }
  }

  async function handleUploadAiJsonFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const content = await file.text();
    setRawText(content);
    setPreviewData(null);
    setCustomImagesModified(false);
    e.target.value = '';
  }

  async function handleAttachImageToPreviewCard(cardIdx, file) {
    if (!file || !previewData?.cards) return;
    const dataUri = await fileToCompactImageDataUri(file);
    setPreviewData((prev) => ({
      ...prev,
      cards: prev.cards.map((c, i) =>
        i === cardIdx
          ? {
              ...c,
              image_url: dataUri,
              image_caption: c.image_caption || file.name.replace(/\.[^.]+$/, ''),
            }
          : c,
      ),
    }));
    setCustomImagesModified(true);
  }

  function handleRemoveImageFromPreviewCard(cardIdx) {
    setPreviewData((prev) => {
      if (!prev?.cards) return prev;
      return {
        ...prev,
        cards: prev.cards.map((c, i) =>
          i === cardIdx ? { ...c, image_url: '', image_caption: '' } : c,
        ),
      };
    });
    setCustomImagesModified(true);
  }

  async function handlePreview() {
    if (!rawText.trim()) return;
    setLoading(true);
    setError('');
    setCustomImagesModified(false);
    try {
      const effectiveTitle = resolveEffectiveTitle(title);
      const res = await fetch('/api/autogenerate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: effectiveTitle, rawText, previewOnly: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Não foi possível ler o texto informado.');
      setPreviewData(data);
      if (!data.isHierarchyPack && !title && data.deckMeta?.title) {
        setTitle(data.deckMeta.title);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateAndStudy() {
    if (!rawText.trim() && !previewData?.cards?.length) return;
    setLoading(true);
    setError('');
    try {
      const effectiveTitle = resolveEffectiveTitle(title);
      const payloadRawText =
        customImagesModified && previewData?.cards?.length
          ? previewData.isHierarchyPack
            ? JSON.stringify(
                Object.entries(
                  previewData.cards.reduce((acc, c) => {
                    const p = c._targetDeckPath || effectiveTitle || 'Novo Baralho';
                    if (!acc[p]) acc[p] = [];
                    const copy = { ...c };
                    delete copy._targetDeckPath;
                    acc[p].push(copy);
                    return acc;
                  }, {}),
                ).map(([deckPath, cards]) => ({
                  format: 'farolingo-pack-v1',
                  deck: { title: deckPath },
                  cards,
                })),
              )
            : JSON.stringify({
                format: 'farolingo-pack-v1',
                deck: previewData.deckMeta || { title: effectiveTitle || 'Novo Baralho' },
                coverage_summary: previewData.coverageSummary || [],
                cards: previewData.cards,
              })
          : rawText;

      const res = await fetch('/api/autogenerate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: effectiveTitle,
          rawText: payloadRawText,
          deckId: targetDeckId || null,
          includeReverse,
          previewOnly: false,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao salvar os cartões.');
      scheduleBackgroundCloudPush();
      await onRefresh?.();
      onCreatedAndStart?.(data.deckId);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return jsx`<div className="space-y-6 animate-pop">
    <header className="rounded-2xl bg-white border border-slate-200 p-6 space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold text-slate-900">Criar Cartões</h1>
        <p className="text-sm text-slate-600 max-w-3xl">
          Transforme seus resumos e anotações em cartões prontos usando qualquer inteligência artificial ou digitando uma lista simples.
        </p>
      </div>

      <div className="inline-flex flex-wrap gap-2 bg-slate-100 p-1 rounded-xl">
        <button
          type="button"
          onClick=${() => setWorkflowTab('ai_bridge')}
          className=${`px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-2 cursor-pointer transition ${
            workflowTab === 'ai_bridge'
              ? 'bg-white text-indigo-700 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}>
          <${Brain} className="w-4 h-4" />
          Criar com ajuda de IA
        </button>
        <button
          type="button"
          onClick=${() => setWorkflowTab('file_import')}
          className=${`px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-2 cursor-pointer transition ${
            workflowTab === 'file_import'
              ? 'bg-white text-indigo-700 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}>
          <${FileText} className="w-4 h-4" />
          De arquivo (PDF, Word, Slides)
        </button>
        <button
          type="button"
          onClick=${() => setWorkflowTab('local_fast')}
          className=${`px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-2 cursor-pointer transition ${
            workflowTab === 'local_fast'
              ? 'bg-white text-indigo-700 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}>
          <${Wand2} className="w-4 h-4" />
          Digitar lista simples
        </button>
      </div>
    </header>

    ${
      workflowTab === 'file_import' &&
      jsx`<section className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-slate-900">
              Extrair baralhos de apostila, resumo ou slides
            </h2>
            <p className="text-xs text-slate-600">
              Funciona 100% no seu navegador com arquivos <strong>.pdf</strong>, <strong>.docx</strong>, <strong>.pptx</strong>, <strong>.txt</strong> ou <strong>.md</strong>, separando automaticamente por capítulos ou slides.
            </p>
          </div>
          <label className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 cursor-pointer shrink-0">
            <${Upload} className="w-4 h-4" />
            ${extractingDoc ? 'Lendo arquivo...' : 'Escolher arquivo'}
            <input
              type="file"
              accept=".pdf,.docx,.pptx,.txt,.md,.csv"
              onChange=${handleDirectDocumentPick}
              className="hidden" />
          </label>
        </div>

        ${
          error &&
          jsx`<div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 text-xs font-semibold text-rose-800">
            ${error}
          </div>`
        }

        ${
          docNotice &&
          jsx`<div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5 text-xs font-semibold text-emerald-800">
            ${docNotice}
          </div>`
        }

        ${
          docInfo &&
          jsx`<div className="space-y-4 pt-2 border-t border-slate-100">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Pasta principal dos baralhos</label>
                <input
                  type="text"
                  value=${docFolderPrefix}
                  onChange=${(e) => setDocFolderPrefix(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm font-semibold" />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled=${loading || selectedSectionIds.length === 0}
                  onClick=${handleGenerateDecksFromDocument}
                  className="px-5 py-2.5 rounded-xl btn-duo-green text-xs sm:text-sm font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50">
                  <${Play} className="w-4 h-4 fill-current" />
                  ${loading ? 'Criando...' : `Criar baralhos (${selectedSectionIds.length} seções)`}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              ${docInfo.sections.map((sec) => {
                const isSelected = selectedSectionIds.includes(sec.id);
                return jsx`<div
                  key=${sec.id}
                  className=${`rounded-xl border p-4 space-y-2 transition ${
                    isSelected ? 'border-indigo-300 bg-indigo-50/40' : 'border-slate-200 bg-slate-50/50'
                  }`}>
                  <div className="flex items-start justify-between gap-2">
                    <label className="flex items-center gap-2 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked=${isSelected}
                        onChange=${() =>
                          setSelectedSectionIds((prev) =>
                            prev.includes(sec.id) ? prev.filter((x) => x !== sec.id) : [...prev, sec.id],
                          )
                        }
                        className="w-4 h-4 accent-indigo-600 shrink-0" />
                      <span className="font-bold text-sm text-slate-900 truncate">${sec.title}</span>
                    </label>
                    <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-[11px] font-semibold text-slate-600 shrink-0">
                      ~${sec.suggestedPairsCount} cartões
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 line-clamp-2">${sec.text}</p>
                  <button
                    type="button"
                    onClick=${() => {
                      setSubjectName(`${docFolderPrefix}::${sec.title}`);
                      setUserMaterialForPrompt(sec.text);
                      setWorkflowTab('ai_bridge');
                    }}
                    className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer">
                    Usar este capítulo no gerador com IA →
                  </button>
                </div>`;
              })}
            </div>
          </div>`
        }
      </section>`
    }

    ${
      workflowTab === 'ai_bridge' &&
      jsx`<div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        <section className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="px-2.5 py-1 rounded-full bg-indigo-100 text-indigo-800 text-xs font-semibold">
              1 · Preparar instruções
            </span>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer">
              <${Upload} className="w-3.5 h-3.5" />
              Anexar arquivo, JSON ou imagem
              <input
                type="file"
                multiple
                accept=".json,.pdf,.docx,.pptx,.html,.htm,.txt,.md,.csv,.py,.js,.sql,image/*"
                onChange=${handleAttachMaterialFiles}
                className="hidden" />
            </label>
          </div>

          <div>
            <h2 className="text-lg font-bold text-slate-900">
              Copiar instruções para a IA
            </h2>
            <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
              Adicione seu conteúdo, copie as instruções e cole na IA de sua preferência.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick=${() => setPromptMode('create')}
              className=${`px-3 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                promptMode === 'create'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}>
              <${Sparkles} className="w-3.5 h-3.5" />
              Criar cartões do zero
            </button>
            <button
              type="button"
              onClick=${() => {
                setPromptMode('revise');
                setIncludeImagesAndDiagrams(true);
                setIncludeMindMaps(true);
              }}
              className=${`px-3 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                promptMode === 'revise'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}>
              <${Wand2} className="w-3.5 h-3.5" />
              Aprofundar baralho existente
            </button>
          </div>

          ${
            promptMode === 'revise' &&
            jsx`<div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 space-y-2">
              <div className="text-xs font-bold text-amber-900">
                Escolha uma pasta ou baralho salvo para aprofundar respostas, igualar alternativas e criar esquemas visuais:
              </div>
              <select
                value=${reviseSourcePrefix}
                disabled=${loadingExistingJson}
                onChange=${(e) => handleLoadExistingDeckForRevision(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-amber-300 text-xs sm:text-sm bg-white text-slate-800">
                <option value="">
                  ${loadingExistingJson ? 'Carregando cartões...' : 'Selecionar pasta ou baralho do Farolingo...'}
                </option>
                ${reviseSourceOptions.map(
                  (optPath) => jsx`<option key=${optPath} value=${optPath}>
                    ${formatFolderBreadcrumb(optPath)}
                  </option>`,
                )}
              </select>
              <p className="text-[11px] text-amber-800 leading-relaxed">
                Ao reimportar o JSON revisado no Passo 2, o Farolingo atualiza cada cartão existente no lugar preservando todo o histórico FSRS!
              </p>
            </div>`
          }

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Assunto (opcional)
            </label>
            <input
              type="text"
              value=${subjectName}
              onChange=${(e) => setSubjectName(e.target.value)}
              placeholder="Ex.: Cinemática, Citologia..."
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm" />
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label className="block text-xs font-semibold text-slate-700">
                Suas anotações (opcional — já vão juntas ao copiar)
              </label>
              ${
                userMaterialForPrompt.trim().length > 0 &&
                jsx`<button
                  type="button"
                  onClick=${() => setUserMaterialForPrompt((prev) => cleanNotionMarkdown(prev))}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold cursor-pointer">
                  Limpar formatação do Notion
                </button>`
              }
            </div>
            <textarea
              rows=${4}
              value=${userMaterialForPrompt}
              onChange=${(e) => setUserMaterialForPrompt(e.target.value)}
              placeholder="Cole aqui o texto da sua aula, resumo ou apostila..."
              className="w-full p-3 rounded-xl border border-slate-300 text-xs font-mono" />
          </div>

          <details className="rounded-xl border border-slate-200 p-3 space-y-3">
            <summary className="text-xs font-semibold text-slate-700 cursor-pointer">Ajustar área, abrangência e recursos</summary>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Área</label>
                <select
                  value=${subjectArea}
                  onChange=${(e) => {
                    const val = e.target.value;
                    setSubjectArea(val);
                    if (val === 'humanas' || val === 'biologia') {
                      setIncludeMindMaps(true);
                      setIncludeImagesAndDiagrams(true);
                    } else if (val === 'quimica') {
                      setIncludeImagesAndDiagrams(true);
                      setIncludeCodeAndFormulas(true);
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white">
                  <option value="auto">Automática</option>
                  <option value="exatas">Exatas e cálculos</option>
                  <option value="humanas">Humanas e textos</option>
                  <option value="biologia">Biologia e saúde</option>
                  <option value="quimica">Química</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Abrangência
                </label>
                <select
                  value=${exhaustiveness}
                  onChange=${(e) => setExhaustiveness(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white">
                  <option value="total">100% — Abranger tudo</option>
                  <option value="essencial">Apenas o mais incidente</option>
                </select>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
              <div className="text-xs font-semibold text-slate-700">
                Recursos adicionais permitidos nos cartões:
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked=${includeMindMaps}
                    onChange=${(e) => setIncludeMindMaps(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600" />
                  <span>Esquemas e mapas de conceitos</span>
                </label>
                <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked=${includeCodeAndFormulas}
                    onChange=${(e) => setIncludeCodeAndFormulas(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600" />
                  <span>Fórmulas e trechos de código</span>
                </label>
                <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked=${includeImagesAndDiagrams}
                    onChange=${(e) => setIncludeImagesAndDiagrams(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600" />
                  <span>Diagramas e ilustrações</span>
                </label>
                <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked=${includeHtmlLabs}
                    onChange=${(e) => setIncludeHtmlLabs(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600" />
                  <span>Tabelas e telas interativas</span>
                </label>
              </div>
            </div>
          </details>

          <details className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs">
            <summary className="font-semibold text-slate-700 cursor-pointer">
              Ver texto completo que será copiado
            </summary>
            <pre className="mt-2 whitespace-pre-wrap text-[11px] text-slate-600 max-h-44 overflow-y-auto font-mono">
              ${masterPrompt}
            </pre>
          </details>

          <button
            type="button"
            onClick=${handleCopyMasterPrompt}
            className="w-full py-3.5 rounded-xl btn-duo-primary font-bold text-sm flex items-center justify-center gap-2 cursor-pointer">
            ${
              copiedPrompt
                ? jsx`<${React.Fragment}>
                    <${Check} className="w-4 h-4" />
                    Copiado! Agora cole na sua IA preferida
                  <//>`
                : jsx`<${React.Fragment}>
                    <${Copy} className="w-4 h-4" />
                    Copiar instruções para a IA
                  <//>`
            }
          </button>
        </section>

        <section className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-semibold">
                2 · Importar cartões
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick=${() => {
                    setRawText(SAMPLE_MULTIDISCIPLINARY_PACK);
                    setPreviewData(null);
                    setCustomImagesModified(false);
                    setError('');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer">
                  Exemplo completo
                </button>
                <button
                  type="button"
                  onClick=${() => {
                    setRawText(SAMPLE_AI_JSON_RESPONSE);
                    setPreviewData(null);
                    setCustomImagesModified(false);
                    setError('');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer">
                  Exemplo curto
                </button>
                <label className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer inline-flex items-center gap-1">
                  <${Upload} className="w-3.5 h-3.5" />
                  Arquivo .json
                  <input
                    type="file"
                    accept=".json,.txt"
                    onChange=${handleUploadAiJsonFile}
                    className="hidden" />
                </label>
              </div>
            </div>

            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Colar a resposta da IA
              </h2>
              <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                Cole a resposta da IA. Se quiser, confira os cartões antes de salvar.
              </p>
            </div>

            <textarea
              rows=${8}
              value=${rawText}
              onChange=${(e) => {
                setRawText(e.target.value);
                setCustomImagesModified(false);
              }}
              placeholder="Cole aqui a resposta em JSON…"
              aria-label="Resposta da IA em JSON"
              className="w-full p-3.5 rounded-xl border border-slate-300 focus:border-emerald-500 focus:outline-none text-xs font-mono leading-relaxed bg-slate-50" />

            <details className="rounded-xl border border-slate-200 p-3 space-y-3">
              <summary className="text-xs font-semibold text-slate-700 cursor-pointer">Destino dos cartões</summary>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Onde salvar?
                  </label>
                  <select
                    value=${targetDeckId}
                    onChange=${(e) => setTargetDeckId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white">
                    <option value="">Criar novo baralho</option>
                    ${decks.map(
                      (d) => jsx`<option key=${d.id} value=${d.id}>
                        Adicionar em: ${formatFolderBreadcrumb(d.title)}
                      </option>`,
                    )}
                  </select>
                </div>

                ${
                  !targetDeckId &&
                  jsx`<div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Dentro de qual pasta?
                    </label>
                    <select
                      value=${parentFolder}
                      onChange=${(e) => setParentFolder(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white">
                      <option value="">Fora de pastas (raiz)</option>
                      ${existingFolders.map(
                        (p) => jsx`<option key=${p} value=${p}>📁 ${formatFolderBreadcrumb(p)}</option>`,
                      )}
                    </select>
                  </div>`
                }

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nome do baralho (opcional)
                  </label>
                  <input
                    type="text"
                    value=${title}
                    onChange=${(e) => setTitle(e.target.value)}
                    placeholder="Ex.: Cinemática"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm" />
                </div>
              </div>
            </details>

            ${
              error &&
              jsx`<div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
                ${error}
              </div>`
            }
          </div>

          <div className="flex flex-wrap gap-2.5 pt-2">
            <button
              type="button"
              disabled=${!rawText.trim() || loading}
              onClick=${handlePreview}
              className="flex-1 py-3 px-4 rounded-xl btn-duo-neutral text-slate-800 font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40">
              <${Sparkles} className="w-4 h-4 text-indigo-600" />
              Revisar cartões
            </button>
            <button
              type="button"
              disabled=${(!rawText.trim() && !previewData?.cards?.length) || loading}
              onClick=${handleCreateAndStudy}
              className="flex-1 py-3 px-4 rounded-xl btn-duo-green font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40">
              <${Play} className="w-4 h-4 fill-current" />
              Salvar e começar
            </button>
          </div>
        </section>
      </div>`
    }

    ${
      workflowTab === 'local_fast' &&
      jsx`<section className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-600 flex items-center gap-1.5">
            <${FileText} className="w-4 h-4 text-indigo-600" />
            Digite um cartão por linha no formato "Pergunta: Resposta"
          </span>
          <div className="flex flex-wrap gap-2">
            ${PRESET_LOCAL_EXAMPLES.map(
              (p) => jsx`<button
                key=${p.label}
                type="button"
                onClick=${() => {
                  setTitle(p.title);
                  setRawText(p.text);
                  setPreviewData(null);
                }}
                className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs cursor-pointer">
                ${p.label}
              </button>`,
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Nome do baralho
            </label>
            <input
              type="text"
              value=${title}
              onChange=${(e) => setTitle(e.target.value)}
              placeholder="Ex.: Vocabulário, Fórmulas..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm" />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Onde salvar?</label>
            <select
              value=${targetDeckId}
              onChange=${(e) => setTargetDeckId(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm bg-white">
              <option value="">Criar novo baralho</option>
              ${decks.map(
                (d) => jsx`<option key=${d.id} value=${d.id}>
                  Adicionar em: ${d.title}
                </option>`,
              )}
            </select>
          </div>
        </div>

        <textarea
          rows=${7}
          value=${rawText}
          onChange=${(e) => setRawText(e.target.value)}
          placeholder=${'Conceito: Definição\nPergunta? Resposta\nFrase com {{c1::palavra oculta}}'}
          className="w-full p-4 rounded-xl border border-slate-300 text-sm font-mono" />

        ${
          error &&
          jsx`<div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
            ${error}
          </div>`
        }

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs font-bold text-indigo-700 cursor-pointer">
            <input
              type="checkbox"
              checked=${includeReverse}
              onChange=${(e) => setIncludeReverse(e.target.checked)}
              className="rounded" />
            Gerar também cartões reversos automáticos (Frente ↔ Verso)
          </label>

          <div className="flex items-center gap-3 ml-auto">
            <button
              type="button"
              disabled=${!rawText.trim() || loading}
              onClick=${handlePreview}
              className="px-5 py-2.5 rounded-xl btn-duo-neutral font-semibold text-sm cursor-pointer disabled:opacity-40">
              Pré-visualizar
            </button>
            <button
              type="button"
              disabled=${!rawText.trim() || loading}
              onClick=${handleCreateAndStudy}
              className="px-6 py-2.5 rounded-xl btn-duo-green font-bold text-sm cursor-pointer disabled:opacity-40">
              Salvar e começar
            </button>
          </div>
        </div>
      </section>`
    }

    ${
      previewData &&
      previewData.cards?.length > 0 &&
      jsx`<section className="bg-white rounded-2xl border border-indigo-200 p-6 space-y-5 animate-pop">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="text-xs font-semibold text-indigo-600">Pré-visualização</span>
            <h3 className="text-lg font-bold text-slate-900 mt-0.5 flex items-center gap-2">
              <${CheckCircle2} className="w-5 h-5 text-emerald-600" />
              ${previewData.cards.length} ${previewData.cards.length === 1 ? 'cartão pronto' : 'cartões prontos'}
            </h3>
          </div>
          <button
            type="button"
            disabled=${loading}
            onClick=${handleCreateAndStudy}
            className="px-5 py-2.5 rounded-xl btn-duo-green font-bold text-xs sm:text-sm inline-flex items-center gap-2 cursor-pointer">
            <${Play} className="w-4 h-4 fill-current" />
            Confirmar e estudar (${previewData.cards.length})
          </button>
        </div>

        ${
          previewData.coverageSummary?.length > 0 &&
          jsx`<div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 space-y-2">
            <div className="text-xs font-bold text-emerald-800 flex items-center gap-1.5">
              <${ListChecks} className="w-4 h-4" />
              Tópicos incluídos (${previewData.coverageSummary.length}):
            </div>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs font-medium text-emerald-950">
              ${previewData.coverageSummary.map(
                (item, i) => jsx`<li key=${i} className="flex items-start gap-1.5">
                  <span className="text-emerald-600 font-bold">✓</span>
                  <${RichMathText} text=${item} />
                </li>`,
              )}
            </ul>
          </div>`
        }

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          ${previewData.cards.map((c, idx) => {
            const safeTags = Array.isArray(c.tags) ? c.tags : [];
            const isMindMap =
              c.visual_format === 'mindmap' || safeTags.includes('mapa-mental');
            const isCode =
              c.visual_format === 'code_or_formula' || safeTags.includes('codigo-formula');
            return jsx`<div
              key=${idx}
              className="rounded-xl border border-slate-200 p-4 bg-slate-50/70 space-y-2.5 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-indigo-600">
                    #${idx + 1} · <${RichMathText} text=${c.title} />
                  </span>
                  ${
                    isMindMap
                      ? jsx`<span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-semibold inline-flex items-center gap-1">
                          <${Network} className="w-3 h-3" /> Esquema
                        </span>`
                      : isCode
                        ? jsx`<span className="text-[11px] px-2 py-0.5 rounded-full bg-sky-100 text-sky-900 font-semibold inline-flex items-center gap-1">
                            <${Code2} className="w-3 h-3" /> Fórmula / Código
                          </span>`
                        : c.card_type === 'html_interactive'
                          ? jsx`<span className="text-[11px] px-2 py-0.5 rounded-full bg-pink-100 text-pink-800 font-semibold inline-flex items-center gap-1">
                              <${FileCode2} className="w-3 h-3" /> Interativo
                            </span>`
                          : null
                  }
                </div>

                ${
                  c.image_url &&
                  jsx`<div className="relative rounded-xl bg-white border border-slate-200 p-2 text-center">
                    <img
                      src=${c.image_url}
                      alt=${c.title}
                      className="max-h-36 mx-auto rounded-lg object-contain" />
                    <button
                      type="button"
                      onClick=${() => handleRemoveImageFromPreviewCard(idx)}
                      title="Remover imagem"
                      className="absolute top-2 right-2 p-1.5 rounded-lg bg-white/90 hover:bg-rose-50 text-rose-600 border border-slate-200 cursor-pointer">
                      <${Trash2} className="w-3.5 h-3.5" />
                    </button>
                  </div>`
                }

                <div className="font-semibold text-slate-900 text-sm">
                  <${RichMathText} text=${c.front} />
                </div>

                ${
                  c.card_type === 'html_interactive' || hasInteractiveHtmlControls(c.back)
                    ? jsx`<${HtmlSandboxRunner}
                        cardId=${`prev-${idx}`}
                        html=${c.html_content || c.back}
                        css=${c.css_content || ''}
                        js=${c.js_content || ''}
                        fallbackTitle=${c.title}
                        fallbackFront=${c.front}
                        fallbackBack=${c.back}
                        fallbackDistractors=${c.distractors}
                        fallbackExplanation=${c.explanation}
                        compact
                        previewMode />`
                    : jsx`<div className="text-emerald-700 font-medium text-sm">
                        ✓ <${RichMathText} text=${c.back} />
                      </div>`
                }
              </div>

              <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1">
                  ${safeTags.map(
                    (t) => jsx`<span
                      key=${t}
                      className="px-2 py-0.5 rounded-md bg-slate-200/80 text-slate-700 text-[10px] font-medium">
                      #${t}
                    </span>`,
                  )}
                </div>
                <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 border border-slate-300 text-[11px] font-semibold text-indigo-700 cursor-pointer">
                  <${ImagePlus} className="w-3.5 h-3.5" />
                  ${c.image_url ? 'Trocar imagem' : '+ Imagem'}
                  <input
                    type="file"
                    accept="image/*"
                    onChange=${(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleAttachImageToPreviewCard(idx, f);
                      e.target.value = '';
                    }}
                    className="hidden" />
                </label>
              </div>
            </div>`;
          })}
        </div>
      </section>`
    }
  </div>`;
}

registerOnAG({ AutoGeneratorView });
export { AutoGeneratorView };
