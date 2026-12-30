import { Icons, React, jsx, registerOnAG } from '../env.js';
import { DeckIconBadge, renderInlineDeckIcon } from '../components/deck-icon-picker-modal.js';
import { ModalPortal } from '../components/modal-portal.js';
import {
  buildDeckHierarchyTree,
  getDeckLeafName,
  usePersistedUiState,
} from '../utils/deck-tree.js';

/**
 * ============================================================================
 * FAROLINGO — Tela "Praticar" (Exercícios por Formato e Filtro)
 * Arquivo: js/views/arena-view.js
 * ============================================================================
 *
 * Permite praticar qualquer assunto escolhendo a ordem, a quantidade de
 * cartões, as pastas/baralhos/tags desejados e o formato do exercício.
 */
const { useMemo, useState } = React;
const {
  AlertCircle,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Filter,
  Flame,
  Gamepad2,
  GitBranch,
  Keyboard,
  Layers,
  Play,
  Puzzle,
  RotateCcw,
  Search,
  Sparkles,
  Stethoscope,
  X,
} = Icons;
const ORDER_OPTIONS = [
  {
    id: 'fsrs',
    label: 'Mais urgentes primeiro',
    sub: 'Prioriza o que precisa reforçar',
  },
  {
    id: 'random',
    label: 'Ordem aleatória',
    sub: 'Sorteia cartões diferentes',
  },
  {
    id: 'new_only',
    label: 'Apenas novos',
    sub: 'Foca no que ainda não estudou',
  },
];

const ROUND_SIZES = [5, 10, 20, 40, 100];

function ArenaView({ decks = [], folderMeta = {}, arenaMeta = {}, onStartArenaSession }) {
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedDeckIds, setSelectedDeckIds] = useState([]);
  const [orderMode, setOrderMode] = useState('fsrs');
  const [roundLimit, setRoundLimit] = useState(10);
  const [customLimitText, setCustomLimitText] = useState('');
  const [freeReviewMode, setFreeReviewMode] = useState(false);
  const [expandedFolders, setExpandedFolders] = usePersistedUiState(
    'arena_expanded_folders',
    {},
  );
  const [deckQuery, setDeckQuery] = useState('');

  const categories = arenaMeta?.categories || [];
  const cardSummaries = arenaMeta?.cardSummaries || [];

  const filteredDecks = useMemo(() => {
    let base = decks;
    if (selectedCategory) {
      base = base.filter(
        (d) => (d.category || 'Geral').toLowerCase() === selectedCategory.toLowerCase(),
      );
    }
    const q = deckQuery.trim().toLowerCase();
    if (q) {
      base = base.filter((d) => String(d.title || '').toLowerCase().includes(q));
    }
    return base;
  }, [decks, selectedCategory, deckQuery]);

  const deckTree = useMemo(
    () => buildDeckHierarchyTree(filteredDecks, folderMeta),
    [filteredDecks, folderMeta],
  );

  const selectedDeckSet = useMemo(() => new Set(selectedDeckIds), [selectedDeckIds]);

  const allFolderPaths = useMemo(() => {
    const paths = [];
    function walk(nodes) {
      for (const n of nodes) {
        if (n.isFolder) {
          paths.push(n.fullPath);
          walk(n.children);
        }
      }
    }
    walk(deckTree);
    return paths;
  }, [deckTree]);

  const anyFolderExpanded = useMemo(
    () => allFolderPaths.some((p) => Boolean(expandedFolders[p])),
    [allFolderPaths, expandedFolders],
  );

  function toggleFolderExpand(fullPath) {
    setExpandedFolders((prev) => ({ ...prev, [fullPath]: !prev[fullPath] }));
  }

  function toggleExpandAllFolders() {
    if (anyFolderExpanded) {
      setExpandedFolders({});
    } else {
      const next = {};
      for (const p of allFolderPaths) next[p] = true;
      setExpandedFolders(next);
    }
  }

  function toggleFolderSelection(folderDeckIds = []) {
    if (!folderDeckIds.length) return;
    setSelectedDeckIds((prev) => {
      const prevSet = new Set(prev);
      const allMarked = folderDeckIds.every((id) => prevSet.has(id));
      if (allMarked) {
        const removeSet = new Set(folderDeckIds);
        return prev.filter((id) => !removeSet.has(id));
      }
      const merged = new Set([...prev, ...folderDeckIds]);
      return Array.from(merged);
    });
  }

  const matchingStats = useMemo(() => {
    let list = [...cardSummaries];
    if (selectedCategory) {
      list = list.filter(
        (c) => (c.category || 'Geral').toLowerCase() === selectedCategory.toLowerCase(),
      );
    }
    if (selectedDeckIds.length > 0) {
      const setIds = new Set(selectedDeckIds);
      list = list.filter((c) => setIds.has(c.deck_id));
    }
    return {
      total: list.length,
      htmlCount: list.filter(
        (c) => c.has_visual || c.card_type === 'html_interactive',
      ).length,
      weakCount: list.filter((c) => c.is_weak).length,
      theoreticalCount: list.filter((c) => Boolean(c.is_theoretical || c.is_language)).length,
      mentalBaseCount: list.filter(
        (c) =>
          c.card_type !== 'html_interactive' && c.has_mental_content !== false,
      ).length,
      dedicatedMentalCount: list.filter((c) => Boolean(c.is_mental_speed)).length,
    };
  }, [cardSummaries, selectedCategory, selectedDeckIds]);

  function toggleDeck(id) {
    setSelectedDeckIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  function clearFilters() {
    setSelectedCategory('');
    setSelectedDeckIds([]);
    setDeckQuery('');
  }

  const hasFilters =
    Boolean(selectedCategory) ||
    selectedDeckIds.length > 0 ||
    Boolean(deckQuery.trim());

  const [theoreticalWarningMsg, setTheoreticalWarningMsg] = useState('');

  const allTheoreticalDeckIds = useMemo(() => {
    const theoDeckSet = new Set();
    for (const c of cardSummaries) {
      if (c.is_theoretical || c.is_language) theoDeckSet.add(c.deck_id);
    }
    return Array.from(theoDeckSet);
  }, [cardSummaries]);

  function launchMode(mode) {
    const freeOpts = freeReviewMode ? { freeReview: true, scope: 'all' } : {};
    const isInf = roundLimit === 'infinite';
    const effectiveLimit = isInf ? 500 : roundLimit;

    if (mode === 'mental_speed') {
      onStartArenaSession?.({
        mode: 'mental_speed',
        category: selectedCategory,
        deckIds: selectedDeckIds,
        order: orderMode === 'fsrs' ? 'random' : orderMode,
        infinite: isInf,
        limit: isInf ? null : roundLimit,
        ...freeOpts,
      });
      return;
    }

    if (mode === 'word_bank') {
      if (matchingStats.theoreticalCount === 0) {
        setTheoreticalWarningMsg(
          matchingStats.total === 0
            ? 'Nenhum cartão encontrado no filtro atual. Selecione um baralho com conteúdos teóricos ou conceituais para praticar no modo Montar resposta.'
            : 'Os cartões da seleção atual são exercícios de cálculo ou fórmulas. O modo Montar resposta é dedicado a conteúdos especificamente teóricos e conceituais em qualquer matéria — selecione um baralho com cartões teóricos para praticar.',
        );
        return;
      }
      onStartArenaSession?.({
        mode: 'word_bank',
        category: selectedCategory,
        deckIds: selectedDeckIds,
        order: orderMode,
        limit: effectiveLimit,
        ...(isInf ? { fullDeck: true } : {}),
        ...freeOpts,
      });
      return;
    }

    if (mode === 'weak_clinic') {
      onStartArenaSession?.({
        mode: 'guided',
        weakOnly: true,
        category: selectedCategory,
        deckIds: selectedDeckIds,
        order: orderMode,
        limit: effectiveLimit,
        ...(isInf ? { fullDeck: true } : {}),
        ...freeOpts,
      });
      return;
    }
    onStartArenaSession?.({
      mode,
      category: selectedCategory,
      deckIds: selectedDeckIds,
      order: orderMode,
      limit: effectiveLimit,
      ...(isInf ? { fullDeck: true } : {}),
      ...freeOpts,
    });
  }

  const practiceModes = [
    {
      mode: 'mental_speed',
      title: 'Speed Mental (De Cabeça)',
      desc:
        matchingStats.dedicatedMentalCount > 0
          ? `Combina questões nativas e reformulações dos conceitos de todos os cartões da seleção (${matchingStats.dedicatedMentalCount} nativas + etapas).`
          : 'Gera questões novas a partir dos conceitos de todos os cartões da seleção, sem depender de uma fila literal.',
      features: ['Conceitos de todos os cartões', '∞ ou quantidade livre'],
      cta: 'Gerar questões',
      icon: Flame,
      accent: 'text-amber-700 bg-amber-100',
      disabled: matchingStats.mentalBaseCount === 0,
    },
    {
      mode: 'guided',
      title: 'Estudo guiado',
      desc: 'Combina resumo, frente e verso e exercícios variados conforme você avança.',
      icon: Sparkles,
      accent: 'text-indigo-700 bg-indigo-100',
      disabled: matchingStats.total === 0,
    },
    {
      mode: 'flashcard',
      title: 'Frente e verso',
      desc: 'Leia a pergunta, pense na resposta e vire o cartão para conferir.',
      icon: Brain,
      accent: 'text-emerald-700 bg-emerald-100',
      disabled: matchingStats.total === 0,
    },
    {
      mode: 'quiz',
      title: 'Múltipla escolha',
      desc: 'Responda escolhendo entre quatro alternativas.',
      icon: Gamepad2,
      accent: 'text-violet-700 bg-violet-100',
      disabled: matchingStats.total === 0,
    },
    {
      mode: 'cloze',
      title: 'Completar frase',
      desc: 'Preencha o termo que falta na frase.',
      icon: CheckCircle2,
      accent: 'text-emerald-600 bg-emerald-50',
      disabled: matchingStats.total === 0,
    },
    {
      mode: 'word_bank',
      title: 'Montar resposta',
      desc:
        matchingStats.theoreticalCount > 0
          ? `Ordene blocos para formar conceitos e definições teóricas (${matchingStats.theoreticalCount} ${matchingStats.theoreticalCount === 1 ? 'cartão teórico disponível' : 'cartões teóricos disponíveis'}).`
          : 'Voltado para conteúdos especificamente teóricos e conceituais (sem cálculos ou fórmulas).',
      icon: Layers,
      accent: 'text-indigo-600 bg-indigo-50',
      disabled: false,
    },
    {
      mode: 'match_pairs',
      title: 'Combinar pares',
      desc: 'Associe cada pergunta ou conceito da esquerda com sua resposta à direita.',
      icon: Puzzle,
      accent: 'text-amber-700 bg-amber-100',
      disabled: matchingStats.total < 2,
    },
    {
      mode: 'typing',
      title: 'Escrever resposta',
      desc: 'Digite a resposta por conta própria para testar a fixação.',
      icon: Keyboard,
      accent: 'text-sky-700 bg-sky-100',
      disabled: matchingStats.total === 0,
    },
    {
      mode: 'mindmap_cloze',
      title: 'Esquema com lacunas',
      desc: 'Complete as ramificações ocultas de mapas de conceitos.',
      icon: GitBranch,
      accent: 'text-violet-700 bg-violet-50',
      disabled: matchingStats.total === 0,
    },
    {
      mode: 'weak_clinic',
      title: 'Reforçar erros',
      desc:
        matchingStats.weakCount > 0
          ? matchingStats.weakCount === 1
            ? 'Foca em 1 cartão com erro ou maior dificuldade.'
            : `Foca nos ${matchingStats.weakCount} cartões com erros ou maior dificuldade.`
          : 'Treina os cartões mais exigentes ou de menor retenção da seleção.',
      icon: Stethoscope,
      accent: 'text-rose-700 bg-rose-100',
      disabled: matchingStats.total === 0,
    },
    {
      mode: 'html_only',
      title: 'Exercícios visuais',
      desc: `Pratique com diagramas, esquemas, moléculas 3D e telas interativas (${matchingStats.htmlCount} ${matchingStats.htmlCount === 1 ? 'disponível' : 'disponíveis'}).`,
      icon: FileCode2,
      accent: 'text-pink-700 bg-pink-100',
      disabled: matchingStats.htmlCount === 0,
    },
  ];

  return jsx`<div className="space-y-4 animate-pop">
    <header className="rounded-2xl bg-white border border-slate-200 px-5 py-4 space-y-0.5">
      <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Praticar</h1>
      <p className="text-xs sm:text-sm text-slate-600">
        Filtre as pastas, baralhos ou assuntos que deseja treinar e escolha um formato de exercício.
      </p>
    </header>

    <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2">
          <${Filter} className="w-4 h-4 text-indigo-600" />
          <span className="font-bold text-slate-900 text-sm sm:text-base">
            Opções da prática
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-semibold">
            ${matchingStats.total} ${matchingStats.total === 1 ? 'cartão disponível' : 'cartões disponíveis'}
          </span>
          ${
            hasFilters &&
            jsx`<button
              type="button"
              onClick=${clearFilters}
              className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer">
              <${RotateCcw} className="w-3.5 h-3.5" />
              Limpar filtros
            </button>`
          }
        </div>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs font-semibold text-slate-600">
              Ordem dos cartões
            </label>
            <span className="text-[11px] text-slate-400">
              · ${(ORDER_OPTIONS.find((o) => o.id === orderMode) || ORDER_OPTIONS[0]).sub}
            </span>
          </div>
          <div className="ag-seg-group">
            ${ORDER_OPTIONS.map((opt) => {
              const active = orderMode === opt.id;
              return jsx`<button
                key=${opt.id}
                type="button"
                title=${opt.sub}
                onClick=${() => setOrderMode(opt.id)}
                className=${`ag-seg-btn ${active ? 'ag-seg-btn-active' : ''}`}>
                ${opt.label}
              </button>`;
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-slate-600">
            Quantidade de questões / cartões
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="ag-seg-group">
              ${ROUND_SIZES.map(
                (num) => jsx`<button
                  key=${num}
                  type="button"
                  onClick=${() => {
                    setRoundLimit(num);
                    setCustomLimitText('');
                  }}
                  className=${`ag-seg-btn ${roundLimit === num && !customLimitText ? 'ag-seg-btn-active' : ''}`}>
                  ${num}
                </button>`,
              )}
              <button
                type="button"
                title="Sem limite fixo: continue respondendo infinitamente até clicar em Concluir"
                onClick=${() => {
                  setRoundLimit('infinite');
                  setCustomLimitText('');
                }}
                className=${`ag-seg-btn ${roundLimit === 'infinite' ? 'ag-seg-btn-active' : ''}`}>
                ∞ Infinito
              </button>
            </div>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              placeholder="Qtd livre"
              title="Digite qualquer quantidade positiva de questões, sem limite fixo"
              aria-label="Escolher quantidade personalizada de questões"
              value=${customLimitText}
              onChange=${(e) => {
                const digits = String(e.target.value || '').replace(/\D+/g, '');
                setCustomLimitText(digits);
                const n = Number(digits);
                if (Number.isSafeInteger(n) && n >= 1) {
                  setRoundLimit(n);
                }
              }}
              className="ag-speed-qty-input" />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-slate-600">
            Agendamento FSRS
          </label>
          <button
            type="button"
            onClick=${() => setFreeReviewMode((v) => !v)}
            title="Quando ativado, você pratica qualquer formato livremente sem alterar intervalos, lapsos ou datas do FSRS."
            className=${`h-9 px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-all ${
              freeReviewMode
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}>
            <span
              className=${`w-4 h-4 rounded flex items-center justify-center border ${
                freeReviewMode
                  ? 'bg-emerald-600 border-emerald-600 text-white'
                  : 'bg-white border-slate-300'
              }`}>
              ${freeReviewMode ? jsx`<${Check} className="w-3 h-3" />` : null}
            </span>
            <span>Treino livre (não altera FSRS)</span>
          </button>
        </div>
      </div>

      ${
        categories.length > 1 &&
        jsx`<div className="space-y-1.5 pt-1">
          <label className="block text-xs font-semibold text-slate-600">Matéria</label>
          <div className="ag-seg-group">
            <button
              type="button"
              onClick=${() => {
                setSelectedCategory('');
                setSelectedDeckIds([]);
              }}
              className=${`ag-seg-btn ${!selectedCategory ? 'ag-seg-btn-active' : ''}`}>
              Todas
            </button>
            ${categories.map(
              (cat) => jsx`<button
                key=${cat}
                type="button"
                onClick=${() => {
                  setSelectedCategory(selectedCategory === cat ? '' : cat);
                  setSelectedDeckIds([]);
                }}
                className=${`ag-seg-btn ${selectedCategory === cat ? 'ag-seg-btn-active' : ''}`}>
                ${cat}
              </button>`,
            )}
          </div>
        </div>`
      }

      ${
        (decks.length > 0 || deckQuery.trim()) &&
        jsx`<div className="space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="block text-xs font-semibold text-slate-600">
                Baralhos e pastas (selecione um ou mais, ou deixe vazio para todos)
              </label>
              ${
                selectedDeckIds.length > 0 &&
                jsx`<span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 text-[11px] font-bold">
                  ${selectedDeckIds.length} ${selectedDeckIds.length === 1 ? 'baralho marcado' : 'baralhos marcados'}
                </span>`
              }
            </div>

            <div className="flex items-center gap-2">
              ${
                decks.length >= 5 &&
                jsx`<div
                  style=${{ maxWidth: '230px', padding: '0.3rem 0.65rem' }}
                  className="ag-input-shell">
                  <${Search} className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value=${deckQuery}
                    onChange=${(e) => setDeckQuery(e.target.value)}
                    placeholder="Filtrar pasta ou baralho..."
                    className="text-xs text-slate-900" />
                  ${
                    deckQuery &&
                    jsx`<button
                      type="button"
                      onClick=${() => setDeckQuery('')}
                      className="text-slate-400 hover:text-slate-600 cursor-pointer shrink-0">
                      <${X} className="w-3.5 h-3.5" />
                    </button>`
                  }
                </div>`
              }
              ${
                allFolderPaths.length > 0 &&
                !deckQuery.trim() &&
                jsx`<button
                  type="button"
                  onClick=${toggleExpandAllFolders}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold whitespace-nowrap cursor-pointer transition">
                  ${anyFolderExpanded ? 'Recolher pastas' : 'Expandir pastas'}
                </button>`
              }
            </div>
          </div>

          ${
            deckTree.length === 0
              ? jsx`<p className="text-xs text-slate-500 py-2">
                  Nenhum baralho encontrado para "${deckQuery}".
                </p>`
              : (() => {
                  const isSearching = Boolean(deckQuery.trim());

                  function renderLeafDeckButton(d) {
                    const active = selectedDeckSet.has(d.id);
                    const leafTitle = getDeckLeafName(d.title);
                    return jsx`<button
                      key=${`leaf-${d.id}`}
                      type="button"
                      title=${d.title}
                      onClick=${() => toggleDeck(d.id)}
                      className=${`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-between gap-2 text-left cursor-pointer transition min-w-0 ${
                        active
                          ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}>
                      <span className="flex items-center gap-1.5 min-w-0 flex-1">
                        ${renderInlineDeckIcon(d.icon)}
                        <span className="truncate">${leafTitle}</span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        <span className="text-[10px] opacity-65">(${d.totalCards})</span>
                        ${active && jsx`<${Check} className="w-3.5 h-3.5 text-indigo-600" />`}
                      </span>
                    </button>`;
                  }

                  function unwrapRedundantSingleLeaf(node) {
                    if (
                      node.isFolder &&
                      !node.deck &&
                      node.children.length === 1 &&
                      !node.children[0].isFolder &&
                      node.children[0].deck
                    ) {
                      const normA = String(node.name || '')
                        .replace(/[\[\]()]/g, '')
                        .replace(/\s+/g, ' ')
                        .trim()
                        .toLowerCase();
                      const normB = String(node.children[0].name || '')
                        .replace(/[\[\]()]/g, '')
                        .replace(/\s+/g, ' ')
                        .trim()
                        .toLowerCase();
                      if (normA && normA === normB) {
                        return node.children[0];
                      }
                    }
                    return node;
                  }

                  function renderNodes(rawNodes) {
                    const nodes = rawNodes.map(unwrapRedundantSingleLeaf);
                    const folderNodes = nodes.filter((n) => n.isFolder);
                    const pureLeafNodes = nodes.filter((n) => !n.isFolder && n.deck);

                    return jsx`<div className="space-y-1.5">
                      ${folderNodes.map((node) => {
                        const isExpanded = isSearching || Boolean(expandedFolders[node.fullPath]);
                        const selectedCount = node.allDeckIds.filter((id) =>
                          selectedDeckSet.has(id),
                        ).length;
                        const allMarked =
                          node.allDeckIds.length > 0 && selectedCount === node.allDeckIds.length;
                        const partialMarked = selectedCount > 0 && !allMarked;

                        return jsx`<div key=${`arena-folder-${node.fullPath}`} className="space-y-1.5">
                          <div
                            onClick=${() => toggleFolderExpand(node.fullPath)}
                            className=${`rounded-xl px-3 py-2 flex items-center justify-between gap-2.5 cursor-pointer transition ${
                              allMarked
                                ? 'border-2 border-indigo-600 bg-indigo-50'
                                : partialMarked
                                  ? 'border border-indigo-400 bg-white'
                                  : 'border border-slate-200 bg-white hover:border-slate-300'
                            }`}>
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <span className="text-slate-400 shrink-0">
                                ${
                                  isExpanded
                                    ? jsx`<${ChevronDown} className="w-4 h-4" />`
                                    : jsx`<${ChevronRight} className="w-4 h-4" />`
                                }
                              </span>

                              <${DeckIconBadge}
                                icon=${node.customIcon}
                                color=${node.customColor}
                                iconFit=${node.customIconFit}
                                isFolder=${true}
                                isCollapsed=${!isExpanded}
                                size="sm" />

                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0 flex-1">
                                <span
                                  title=${node.name}
                                  className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                                  ${node.name}
                                </span>
                                <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">
                                  ${node.decksCount} ${node.decksCount === 1 ? 'baralho' : 'baralhos'} · ${node.totalCards} ${node.totalCards === 1 ? 'cartão' : 'cartões'}
                                </span>
                                ${
                                  partialMarked &&
                                  jsx`<span className="px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-bold whitespace-nowrap">
                                    ${selectedCount}/${node.decksCount} marcados
                                  </span>`
                                }
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick=${(e) => {
                                e.stopPropagation();
                                toggleFolderSelection(node.allDeckIds);
                              }}
                              className=${`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer transition ${
                                allMarked
                                  ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                                  : partialMarked
                                    ? 'bg-indigo-100 text-indigo-800 hover:bg-indigo-200'
                                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                              }`}>
                              ${allMarked && jsx`<${Check} className="w-3 h-3" />`}
                              ${allMarked ? 'Selecionada' : 'Selecionar pasta'}
                            </button>
                          </div>

                          ${
                            isExpanded &&
                            jsx`<div className="pl-3.5 sm:pl-5 border-l border-slate-200 space-y-1.5">
                              ${
                                node.deck &&
                                jsx`<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                                  ${renderLeafDeckButton(node.deck)}
                                </div>`
                              }
                              ${renderNodes(node.children)}
                            </div>`
                          }
                        </div>`;
                      })}

                      ${
                        pureLeafNodes.length > 0 &&
                        jsx`<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                          ${pureLeafNodes.map((n) => renderLeafDeckButton(n.deck))}
                        </div>`
                      }
                    </div>`;
                  }

                  return renderNodes(deckTree);
                })()
          }
        </div>`
      }
    </section>

    <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      ${practiceModes.map((m) => {
        const Icon = m.icon;
        return jsx`<div
          key=${m.mode}
          className="rounded-2xl bg-white border border-slate-200 p-5 flex flex-col justify-between gap-4 hover:border-indigo-300 transition">
          <div className="space-y-2.5">
            <div className=${`w-10 h-10 rounded-xl flex items-center justify-center ${m.accent}`}>
              <${Icon} className="w-5 h-5" />
            </div>
            <h3 className="text-base font-bold text-slate-900">${m.title}</h3>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">${m.desc}</p>
            ${
              m.features &&
              jsx`<div className="flex flex-wrap gap-1.5">
                ${m.features.map((feature) => jsx`<span
                  key=${feature}
                  className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold">
                  ${feature}
                </span>`)}
              </div>`
            }
          </div>

          <button
            type="button"
            disabled=${m.disabled}
            onClick=${() => launchMode(m.mode)}
            className=${`w-full py-2.5 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
              m.disabled
                ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                : 'btn-duo-primary'
            }`}>
            ${
              m.disabled
                ? 'Indisponível neste filtro'
                : jsx`<${React.Fragment}>
                    <${Play} className="w-3.5 h-3.5 fill-current" />
                    <span>${m.cta || 'Iniciar'}</span>
                  <//>`
            }
          </button>
        </div>`;
      })}
    </section>

    ${
      Boolean(theoreticalWarningMsg) &&
      jsx`<${ModalPortal} onClose=${() => setTheoreticalWarningMsg('')}>
        <div className="bg-white rounded-3xl border border-slate-200 p-6 max-w-md w-full shadow-xl space-y-4 animate-pop">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                <${AlertCircle} className="w-5 h-5" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900">
                Apenas conteúdos teóricos
              </h3>
            </div>
            <button
              type="button"
              onClick=${() => setTheoreticalWarningMsg('')}
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">
              <${X} className="w-4 h-4" />
            </button>
          </div>

          <p className="text-sm text-slate-600 leading-relaxed">
            ${theoreticalWarningMsg}
          </p>

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            ${
              allTheoreticalDeckIds.length > 0 &&
              jsx`<button
                type="button"
                onClick=${() => {
                  setSelectedCategory('');
                  setSelectedDeckIds(allTheoreticalDeckIds);
                  setTheoreticalWarningMsg('');
                }}
                className="px-4 py-2.5 rounded-xl text-xs font-bold btn-duo-neutral text-indigo-700 cursor-pointer">
                Selecionar baralhos com teoria (${allTheoreticalDeckIds.length})
              </button>`
            }
            <button
              type="button"
              onClick=${() => setTheoreticalWarningMsg('')}
              className="px-4 py-2.5 rounded-xl text-xs font-bold btn-duo-primary cursor-pointer">
              Entendi
            </button>
          </div>
        </div>
      <//>`
    }
  </div>`;
}

registerOnAG({ ArenaView });
export { ArenaView };
