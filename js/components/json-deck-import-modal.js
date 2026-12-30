/**
 * ============================================================================
 * FAROLINGO — Modal de Importação de Baralhos JSON / ZIP com Pastas e Subpastas
 * Arquivo: js/components/json-deck-import-modal.js
 * ============================================================================
 *
 * Permite selecionar ou arrastar arquivos `.json` / `.zip` ou colar JSON
 * contendo pastas, subpastas e baralhos (Array de `farolingo-pack-v1`,
 * árvore `subfolders`/`children`, `Pasta::Subpasta::Baralho` ou CrowdAnki),
 * exibindo a prévia completa da árvore antes de confirmar a importação.
 */

import { Icons, React, getJSZip, jsx, registerOnAG } from '../env.js';
import {
  joinDeckHierarchyPaths,
  normalizeHierarchyPath,
  parseHierarchicalDecksJson,
} from '../core/json-deck-importer.js';
import { scheduleBackgroundCloudPush } from '../services/cloud-sync.js';
import { copyTextCrossPlatform } from '../utils/download.js';
import { ModalPortal } from './modal-portal.js';

const {
  Check,
  Copy,
  FileCode2,
  Folder,
  FolderOpen,
  Layers,
  Sparkles,
  Trash2,
  Upload,
  X,
} = Icons;
const { useEffect, useMemo, useRef, useState } = React;

const SAMPLE_HIERARCHY_JSON = JSON.stringify(
  [
    {
      format: 'farolingo-pack-v1',
      deck: {
        title: '[Matemática]::[Matemática Básica]::01 - Potenciação e Radiciação',
        description: 'Propriedades fundamentais de potências e raízes',
        icon: '📐',
      },
      cards: [
        {
          front: 'Qual é o valor de $a^0$ para todo $a \\neq 0$?',
          back: 'Para todo número real $a \\neq 0$, temos $a^0 = 1$.',
        },
      ],
    },
    {
      format: 'farolingo-pack-v1',
      deck: {
        title:
          '[Matemática]::[Matemática I]::03 - [Álgebra Elementar]::02 - Principio da Indução finita (PIF)',
        description: 'Demonstrações por indução em igualdades e desigualdades',
        icon: '🧮',
      },
      cards: [
        {
          front: 'Como funciona o mecanismo do PIF para DESIGUALDADES?',
          back: 'A ideia é partir da hipótese e usar álgebra para chegar em algo que seja maior (ou menor) que a tese.\n\n**Ex:** provar que $2^n > n$.\n\n**Base ($n=1$):** $2^1 > 1 \\implies 2 > 1$ (V).\n\n**Hipótese:** $2^k > k$.\n\n**Tese:** $2^{k+1} > k + 1$.\n\n**Prova:** $2^{k+1} = 2^k \\cdot 2 > 2k = k + k$. Como $k \\ge 1$, temos $k + k \\ge k + 1$, logo $2^{k+1} > k + 1$.',
        },
      ],
    },
  ],
  null,
  2,
);

/**
 * Monta uma árvore visual leve para pré-visualizar todas as pastas, subpastas e baralhos
 * que serão criados na importação.
 */
function buildPreviewVisualTree(parsedDecks = []) {
  const rootMap = new Map();

  function ensureNode(map, name, fullPath, depth, key) {
    if (!map.has(key)) {
      map.set(key, {
        name,
        fullPath,
        nodeKey: key,
        depth,
        ownCards: 0,
        totalCards: 0,
        childrenMap: new Map(),
      });
    }
    return map.get(key);
  }

  for (const [deckIndex, d] of parsedDecks.entries()) {
    const parts = String(d.path || '')
      .split('::')
      .map((s) => s.trim())
      .filter(Boolean);
    let curMap = rootMap;
    let curPath = '';
    let last = null;
    parts.forEach((seg, idx) => {
      curPath = curPath ? `${curPath}::${seg}` : seg;
      const isLeaf = idx === parts.length - 1;
      const deckKey = d.uid || d.legacyDeckId || `deck-${deckIndex}`;
      const key = isLeaf ? `deck:${deckKey}:${curPath}` : `folder:${seg}`;
      last = ensureNode(curMap, seg, curPath, idx, key);
      last.totalCards += d.cards.length;
      if (isLeaf) last.ownCards += d.cards.length;
      curMap = last.childrenMap;
    });
  }

  function finalize(node) {
    const children = Array.from(node.childrenMap.values())
      .map(finalize)
      .sort((a, b) =>
        a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' }),
      );
    return {
      name: node.name,
      fullPath: node.fullPath,
      nodeKey: node.nodeKey,
      depth: node.depth,
      ownCards: node.ownCards,
      totalCards: node.totalCards,
      isFolder: children.length > 0,
      children,
    };
  }

  return Array.from(rootMap.values())
    .map(finalize)
    .sort((a, b) =>
      a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' }),
    );
}

function renderPreviewTreeNodes(nodes = []) {
  return nodes.map(
    (node) => jsx`<div
      key=${node.nodeKey || node.fullPath}
      style=${{ marginLeft: node.depth > 0 ? `${Math.min(node.depth * 18, 90)}px` : '0px' }}
      className="space-y-1">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          ${
            node.isFolder
              ? jsx`<${FolderOpen} className="w-4 h-4 text-indigo-600 shrink-0" />`
              : jsx`<${Layers} className="w-4 h-4 text-emerald-600 shrink-0" />`
          }
          <span
            className=${
              node.isFolder
                ? 'font-extrabold text-slate-900 truncate'
                : 'font-semibold text-slate-700 truncate'
            }>
            ${node.name}
          </span>
        </div>
        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-bold shrink-0 tabular-nums">
          ${node.totalCards} ${node.totalCards === 1 ? 'cartão' : 'cartões'}
        </span>
      </div>
      ${node.children.length > 0 && renderPreviewTreeNodes(node.children)}
    </div>`,
  );
}

function JsonDeckImportModal({ initialRootPrefix = '', onClose, onImported }) {
  const [rawJson, setRawJson] = useState('');
  const [rootPrefix, setRootPrefix] = useState(initialRootPrefix || '');
  const [fileName, setFileName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedSample, setCopiedSample] = useState(false);
  const [dryRunSummary, setDryRunSummary] = useState(null);
  const fileInputRef = useRef(null);

  const fallbackTitle = fileName
    ? fileName.replace(/\.(json|zip)$/i, '')
    : 'Baralho Importado';

  const livePreview = useMemo(() => {
    if (!rawJson.trim()) return null;
    return parseHierarchicalDecksJson(rawJson, {
      rootPrefix,
      fallbackDeckTitle: fallbackTitle,
      validateReferences: true,
    });
  }, [rawJson, rootPrefix, fallbackTitle]);

  useEffect(() => {
    if (!livePreview?.ok || !rawJson.trim()) {
      setDryRunSummary(null);
      return undefined;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/import/json-decks/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawJson,
            rootPrefix: rootPrefix.trim(),
            fallbackDeckTitle: fallbackTitle,
            mergeExisting: true,
          }),
          ...(controller ? { signal: controller.signal } : {}),
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          setDryRunSummary(data);
        }
      } catch {}
    }, 180);
    return () => {
      clearTimeout(t);
      controller?.abort();
    };
  }, [rawJson, rootPrefix, fallbackTitle, livePreview?.ok]);

  const visualTree = useMemo(
    () => (livePreview?.ok ? buildPreviewVisualTree(livePreview.decks) : []),
    [livePreview],
  );

  async function processSelectedFile(file) {
    if (!file) return;
    setErrorMsg('');
    try {
      if (/\.zip$/i.test(file.name)) {
        const JSZip = getJSZip();
        if (!JSZip) throw new Error('Leitor ZIP indisponível.');
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        const combinedDecks = [];
        const entries = Object.entries(zip.files).filter(
          ([relPath, zObj]) =>
            !zObj.dir && /\.json$/i.test(relPath) && !relPath.startsWith('__MACOSX/'),
        );
        for (const [relPath, zObj] of entries) {
          const text = await zObj.async('string');
          const segments = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
          const leafFile = (segments.pop() || 'Baralho').replace(/\.json$/i, '');
          const zipFolderPrefix = normalizeHierarchyPath(segments, { allowSlashSplit: true });
          const subParsed = parseHierarchicalDecksJson(text, {
            rootPrefix: zipFolderPrefix,
            fallbackDeckTitle: leafFile,
            validateReferences: true,
          });
          if (!subParsed.ok) {
            throw new Error(`${relPath}: ${subParsed.error || 'JSON inválido.'}`);
          }
          combinedDecks.push(
            ...subParsed.decks.map((d) => ({
              title: joinDeckHierarchyPaths('', d.path),
              ...(d.uid ? { uid: d.uid } : {}),
              ...(d.legacyDeckId ? { legacyDeckId: d.legacyDeckId } : {}),
              description: d.description,
              icon: d.icon,
              color: d.color,
              cards: d.cards,
            })),
          );
        }
        if (combinedDecks.length === 0) {
          throw new Error('Nenhum arquivo .json válido foi encontrado dentro do .zip.');
        }
        setFileName(file.name);
        setRawJson(JSON.stringify({ format: 'farolingo-packs-zip', decks: combinedDecks }, null, 2));
        return;
      }
      const text = await file.text();
      setFileName(file.name);
      setRawJson(text);
    } catch (err) {
      setErrorMsg(err.message || 'Não foi possível ler o arquivo.');
    }
  }

  async function handleSelectFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    await processSelectedFile(file);
  }

  async function handleDropFile(e) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) await processSelectedFile(file);
  }

  async function handleCopySample() {
    const ok = await copyTextCrossPlatform(SAMPLE_HIERARCHY_JSON);
    if (ok) {
      setCopiedSample(true);
      setTimeout(() => setCopiedSample(false), 2200);
    }
  }

  async function handleConfirmImport() {
    if (!rawJson.trim()) {
      setErrorMsg('Selecione um arquivo .json/.zip ou cole o conteúdo JSON abaixo.');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/import/json-decks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawJson,
          rootPrefix: rootPrefix.trim(),
          fallbackDeckTitle: fallbackTitle,
          mergeExisting: true,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Falha ao importar JSON.');
      }
      scheduleBackgroundCloudPush('json-hierarchy-import');
      if (onImported) {
        await onImported(data);
      }
    } catch (err) {
      setErrorMsg(err.message || 'Erro ao importar baralhos JSON.');
    } finally {
      setSubmitting(false);
    }
  }

  return jsx`<${ModalPortal}
    onClose=${submitting ? undefined : onClose}
    closeOnBackdrop=${!submitting}
    closeOnEscape=${!submitting}>
    <div className="ag-modal-dialog max-w-3xl overflow-hidden flex flex-col animate-pop">
      <div className="px-5 sm:px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
            <${FileCode2} className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900 truncate">
              Importar JSON com Pastas e Subpastas
            </h3>
            <p className="text-xs text-slate-500">
              Mantém exatamente a mesma hierarquia de pastas, subpastas e baralhos (estilo Anki).
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick=${onClose}
          disabled=${submitting}
          aria-label="Fechar"
          className="p-2 rounded-xl bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 cursor-pointer shrink-0">
          <${X} className="w-5 h-5" />
        </button>
      </div>

      <div className="p-5 sm:p-6 overflow-y-auto space-y-4 flex-1">
        <div
          onDragOver=${(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave=${() => setIsDragging(false)}
          onDrop=${handleDropFile}
          className=${`flex flex-wrap items-center justify-between gap-2.5 rounded-2xl p-3.5 border transition ${
            isDragging
              ? 'bg-indigo-100 border-indigo-400'
              : 'bg-indigo-50 border-indigo-200'
          }`}>
          <div className="flex items-center gap-2 flex-wrap">
            <input
              ref=${fileInputRef}
              type="file"
              accept=".json,.zip,application/json,application/zip"
              className="hidden"
              onChange=${handleSelectFile} />
            <button
              type="button"
              onClick=${() => fileInputRef.current?.click()}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs sm:text-sm inline-flex items-center gap-2 cursor-pointer shadow-2xs">
              <${Upload} className="w-4 h-4 shrink-0" />
              <span>${fileName ? `Trocar arquivo (${fileName})` : 'Escolher arquivo .json ou .zip'}</span>
            </button>
            ${
              rawJson &&
              jsx`<button
                type="button"
                onClick=${() => {
                  setRawJson('');
                  setFileName('');
                  setErrorMsg('');
                }}
                title="Limpar conteúdo atual"
                className="px-2.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer">
                <${Trash2} className="w-3.5 h-3.5" />
                <span>Limpar</span>
              </button>`
            }
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick=${handleCopySample}
              className="px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer">
              ${
                copiedSample
                  ? jsx`<${Check} className="w-3.5 h-3.5 text-emerald-600" />`
                  : jsx`<${Copy} className="w-3.5 h-3.5" />`
              }
              <span>${copiedSample ? 'Modelo copiado!' : 'Copiar modelo JSON'}</span>
            </button>
            <button
              type="button"
              onClick=${() => {
                setFileName('exemplo-matematica.json');
                setRawJson(SAMPLE_HIERARCHY_JSON);
                setErrorMsg('');
              }}
              className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer">
              <${Sparkles} className="w-3.5 h-3.5 text-amber-500" />
              <span>Testar com exemplo</span>
            </button>
          </div>
        </div>

        <div>
          <label className="text-xs font-bold text-slate-700 block mb-1.5">
            Pasta-mãe opcional (deixe em branco para manter as pastas raiz do próprio JSON):
          </label>
          <div className="ag-input-shell">
            <${Folder} className="w-4 h-4 text-indigo-500 shrink-0" />
            <input
              type="text"
              value=${rootPrefix}
              onChange=${(e) => setRootPrefix(e.target.value)}
              placeholder="Ex.: [Matemática] ou Concursos::Exatas (opcional)"
              className="text-xs sm:text-sm font-medium text-slate-800" />
          </div>
        </div>

        <div>
          <label className="text-xs font-bold text-slate-700 block mb-1.5">
            Ou cole o JSON diretamente abaixo (aceita Array de packs, árvores <code>subfolders</code>, <code>Pasta::Subpasta::Baralho</code> ou CrowdAnki):
          </label>
          <textarea
            rows=${8}
            value=${rawJson}
            onChange=${(e) => {
              setRawJson(e.target.value);
              setErrorMsg('');
            }}
            placeholder='[{"format": "farolingo-pack-v1", "deck": {"title": "[Matemática]::[Matemática I]::01 -Conjuntos"}, "cards": [{"front": "...", "back": "..."}]}]'
            className="w-full px-3.5 py-2.5 rounded-2xl border border-slate-300 font-mono text-xs leading-relaxed text-slate-800 focus:outline-none focus:border-indigo-500" />
        </div>

        ${
          livePreview &&
          (livePreview.ok
            ? jsx`<div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-extrabold uppercase tracking-wide text-indigo-700">
                    Prévia da Organização de Pastas e Subpastas
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-extrabold">
                    ${livePreview.totalDecks} ${livePreview.totalDecks === 1 ? 'baralho' : 'baralhos'} · ${livePreview.totalCards} ${livePreview.totalCards === 1 ? 'cartão' : 'cartões'}
                  </span>
                </div>
                ${
                  dryRunSummary &&
                  jsx`<div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                    <span className="px-2 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800">
                      +${dryRunSummary.createdDecksCount || 0} baralho(s) novo(s)
                    </span>
                    <span className="px-2 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800">
                      ${dryRunSummary.mergedDecksCount || 0} baralho(s) existente(s) mesclado(s)
                    </span>
                    <span className="px-2 py-0.5 rounded-lg bg-sky-50 border border-sky-200 text-sky-800">
                      +${dryRunSummary.importedCardsCount || 0} cartão(ões) inédito(s)
                    </span>
                    ${
                      Number(dryRunSummary.skippedDuplicatesCount || 0) > 0 &&
                      jsx`<span className="px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                        ${dryRunSummary.skippedDuplicatesCount} duplicado(s) ignorado(s)
                      </span>`
                    }
                    <span className="text-slate-500 font-medium ml-auto">
                      Snapshot de segurança automático antes de importar
                    </span>
                  </div>`
                }
                <div className="max-h-60 overflow-y-auto space-y-1 pr-1">
                  ${renderPreviewTreeNodes(visualTree)}
                </div>
              </div>`
            : jsx`<div className="rounded-2xl bg-amber-50 border border-amber-200 p-3.5 text-xs font-semibold text-amber-900">
                ${livePreview.error}
              </div>`)
        }

        ${
          errorMsg &&
          jsx`<div className="rounded-2xl bg-rose-50 border border-rose-200 p-3.5 text-xs font-bold text-rose-700">
            ${errorMsg}
          </div>`
        }
      </div>

      <div className="px-5 sm:px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5 shrink-0">
        <button
          type="button"
          onClick=${onClose}
          disabled=${submitting}
          className="px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 font-bold text-xs sm:text-sm cursor-pointer">
          Cancelar
        </button>
        <button
          type="button"
          disabled=${submitting || Boolean(livePreview && !livePreview.ok)}
          onClick=${handleConfirmImport}
          className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-extrabold text-xs sm:text-sm inline-flex items-center gap-2 cursor-pointer">
          <${Upload} className="w-4 h-4 shrink-0" />
          <span>${submitting ? 'Importando pastas...' : 'Importar Pastas e Baralhos'}</span>
        </button>
      </div>
    </div>
  </${ModalPortal}>`;
}

registerOnAG({ JsonDeckImportModal });
export { JsonDeckImportModal };
