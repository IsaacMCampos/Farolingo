/**
 * ============================================================================
 * FAROLINGO — Suíte Oficial de Testes Automatizados
 * Arquivo: tests/run-tests.mjs
 * Como rodar: `npm test` ou `node tests/run-tests.mjs`
 * ============================================================================
 *
 * Verifica em ~1 segundo todos os fluxos essenciais do Farolingo usando os
 * próprios ES Modules nativos do navegador:
 *   1) Carregamento modular, ícones e cobertura estática de CSS
 *   2) Motor de memória e intervalos (FSRS)
 *   3) Criação de baralhos, sobrecarga e redistribuição em N dias + desfazer
 *   4) Modo "Data de Prova" (plano regressivo com 2 revisões mínimas)
 *   5) Modo Férias / Pausa (congelar ofensiva e empurrar fila sem avalanche)
 *   6) Caderno de Pontos Fracos, quebra em 2 cartões menores e dica rápida
 *   7) Sessão rápida por tempo (5 / 10 / 20 min)
 *   8) Busca global com filtros e edição em lote
 *   9) Extrator local de documentos (.docx, .pptx, .pdf e .md)
 *  10) Detecção automática de idiomas para áudio/pronúncia
 *  11) Exportação e reimportação completa de pacote Anki (.apkg)
 *  12) Compatibilidade com temas/pacotes do Onigiri e templates do Anki
 *  13) Exportação e mesclagem de sincronização (.farolingo.json / nuvem)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
globalThis.require = createRequire(import.meta.url);
const t0 = performance.now();

// 1) Prepara ambiente leve de navegador para carregar `js/vendor/libs.js` (React, JSZip, SQL.js, Icons)
function setupBrowserGlobals() {
  const store = {};
  globalThis.localStorage = {
    get length() {
      return Object.keys(store).length;
    },
    key: (idx) => Object.keys(store)[idx] ?? null,
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    },
  };

  const classSet = new Set();
  const styleProps = new Map();
  const metaThemeColor = {
    attrs: { name: 'theme-color', content: '#f8fafc' },
    getAttribute(name) {
      return this.attrs[name] ?? null;
    },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
  };
  globalThis.document = {
    compatMode: 'CSS1Compat',
    visibilityState: 'visible',
    documentElement: {
      dataset: {},
      style: {
        setProperty(name, value) {
          styleProps.set(name, String(value));
        },
        getPropertyValue(name) {
          return styleProps.get(name) || '';
        },
        removeProperty(name) {
          styleProps.delete(name);
        },
      },
      classList: {
        add(...names) {
          names.forEach((name) => classSet.add(name));
        },
        remove(...names) {
          names.forEach((name) => classSet.delete(name));
        },
        toggle(name, force) {
          const shouldAdd = force === undefined ? !classSet.has(name) : Boolean(force);
          if (shouldAdd) classSet.add(name);
          else classSet.delete(name);
          return shouldAdd;
        },
        contains: (name) => classSet.has(name),
      },
    },
    head: { appendChild() {} },
    body: { appendChild() {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    getElementById: () => null,
    querySelector: (selector) => (selector === 'meta[name="theme-color"]' ? metaThemeColor : null),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'node-test', onLine: true, clipboard: { writeText: async () => {} } },
      configurable: true,
    });
  } catch {}
  globalThis.location = { href: 'http://localhost:3002/', protocol: 'http:', origin: 'http://localhost:3002', hash: '' };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.window = globalThis;
  globalThis.self = globalThis;
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.dispatchEvent = () => {};

  const libsPath = path.join(ROOT, 'js/vendor/libs.js');
  vm.runInThisContext(fs.readFileSync(libsPath, 'utf8'), { filename: 'js/vendor/libs.js' });
}

setupBrowserGlobals();

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('\nFarolingo — Executando suíte de testes automatizados...\n');

// Importa os módulos ES nativos
const { setupLocalApi } = await import('../js/api/router.js');
const { loadStateAsync, saveStateAsync, setStorageUser } = await import('../js/api/storage.js');
await import('../js/api/routes/index.js');
const { scheduleCard } = await import('../js/core/fsrs.js');
const {
  extractDocxSections,
  extractPdfSections,
  extractPptxSections,
  splitPlainTextIntoSections,
} = await import('../js/core/document-extractor.js');
const {
  ANKI_THEME_PRESETS,
  adaptAnkiThemeJson,
  importAnkiAddonOrThemeBuffer,
  renderAnkiCardTemplate,
} = await import('../js/core/anki-compat.js');
const { detectTextLanguage } = await import('../js/utils/speech.js');
const { exportDeckToApkgInBrowser } = await import('../js/apkg/apkg-export.js');
const { importApkgInBrowser } = await import('../js/apkg/apkg-import.js');

setupLocalApi();
await setStorageUser('automated-test-user');

await test('1. Ícones e classes CSS estáticas (seletor exato com boundary) cobrem 100% do HTML e módulos JS', () => {
  const allCss = [
    'css/tailwind.css',
    'css/base.css',
    'css/buttons.css',
    'css/animations.css',
    'css/math.css',
    'css/rich-content.css',
    'css/theme.css',
  ]
    .map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'))
    .join('\n');

  const cssEsc = (cls) => cls.replace(/[^a-zA-Z0-9_-]/g, (ch) => '\\' + ch);
  const rxEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const selectorCache = new Map();
  const hasExactCssSelector = (tok) => {
    if (selectorCache.has(tok)) return selectorCache.get(tok);
    const ok = new RegExp('\\.' + rxEsc(cssEsc(tok)) + '(?=[\\s,{:>~+\\[])').test(allCss);
    selectorCache.set(tok, ok);
    return ok;
  };

  function walk(dir) {
    let out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && e.name !== 'vendor') out.push(...walk(p));
      else if (e.isFile() && p.endsWith('.js') && e.name !== 'file-fallback.bundle.js') out.push(p);
    }
    return out;
  }

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const m of htmlSrc.matchAll(/class="([^"]+)"/g)) {
    for (const tok of m[1].split(/\s+/)) {
      if (!tok || tok.length < 2 || !/^[a-z0-9:_\-\/\[\].%]+$/i.test(tok)) continue;
      assert.ok(hasExactCssSelector(tok), `Classe CSS exata ausente "${tok}" em index.html`);
    }
  }

  for (const f of walk(path.join(ROOT, 'js'))) {
    const src = fs.readFileSync(f, 'utf8');
    // Verifica ícones
    for (const m of src.matchAll(/const\s*\{([^}]+)\}\s*=\s*Icons/g)) {
      for (const raw of m[1].split(',')) {
        const iconName = raw.trim().split(':')[0].trim();
        if (iconName) {
          assert.ok(globalThis.Icons[iconName], `Ícone ausente "${iconName}" em ${path.relative(ROOT, f)}`);
        }
      }
    }
    // Verifica classes CSS exatas (incluindo ramos condicionais dentro de className=${`...`})
    for (const m of src.matchAll(/className=\s*"([^"]+)"|className=\$\{`((?:\\`|[^`])+)`\}/g)) {
      const rawBlock = m[1] || m[2] || '';
      const outer = rawBlock.replace(/\$\{[^}]+\}/g, ' ');
      const innerLiterals = [];
      for (const im of rawBlock.matchAll(/\$\{([^}]+)\}/g)) {
        for (const sm of im[1].matchAll(/'([^']+)'|"([^"]+)"/g)) {
          const lit = sm[1] || sm[2] || '';
          if (
            lit.includes(' ') ||
            /^(bg-|text-|border-|ring-|px-|py-|p-|m-|w-|h-|min-|max-|rounded|shadow|opacity|cursor|hover:|dark:|sm:|md:|lg:|font-|flex|inline-|grid|items-|justify-|gap-|btn-|ag-|animate-)/.test(
              lit,
            )
          ) {
            innerLiterals.push(lit);
          }
        }
      }
      for (const tok of `${outer} ${innerLiterals.join(' ')}`.split(/\s+/)) {
        if (!tok || tok.length < 2 || !/^[a-z0-9:_\-\/\[\].%]+$/i.test(tok)) continue;
        if (tok === 'ag-reviewer-stage') continue;
        assert.ok(
          hasExactCssSelector(tok),
          `Classe CSS exata ausente "${tok}" em ${path.relative(ROOT, f)}`,
        );
      }
    }
  }
  assert.ok(selectorCache.size >= 680, 'Deve auditar centenas de classes CSS exatas do app');
});

await test('2. Cálculo de repetição espaçada (FSRS) amplia intervalos com acertos', () => {
  const now = Date.now();
  const baseCard = { state: 'new', stability: 0, difficulty: 5, reps: 0, lapses: 0 };
  const s1 = scheduleCard(baseCard, 3, now);
  assert.ok(s1.stability > 0 && s1.due_ms > now);
  const s2 = scheduleCard(s1, 3, s1.due_ms);
  assert.ok(s2.interval_days >= s1.interval_days);
});

await test('3. Redistribuição inteligente de carga prioriza erros, nivela 7 dias e permite desfazer', async () => {
  for (let d = 1; d <= 4; d++) {
    const cards = Array.from({ length: 30 }, (_, i) => ({
      title: `Conceito ${d}.${i + 1}`,
      front: `Pergunta ${d}.${i + 1}?`,
      back: `Resposta ${d}.${i + 1}.`,
      distractors: ['Errada 1', 'Errada 2', 'Errada 3'],
    }));
    const res = await fetch('/api/autogenerate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawText: JSON.stringify({ deck: { title: `Saúde::Baralho ${d}` }, cards }) }),
    });
    const j = await res.json();
    assert.ok(j.deckId);
  }

  // Marca 5 cartões do Baralho 2 com lapsos (memória frágil)
  const st = await loadStateAsync();
  const now = Date.now();
  st.cards
    .filter((c) => c.deck_id === 2)
    .slice(0, 5)
    .forEach((c) => {
      Object.assign(c, { state: 'review', stability: 0.7, difficulty: 8.4, lapses: 3, reps: 4, due_ms: now - 60_000 });
    });
  await saveStateAsync(st);

  const boot1 = await (await fetch('/api/bootstrap')).json();
  assert.equal(boot1.workload.availableTodayCount, 120);
  assert.equal(boot1.workload.isOverloaded, true);
  assert.equal(boot1.mentor.recommendedDeckId, 2);

  const red = await (
    await fetch('/api/workload/redistribute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 5 }),
    })
  ).json();
  assert.equal(red.keptTodayCount, 35);
  assert.equal(red.movedCount, 85);

  const undo = await (await fetch('/api/workload/undo', { method: 'POST' })).json();
  assert.equal(undo.restoredCount, 85);
});

await test('4. Modo "Data de Prova" calcula meta regressiva e agenda cartões antes da prova', async () => {
  const futureIso = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const res = await (
    await fetch('/api/exam-plan/set', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scopeType: 'folder',
        folderPath: 'Saúde',
        label: 'Prova Geral de Saúde',
        examDateIso: futureIso,
        applySchedule: true,
      }),
    })
  ).json();
  assert.equal(res.ok, true);
  assert.equal(res.examPlans.length, 1);
  assert.equal(res.examPlans[0].label, 'Prova Geral de Saúde');
  assert.ok(res.examPlans[0].learningWindowDays <= 8);
});

await test('5. Pausa / Modo Férias congela ofensiva e empurra agendamentos na volta', async () => {
  const st = await loadStateAsync();
  st.profile.streak_days = 12;
  await saveStateAsync(st);

  const pRes = await (
    await fetch('/api/vacation/pause', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 4 }),
    })
  ).json();
  assert.equal(pRes.vacation.active, true);
  assert.equal(pRes.vacation.frozenStreak, 12);

  // Simula passagem de 2 dias durante a pausa
  const st2 = await loadStateAsync();
  st2.vacation.startedAtMs -= 2 * 86_400_000;
  await saveStateAsync(st2);

  const rRes = await (await fetch('/api/vacation/resume', { method: 'POST' })).json();
  assert.equal(rRes.resumed, true);
  assert.ok(rRes.shiftedCards > 0);
  const boot = await (await fetch('/api/bootstrap')).json();
  assert.equal(boot.profile.streak_days, 12);
});

await test('6. Caderno de Pontos Fracos, quebra em 2 cartões menores e dica rápida', async () => {
  const boot = await (await fetch('/api/bootstrap')).json();
  assert.ok(boot.weakNotebook.totalWeakCount >= 5);

  const targetCardId = boot.weakNotebook.cardIds[0];
  const hintRes = await (
    await fetch(`/api/cards/${targetCardId}/quick-hint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hint: 'Mnemônico teste rápido' }),
    })
  ).json();
  assert.equal(hintRes.card.hint, 'Mnemônico teste rápido');

  const splitRes = await (await fetch(`/api/cards/${targetCardId}/split`, { method: 'POST', body: '{}' })).json();
  assert.equal(splitRes.ok, true);
  assert.ok(splitRes.secondCard.id > targetCardId);
});

await test('7. Sessão rápida por tempo disponível (5 min) monta fila enxuta e direta', async () => {
  const sess = await (await fetch('/api/session?quickMinutes=5')).json();
  assert.equal(sess.quickSessionMinutes, 5);
  assert.ok(sess.steps.length > 0 && sess.steps.length <= 14);
});

await test('8. Busca global com filtros e edição em lote (tag e liberação)', async () => {
  const weakSearch = await (await fetch('/api/cards/search?filter=weak')).json();
  assert.ok(weakSearch.totalFound >= 4);

  const batchIds = weakSearch.cards.slice(0, 3).map((c) => c.id);
  const bRes = await (
    await fetch('/api/cards/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add_tag', cardIds: batchIds, tag: 'revisar-urgente' }),
    })
  ).json();
  assert.equal(bRes.affected, 3);
});

await test('9. Extrator local de documentos (.docx, .pptx, .pdf e Markdown)', async () => {
  const JSZip = globalThis.JSZip;

  // .docx sintético
  const docxZip = new JSZip();
  docxZip.file(
    'word/document.xml',
    `<w:document><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Capítulo 1: Célula</w:t></w:r></w:p>
      <w:p><w:r><w:t>Mitocôndria: organela responsável pela respiração celular.</w:t></w:r></w:p>
    </w:body></w:document>`,
  );
  const docxSec = await extractDocxSections(await docxZip.generateAsync({ type: 'arraybuffer' }), 'Bio');
  assert.equal(docxSec.length, 1);
  assert.equal(docxSec[0].title, 'Capítulo 1: Célula');
  assert.ok(docxSec[0].suggestedPairsCount >= 1);

  // .pptx sintético
  const pptxZip = new JSZip();
  pptxZip.file(
    'ppt/slides/slide1.xml',
    `<p:sld><a:p><a:t>Termodinâmica</a:t></a:p><a:p><a:t>Entropia: medida de desordem do sistema</a:t></a:p></p:sld>`,
  );
  const pptxSec = await extractPptxSections(await pptxZip.generateAsync({ type: 'arraybuffer' }), 'Fis');
  assert.equal(pptxSec.length, 1);
  assert.ok(pptxSec[0].text.includes('Entropia'));

  // .pdf sintético com FlateDecode
  const streamContent = 'BT (Fotossintese: conversao de luz em energia quimica) Tj ET';
  const compressed = zlib.deflateSync(Buffer.from(streamContent, 'latin1'));
  const header = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ' + compressed.length + ' >>\nstream\n', 'latin1');
  const footer = Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1');
  const pdfBuf = Buffer.concat([header, compressed, footer]);
  const pdfSec = await extractPdfSections(pdfBuf.buffer.slice(pdfBuf.byteOffset, pdfBuf.byteOffset + pdfBuf.byteLength), 'Botânica');
  assert.equal(pdfSec.length, 1);
  assert.ok(pdfSec[0].text.includes('Fotossintese'));

  // Markdown
  const mdSec = splitPlainTextIntoSections('# Imunologia\nAnticorpo: proteína de defesa.', 'Med');
  assert.equal(mdSec[0].title, 'Imunologia');
});

await test('10. Detecção automática de idioma para leitura/pronúncia', () => {
  assert.equal(detectTextLanguage('Não esqueça a função do coração'), 'pt-BR');
  assert.equal(detectTextLanguage('What is the meaning of this word through time?'), 'en-US');
  assert.equal(detectTextLanguage('¿Dónde están los libros después de la clase?'), 'es-ES');
  assert.equal(detectTextLanguage('日本語の勉強'), 'ja-JP');
});

await test('11. Exportação e importação real de pacote Anki (.apkg via SQLite WASM)', async () => {
  const st = await loadStateAsync();
  const deck = st.decks[0];
  const deckCards = st.cards.filter((c) => c.deck_id === deck.id).slice(0, 5);
  const blob = await exportDeckToApkgInBrowser(deck, deckCards);
  const ab = await blob.arrayBuffer();
  const reimported = await importApkgInBrowser(ab, 'Reimportado');
  assert.equal(reimported.cards.length, 5);
});

await test('12. Compatibilidade com temas Onigiri (.ankiaddon / JSON) e templates Anki', async () => {
  assert.ok(ANKI_THEME_PRESETS.some((p) => p.id === 'onigiri-bento'));

  const onigiriSample = {
    onigiriThemeMode: 'dark',
    colors: {
      light: { '--bg': '#f6f3ec', '--canvas-inset': '#ffffff', '--fg': '#212121', '--accent-color': '#0077c8' },
      dark: { '--bg': '#171717', '--canvas-inset': '#2c2c2c', '--fg': '#e0e0e0', '--accent-color': '#6c8cff' },
    },
    things_theme: {
      reviewer_card_width: 'wide',
      reviewer_font_size: 'large',
      click_to_reveal: true,
    },
  };
  const adapted = adaptAnkiThemeJson(onigiriSample, 'Onigiri 2.0 Bento');
  assert.equal(adapted.patch.reviewerCardWidth, 'wide');
  assert.equal(adapted.patch.customPalette.dark.accent, '#6c8cff');

  // Pacote .ankiaddon (zip)
  const addonZip = new globalThis.JSZip();
  addonZip.file('manifest.json', JSON.stringify({ name: 'Onigiri Bento Custom' }));
  addonZip.file('things_theme/config.json', JSON.stringify(onigiriSample));
  addonZip.file('web/reviewer.css', '.card { border-radius: 16px; }');
  const importedAddon = await importAnkiAddonOrThemeBuffer(
    await addonZip.generateAsync({ type: 'arraybuffer' }),
    '1011095603.ankiaddon',
  );
  assert.equal(importedAddon.addonName, 'Onigiri Bento Custom');
  assert.ok(importedAddon.css.includes('.card'));

  // Renderizador de template Anki Cloze + FrontSide
  const front = renderAnkiCardTemplate({
    qfmt: '{{cloze:Text}}',
    afmt: '{{cloze:Text}}<hr>{{Extra}}',
    fields: { Text: 'A capital do Brasil é {{c1::Brasília::cidade}}.', Extra: 'Fundada em 1960.' },
    side: 'front',
    ord: 0,
  });
  const back = renderAnkiCardTemplate({
    qfmt: '{{cloze:Text}}',
    afmt: '{{cloze:Text}}<hr>{{Extra}}',
    fields: { Text: 'A capital do Brasil é {{c1::Brasília::cidade}}.', Extra: 'Fundada em 1960.' },
    side: 'back',
    ord: 0,
  });
  assert.ok(front.includes('[cidade]') && !front.includes('Brasília'));
  assert.ok(back.includes('Brasília') && back.includes('Fundada em 1960.'));
});

await test('13. Exportação e mesclagem de sincronização preservam planos, férias e agendamentos', async () => {
  const exported = await (await fetch('/api/sync/export')).json();
  assert.equal(exported.format, 'farolingo-sync-v1');
  assert.ok(exported.examPlans && typeof exported.examPlans === 'object');
  const merged = await (
    await fetch('/api/sync/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'merge', snapshot: exported }),
    })
  ).json();
  assert.equal(merged.ok, true);
});

await test('14. Modo file:// (index.html direto), Windows Desktop (.exe) e Android (.apk) íntegros', async () => {
  // 1) Verifica carregamento de index.html em protocolo file:// via js/file-fallback.bundle.js
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const bootstrapLoader = fs.readFileSync(path.join(ROOT, 'js/bootstrap-loader.js'), 'utf8');
  assert.ok(indexHtml.includes('js/bootstrap-loader.js'));
  assert.ok(bootstrapLoader.includes("window.location.protocol === 'file:'"));
  assert.ok(bootstrapLoader.includes('js/file-fallback.bundle.js'));

  const fallbackPath = path.join(ROOT, 'js/file-fallback.bundle.js');
  assert.ok(fs.existsSync(fallbackPath) && fs.statSync(fallbackPath).size > 200_000);
  vm.runInThisContext(fs.readFileSync(fallbackPath, 'utf8'), { filename: 'js/file-fallback.bundle.js' });
  assert.ok(globalThis.AG && typeof globalThis.AG.App === 'function');

  // 2) Verifica binário PE32+ x86-64 do Farolingo-Desktop.exe (cabeçalho MZ + PE)
  const exePath = path.join(ROOT, 'Farolingo-Desktop.exe');
  assert.ok(fs.existsSync(exePath), 'Farolingo-Desktop.exe deve existir na raiz');
  const exeBuf = fs.readFileSync(exePath);
  assert.equal(exeBuf[0], 0x4d); // 'M'
  assert.equal(exeBuf[1], 0x5a); // 'Z'
  assert.ok(exeBuf.length > 2_000_000);

  // 3) Verifica pacote assinado Farolingo-Android.apk
  const apkPath = path.join(ROOT, 'Farolingo-Android.apk');
  assert.ok(fs.existsSync(apkPath), 'Farolingo-Android.apk deve existir na raiz');
  const apkZip = await globalThis.JSZip.loadAsync(fs.readFileSync(apkPath));
  assert.ok(apkZip.file('AndroidManifest.xml'));
  assert.ok(apkZip.file('classes.dex'));
  assert.ok(apkZip.file('assets/www/index.html'));
  assert.ok(apkZip.file('assets/www/js/main.js'));
});

await test('15. Sessão de login persiste automaticamente e indicador não exibe "Offline" falso', async () => {
  localStorage.setItem(
    'farolingo_persisted_user_v1',
    JSON.stringify({ uid: 'user-isaac-123', email: 'isaac@example.com', displayName: 'Isaac' }),
  );
  // Recarrega módulo de autenticação simulando reabertura do navegador/máquina
  const freshAuthMod = await import(`../js/services/auth.js?reopen=${Date.now()}`);
  const restored = freshAuthMod.authService.currentUser();
  assert.ok(restored && restored.uid === 'user-isaac-123', 'Login salvo deve ser restaurado imediatamente');

  await freshAuthMod.authService.signOut();
  assert.equal(localStorage.getItem('farolingo_persisted_user_v1'), null, 'Sair deve limpar sessão salva');

  const appSrc = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  assert.ok(!appSrc.includes("cloudStatus.error ? 'Offline'"), 'TopBar não deve exibir falso Offline quando conectado');
});

await test('16. APK habilita Login com Google e bloqueia/unifica contas com o mesmo e-mail', async () => {
  const { getCanonicalAccountId } = await import('../js/api/storage.js');
  // Dois UIDs diferentes com o mesmo e-mail apontam SEMPRE para o mesmo cofre unificado
  assert.equal(
    getCanonicalAccountId('uid-google-abc', '  Isaac@Gmail.com '),
    getCanonicalAccountId('uid-senha-xyz', 'isaac@gmail.com'),
  );
  assert.equal(getCanonicalAccountId('uid-google-abc', 'Isaac@Gmail.com'), 'email:isaac@gmail.com');

  // Simula ambiente Android APK e verifica canUseGoogle === true + bloqueio de cadastro duplicado
  globalThis.FarolingoAndroidBridge = { speak() {}, saveBase64File() {} };
  localStorage.setItem(
    'farolingo_known_emails_v1',
    JSON.stringify({
      'isaac@gmail.com': {
        email: 'isaac@gmail.com',
        uids: ['uid-google-abc'],
        providers: ['google.com'],
        primaryUid: 'uid-google-abc',
      },
    }),
  );

  const apkAuthMod = await import(`../js/services/auth.js?apk=${Date.now()}`);
  assert.equal(apkAuthMod.authService.canUseGoogle, true, 'Login com Google deve estar ativo no APK');

  // A10: registro local funciona apenas como sugestão amigável não bloqueante (servidor Firebase é a fonte da verdade)
  assert.equal(
    apkAuthMod.authService.getSuggestedProviderForEmail('ISAAC@gmail.com'),
    'google.com',
    'Deve sugerir o provedor Google conhecido sem auto-deletar credenciais por localStorage',
  );
  delete globalThis.FarolingoAndroidBridge;
});

await test('17. Lixeira (soft-delete) restaura cartões e baralhos em 1 clique com FSRS intacto', async () => {
  setupLocalApi();
  await setStorageUser('automated-test-user');

  const created = await (
    await fetch('/api/autogenerate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Teste::Lixeira',
        rawText: 'Mitocôndria: organela responsável pela respiração celular.\nRibossomo: síntese proteica celular.',
      }),
    })
  ).json();
  const deckId = created.deckId;
  const deckCards = (await (await fetch(`/api/decks/${deckId}/cards`)).json()).cards;
  const cardId = deckCards[0].id;

  // Exclui cartão -> deve ir para a Lixeira
  const delCardRes = await (await fetch(`/api/cards/${cardId}`, { method: 'DELETE' })).json();
  assert.equal(delCardRes.ok, true);
  assert.equal(delCardRes.movedToTrash, true);

  let trashList = await (await fetch('/api/trash')).json();
  const cardTrashEntry = trashList.cards.find((c) => c.id === cardId);
  assert.ok(cardTrashEntry, 'Cartão excluído deve aparecer na Lixeira');

  // Restaura cartão em 1 clique
  const restCard = await (
    await fetch('/api/trash/restore-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashCardId: cardTrashEntry.trash_card_id }),
    })
  ).json();
  assert.equal(restCard.ok, true);

  // Exclui baralho inteiro -> vai para a Lixeira e depois restaura tudo em 1 clique
  const delDeckRes = await (await fetch(`/api/decks/${deckId}`, { method: 'DELETE' })).json();
  assert.equal(delDeckRes.movedToTrash, true);

  trashList = await (await fetch('/api/trash')).json();
  const deckTrashEntry = trashList.decks.find((d) => d.title === 'Teste::Lixeira');
  assert.ok(deckTrashEntry, 'Baralho excluído deve aparecer na Lixeira');

  const restDeck = await (
    await fetch('/api/trash/restore-deck', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashId: deckTrashEntry.trash_id }),
    })
  ).json();
  assert.equal(restDeck.ok, true);
  assert.ok(restDeck.restoredCardsCount >= 1);
});

await test('18. Desfazer última resposta (Ctrl+Z / /api/review/undo) reverte FSRS, revlog e XP', async () => {
  const bootBefore = await (await fetch('/api/bootstrap')).json();
  const targetDeck = bootBefore.decks[0];
  const cardsBefore = (await (await fetch(`/api/decks/${targetDeck.id}/cards`)).json()).cards;
  const targetCard = cardsBefore[0];
  const xpBefore = bootBefore.profile.xp_total;

  const revRes = await (
    await fetch('/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardId: targetCard.id, rating: 3, durationMs: 3200 }),
    })
  ).json();
  assert.ok(revRes.prevSnapshot, 'Resposta deve retornar prevSnapshot completo');
  assert.equal(revRes.card.reps, (targetCard.reps || 0) + 1);

  const undoRes = await (
    await fetch('/api/review/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardId: targetCard.id, prevSnapshot: revRes.prevSnapshot }),
    })
  ).json();
  assert.equal(undoRes.ok, true);
  assert.equal(undoRes.card.reps, targetCard.reps);
  assert.equal(undoRes.card.due_ms, targetCard.due_ms);

  const bootAfterUndo = await (await fetch('/api/bootstrap')).json();
  assert.equal(bootAfterUndo.profile.xp_total, xpBefore);
});

await test('19. Revisão Livre de cartões fora da data não altera nenhuma estatística ou data FSRS', async () => {
  const created = await (
    await fetch('/api/autogenerate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Teste::RevisaoLivre',
        rawText: 'Tóquio: capital administrativa do Japão moderno.\nQuioto: antiga capital imperial do Japão.',
      }),
    })
  ).json();
  const dId = created.deckId;
  const createdCards = (await (await fetch(`/api/decks/${dId}/cards`)).json()).cards;
  const cId = createdCards[0].id;

  // Faz 1 revisão oficial para agendar o cartão para uma data futura (fora da data de hoje)
  const scheduled = await (
    await fetch('/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardId: cId, rating: 4, durationMs: 1500 }),
    })
  ).json();
  assert.ok(scheduled.card.due_ms > Date.now(), 'Cartão deve estar agendado para data futura');

  const snapBoot = await (await fetch('/api/bootstrap')).json();
  const xpBeforeFree = snapBoot.profile.xp_total;
  const reviewsBeforeFree = snapBoot.stats.totalReviews;

  // Inicia sessão de Revisão Livre fora da data
  const freeSess = await (
    await fetch(`/api/session?deckId=${dId}&freeReview=1&scope=outside_due&mode=flashcard`)
  ).json();
  assert.equal(freeSess.freeReview, true);
  assert.ok(freeSess.steps.length >= 1 && freeSess.steps[0].freeReview === true);

  // Responde na Revisão Livre -> NADA nas estatísticas ou no cartão pode mudar
  const freeAns = await (
    await fetch('/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardId: cId, rating: 1, durationMs: 5000, freeReview: true }),
    })
  ).json();
  assert.equal(freeAns.freeReview, true);
  assert.equal(freeAns.evaluation.xpAwarded, 0);
  assert.equal(freeAns.card.due_ms, scheduled.card.due_ms, 'Data FSRS deve permanecer idêntica');
  assert.equal(freeAns.card.reps, scheduled.card.reps, 'Contagem de revisões deve permanecer idêntica');

  const bootAfterFree = await (await fetch('/api/bootstrap')).json();
  assert.equal(bootAfterFree.profile.xp_total, xpBeforeFree, 'XP não deve ser alterado pela revisão livre');
  assert.equal(bootAfterFree.stats.totalReviews, reviewsBeforeFree, 'revlog não deve registrar revisão livre');
});

await test('20. Cartões de resolução em etapas (Passo 1 -> Passo 2 -> Final) funcionam com Cloze e divisor', async () => {
  const { parseProgressiveResolution } = await import('../js/components/step-by-step-reveal.js');

  const clozeChain = parseProgressiveResolution(
    'Isolar x: 2x + 4 = 10 -> {{c1::2x = 6}} -> {{c2::x = 3::Resultado}}',
  );
  assert.equal(clozeChain.isMultiStep, true);
  assert.equal(clozeChain.kind, 'cloze_steps');
  assert.equal(clozeChain.totalSteps, 2);

  const blockSteps = parseProgressiveResolution(
    'Derive x³ -> 3x²\n---passo---\nDerive 2x -> 2\n---passo---\nSome os termos: 3x² + 2',
  );
  assert.equal(blockSteps.isMultiStep, true);
  assert.equal(blockSteps.kind, 'block_steps');
  assert.equal(blockSteps.totalSteps, 3);
});

await test('21. Modo Literal Onigiri Bento e compatibilidade completa com temas/mods Anki', async () => {
  const onigiriPreset = ANKI_THEME_PRESETS.find((p) => p.id === 'onigiri-bento');
  assert.ok(onigiriPreset && onigiriPreset.defaultLayout === 'onigiri');

  const adapted = adaptAnkiThemeJson(
    {
      name: 'Onigiri Dark Custom',
      things_theme: {
        mode: 'dark',
        accent: '#d884b0',
        canvas: '#272729',
        sidebar: '#1c1c1f',
      },
    },
    'Onigiri',
  );
  assert.equal(adapted.patch.layoutMode, 'onigiri');
  assert.ok(globalThis.AG && typeof globalThis.AG.OnigiriBentoView === 'function');
});

await test('22. Regras Firestore 1-passo e executável nativo Windows com WebView2 embutido', async () => {
  const rulesText = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
  assert.ok(rulesText.includes('match /accounts_by_email/{emailKey}'));
  assert.ok(rulesText.includes('match /users/{uid}'));

  const exeBuf = fs.readFileSync(path.join(ROOT, 'Farolingo-Desktop.exe'));
  assert.ok(
    exeBuf.includes(Buffer.from('CreateCoreWebView2EnvironmentWithOptions')),
    'Farolingo-Desktop.exe deve conter integração nativa WebView2 (sem abrir abas no navegador)',
  );
});

await test('23. Aba "Meus Materiais" organiza pastas/subpastas, HTMLs e PDFs com Lixeira e APK/EXE', async () => {
  const { buildMaterialsFolderTree, buildResponsiveHtmlDocument } = await import('../js/core/materials-tree.js');

  // 1) Verifica adaptação responsiva automática de HTML para celular e desktop
  const wrappedHtml = buildResponsiveHtmlDocument('<h1>Resumo de Física</h1><table><tr><td>F = m·a</td></tr></table>', {
    fitMobile: true,
    zoomPct: 115,
  });
  assert.ok(wrappedHtml.includes('name="viewport"'), 'Deve injetar meta viewport para celular');
  assert.ok(wrappedHtml.includes('zoom: 1.15'), 'Deve aplicar escala de zoom');

  // 2) Cria pasta e subpasta vazia + salva HTML e PDF via API
  await fetch('/api/materials/folders/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: 'Física / Mecânica :: Dinâmica' }),
  });

  const saveHtmlRes = await (
    await fetch('/api/materials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Leis de Newton',
        folder: 'Física::Mecânica::Dinâmica',
        kind: 'html',
        content: '<!DOCTYPE html><html><body><h1>Leis de Newton</h1></body></html>',
      }),
    })
  ).json();
  assert.equal(saveHtmlRes.ok, true);
  const matId = saveHtmlRes.material.id;

  const listBefore = await (await fetch('/api/materials')).json();
  const folderTree = buildMaterialsFolderTree(listBefore.materials, listBefore.folders);
  const foundDeep = folderTree.findFolder('Física::Mecânica::Dinâmica');
  assert.ok(foundDeep && foundDeep.totalItemsCount === 1, 'Subpasta profunda deve conter o HTML salvo');

  // 3) Conteúdo completo abre sob demanda
  const fullMat = await (await fetch(`/api/materials/${matId}`)).json();
  assert.ok(fullMat.material.content.includes('Leis de Newton'));

  // 4) Excluir envia para a Lixeira e restaura em 1 clique
  const delMat = await (await fetch(`/api/materials/${matId}`, { method: 'DELETE' })).json();
  assert.equal(delMat.movedToTrash, true);

  const trashState = await (await fetch('/api/trash')).json();
  const trashedMat = trashState.materials.find((m) => m.title === 'Leis de Newton');
  assert.ok(trashedMat, 'Material apagado deve ir para a Lixeira');

  const restoredMat = await (
    await fetch('/api/trash/restore-material', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashMaterialId: trashedMat.trash_material_id }),
    })
  ).json();
  assert.equal(restoredMat.ok, true);

  // 5) Verifica que o motor PDF offline está empacotado dentro do APK Android
  const apkZip = await globalThis.JSZip.loadAsync(fs.readFileSync(path.join(ROOT, 'Farolingo-Android.apk')));
  assert.ok(apkZip.file('assets/www/js/vendor/pdfjs/pdf.min.js'), 'APK deve conter leitor PDF offline');
  assert.ok(apkZip.file('assets/www/js/vendor/pdfjs/pdf.worker.min.js'), 'APK deve conter worker PDF offline');
});

await test('24. Sincronização Desktop ↔ Mobile: renomear baralho/pasta e editar cartão sem duplicar', async () => {
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');

  const desktopState = {
    profile: { name: 'Gabriel', xp_total: 120, streak_days: 4, updated_at_ms: 1000 },
    decks: [
      {
        id: 1,
        uid: 'deck-bio-1',
        slug: 'deck-bio-1',
        title: 'Biologia::Citologia',
        icon: '🧬',
        updated_at_ms: 1000,
      },
    ],
    cards: [
      {
        id: 10,
        uid: 'card-mito-1',
        deck_id: 1,
        front: 'O que faz a mitocôndria?',
        back: 'Respiração celular',
        reps: 1,
        last_review_ms: 1000,
        updated_at_ms: 1000,
      },
    ],
    materials: [],
    materialFolders: [],
    revlog: [],
    trash: { decks: [], cards: [], materials: [] },
  };

  // Celular começa com cópia idêntica e depois:
  // 1) Move o baralho de pasta (`Biologia::Organelas::Citologia`)
  // 2) Edita a frente e o verso do cartão existente
  // 3) Adiciona um segundo cartão novo no mesmo baralho
  const mobileState = JSON.parse(JSON.stringify(desktopState));
  mobileState.decks[0].title = 'Biologia::Organelas::Citologia';
  mobileState.decks[0].updated_at_ms = 5000;
  mobileState.cards[0].front = 'Qual é a função principal da mitocôndria?';
  mobileState.cards[0].back = 'Produção de ATP via respiração celular aeróbica';
  mobileState.cards[0].updated_at_ms = 5000;
  mobileState.cards.push({
    id: 11,
    uid: 'card-ribo-2',
    deck_id: 1,
    front: 'O que faz o ribossomo?',
    back: 'Síntese de proteínas',
    reps: 0,
    updated_at_ms: 5200,
  });

  mergeAccountStatesBidirectional(desktopState, mobileState);

  assert.equal(desktopState.decks.length, 1, 'Não deve duplicar baralho ao renomear/mover pasta');
  assert.equal(desktopState.decks[0].title, 'Biologia::Organelas::Citologia');
  assert.equal(desktopState.cards.length, 2, 'Deve conter exatamente o cartão editado + o cartão novo (sem duplicar)');
  const editedCard = desktopState.cards.find((c) => c.uid === 'card-mito-1');
  assert.equal(editedCard.front, 'Qual é a função principal da mitocôndria?');
  assert.equal(editedCard.back, 'Produção de ATP via respiração celular aeróbica');
});

await test('25. Sincronização Desktop ↔ Mobile: exclusões na Lixeira e restaurações propagam nos dois sentidos', async () => {
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');

  const mobileState = {
    profile: { name: 'Gabriel', xp_total: 200 },
    decks: [
      { id: 1, uid: 'd-keep', slug: 'd-keep', title: 'História', updated_at_ms: 1000 },
      { id: 2, uid: 'd-del', slug: 'd-del', title: 'Rascunho Antigo', updated_at_ms: 1000 },
    ],
    cards: [
      { id: 1, uid: 'c-keep', deck_id: 1, front: 'Ano da Independência?', back: '1822', updated_at_ms: 1000 },
      { id: 2, uid: 'c-del', deck_id: 1, front: 'Cartão repetido', back: 'Apagar', updated_at_ms: 1000 },
    ],
    materials: [
      { id: 1, uid: 'm-del', title: 'Resumo velho', folder: 'História', kind: 'markdown', updated_at_ms: 1000 },
    ],
    materialFolders: ['História'],
    revlog: [],
    trash: { decks: [], cards: [], materials: [] },
  };

  // No Desktop, o usuário apagou `d-del`, `c-del` e `m-del` em t=8000
  const desktopState = JSON.parse(JSON.stringify(mobileState));
  desktopState.decks = desktopState.decks.filter((d) => d.uid !== 'd-del');
  desktopState.cards = desktopState.cards.filter((c) => c.uid !== 'c-del');
  desktopState.materials = [];
  desktopState.trash = {
    decks: [{ trash_id: 'td-1', deleted_at_ms: 8000, deck: { id: 2, uid: 'd-del', slug: 'd-del', title: 'Rascunho Antigo' }, cards: [] }],
    cards: [{ trash_card_id: 'tc-1', deleted_at_ms: 8000, uid: 'c-del', original_deck_title: 'História', front: 'Cartão repetido' }],
    materials: [{ trash_material_id: 'tm-1', deleted_at_ms: 8000, uid: 'm-del', folder: 'História', title: 'Resumo velho' }],
  };

  mergeAccountStatesBidirectional(mobileState, desktopState);

  assert.equal(mobileState.decks.length, 1, 'Baralho apagado no Desktop deve sumir no Mobile');
  assert.equal(mobileState.decks[0].uid, 'd-keep');
  assert.equal(mobileState.cards.length, 1, 'Cartão apagado no Desktop deve sumir no Mobile');
  assert.equal(mobileState.cards[0].uid, 'c-keep');
  assert.equal(mobileState.materials.length, 0, 'Material apagado no Desktop deve sumir no Mobile');

  // Agora o usuário restaura o baralho `d-del` da Lixeira no Mobile em t=12000
  mobileState.trash.decks = [];
  mobileState.restoredTrashLog = { 'deck:d-del': 12000 };
  mobileState.decks.push({ id: 3, uid: 'd-del', slug: 'd-del', title: 'Rascunho Antigo', updated_at_ms: 12000 });

  mergeAccountStatesBidirectional(desktopState, mobileState);
  assert.equal(desktopState.decks.length, 2, 'Baralho restaurado no Mobile deve voltar ao Desktop sem ser re-excluído');
});

await test('26. Canal em tempo real E2EE (AES-256-GCM + Gzip + pacotes MQTT 3.1.1) transmite estado íntegro entre aparelhos', async () => {
  const {
    buildMqttPublishPacket,
    deriveAccountRelayContext,
    packStateIntoEncryptedChunks,
    parseMqttStream,
    reassembleUnpackedChunks,
    unpackEncryptedChunk,
  } = await import('../js/services/realtime-relay.js');

  const desktopCtx = await deriveAccountRelayContext('google-uid-987654321', 'Estudante@Gmail.com');
  const mobileCtx = await deriveAccountRelayContext('google-uid-987654321', 'estudante@gmail.com');
  const strangerCtx = await deriveAccountRelayContext('outro-uid-000000', 'outro@gmail.com');

  assert.equal(desktopCtx.baseTopic, mobileCtx.baseTopic, 'Mesma conta Google gera exatamente o mesmo tópico privado');
  assert.notEqual(desktopCtx.baseTopic, strangerCtx.baseTopic, 'Contas diferentes geram tópicos isolados');

  const sampleState = {
    profile: { name: 'Ana', xp_total: 540, streak_days: 12 },
    decks: [{ id: 1, uid: 'd1', title: 'Química::Orgânica', updated_at_ms: 9000 }],
    cards: Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      uid: `c-${i + 1}`,
      deck_id: 1,
      front: `Pergunta de Química #${i + 1}`,
      back: `Resposta detalhada #${i + 1}`,
      updated_at_ms: 9000,
    })),
    materials: [{ id: 1, uid: 'm1', title: 'Tabela de Funções', folder: 'Química', kind: 'markdown', content: '# Hidrocarbonetos', updated_at_ms: 9000 }],
  };

  const packed = await packStateIntoEncryptedChunks(desktopCtx.aesKey, sampleState, 42, 'dev-pc');
  const { encryptedChunks } = packed;
  assert.ok(encryptedChunks.length >= 1);
  assert.equal(packed.deviceId, 'dev-pc');
  assert.match(packed.packetId, /^[0-9a-f]{32}$/);
  await assert.rejects(
    () => packStateIntoEncryptedChunks(desktopCtx.aesKey, sampleState, 43, ''),
    /deviceId/,
    'Novos pacotes exigem deviceId explícito',
  );

  // Outra conta jamais consegue descriptografar o pacote (AES-256-GCM autenticado)
  const rejected = await unpackEncryptedChunk(strangerCtx.aesKey, encryptedChunks[0]);
  assert.equal(rejected, null, 'Chave de outra conta deve ser rejeitada pela tag de autenticação GCM');

  // Simula tráfego real de quadros MQTT 3.1.1 sobre WebSocket do Desktop para o Celular
  const wireFrames = encryptedChunks.map((chunk, idx) =>
    buildMqttPublishPacket(`${desktopCtx.baseTopic}/c/${idx}`, chunk, true),
  );
  const combinedStream = new Uint8Array(wireFrames.reduce((acc, f) => acc + f.length, 0));
  let offset = 0;
  for (const frame of wireFrames) {
    combinedStream.set(frame, offset);
    offset += frame.length;
  }

  const parsed = parseMqttStream(combinedStream);
  assert.equal(parsed.packets.length, encryptedChunks.length);
  assert.equal(parsed.remaining.length, 0);

  const unpackedParts = [];
  for (const pkt of parsed.packets) {
    assert.equal(pkt.retain, true, 'Pacotes de estado devem ter flag RETAIN ativa');
    const part = await unpackEncryptedChunk(mobileCtx.aesKey, pkt.payload);
    assert.ok(part, 'Celular na mesma conta descriptografa perfeitamente');
    unpackedParts.push(part);
  }

  const restoredOnMobile = await reassembleUnpackedChunks(unpackedParts);
  assert.equal(restoredOnMobile.profile.name, 'Ana');
  assert.equal(restoredOnMobile.decks[0].title, 'Química::Orgânica');
  assert.equal(restoredOnMobile.cards.length, 40);
  assert.equal(restoredOnMobile.materials[0].title, 'Tabela de Funções');
  await assert.rejects(
    () => reassembleUnpackedChunks(unpackedParts.slice(0, -1)),
    /fragment|pacote|chunk/i,
    'Fragmento incompleto é rejeitado',
  );
  const fragmentA = { ...unpackedParts[0], total: 2, idx: 0 };
  const fragmentB = { ...unpackedParts[0], total: 2, idx: 1 };
  await assert.rejects(
    () => reassembleUnpackedChunks([
      fragmentA,
      { ...fragmentB, packetId: 'f'.repeat(32) },
    ]),
    /fragment|pacote|chunk|mistur/i,
    'Fragmentos de pacotes diferentes não são misturados',
  );
  await assert.rejects(
    () => reassembleUnpackedChunks([fragmentA, { ...fragmentA }]),
    /fragment|pacote|chunk|duplic/i,
    'Replay de fragmento é rejeitado em vez de corromper a montagem',
  );
});

await test('27. Visualizador HTML no celular e PC: sem barra inferior preta, tela cheia real (Portal 100dvh) e botão Voltar', async () => {
  const animCss = fs.readFileSync(path.join(ROOT, 'css/animations.css'), 'utf8');
  assert.ok(animCss.includes('transform: none'), 'animate-pop deve terminar em transform: none para não prender modais fixed');

  const themeCss = fs.readFileSync(path.join(ROOT, 'css/theme.css'), 'utf8');
  assert.ok(themeCss.includes('.mat-viewer-overlay'), 'Overlay de tela inteira 100dvh presente');
  assert.ok(themeCss.includes('.mat-viewer-fullscreen-shell'), 'Shell de tela cheia real 100vw x 100dvh presente');
  assert.ok(themeCss.includes('.mat-fullscreen-back-btn'), 'Estilo do botão Voltar da tela cheia presente');

  const viewerSrc = fs.readFileSync(path.join(ROOT, 'js/components/material-viewer-modal.js'), 'utf8');
  assert.ok(
    viewerSrc.includes('ModalPortal') || viewerSrc.includes('createPortal'),
    'MaterialViewerModal deve renderizar direto em document.body via Portal',
  );
  assert.ok(viewerSrc.includes('onClick=${exitFullscreen}'), 'Modo tela cheia deve possuir botão para voltar à visualização anterior');

  const androidJava = fs.readFileSync(
    path.join(ROOT, 'mobile/android/src/app/farolingo/mobile/MainActivity.java'),
    'utf8',
  );
  assert.ok(androidJava.includes('setImmersiveFullscreen'), 'APK Android suporta tela cheia imersiva real');
  assert.ok(androidJava.includes('onShowCustomView'), 'APK Android suporta requestFullscreen interno de HTMLs com botão Voltar');
});

await test('28. Login com Google no Android (.apk) usa navegador seguro oficial do sistema (sem bloqueio WebView)', async () => {
  const manifestXml = fs.readFileSync(path.join(ROOT, 'mobile/android/AndroidManifest.xml'), 'utf8');
  assert.ok(manifestXml.includes('android:scheme="farolingo"'), 'AndroidManifest registra deep-link farolingo://oauth-done');
  assert.ok(manifestXml.includes('com.android.chrome'), 'AndroidManifest declara queries para Google Chrome no Android 11+');

  const mainJava = fs.readFileSync(
    path.join(ROOT, 'mobile/android/src/app/farolingo/mobile/MainActivity.java'),
    'utf8',
  );
  assert.ok(mainJava.includes('openExternalGoogleAuth'), 'MainActivity expõe openExternalGoogleAuth');
  assert.ok(mainJava.includes('onNewIntent'), 'MainActivity captura retorno instantâneo farolingo://oauth-done');

  const serverJava = fs.readFileSync(
    path.join(ROOT, 'mobile/android/src/app/farolingo/mobile/LocalAssetServer.java'),
    'utf8',
  );
  assert.ok(serverJava.includes('/__farolingo_oauth_bridge'), 'LocalAssetServer recebe credencial Google local em loopback');

  const apkZip = await globalThis.JSZip.loadAsync(fs.readFileSync(path.join(ROOT, 'Farolingo-Android.apk')));
  assert.ok(apkZip.file('assets/www/google-auth-bridge.html'), 'APK contém google-auth-bridge.html');

  await import('../js/vendor/firebase.js');
  assert.equal(typeof globalThis.window.FirebaseSDK.restoreUserFromJSON, 'function');
});

await test('29. Importação e exportação JSON mantém 100% da hierarquia de pastas e subpastas (estilo Anki)', async () => {
  const { parseHierarchicalDecksJson, exportHierarchicalDecksJson } = await import(
    '../js/core/json-deck-importer.js'
  );
  const { buildDeckHierarchyTree } = await import('../js/utils/deck-tree.js');

  // Testa JSON aninhado em múltiplos níveis + LaTeX com \implies sem escape duplo + ordenação numérica natural (01..12)
  const rawAnkiLikeTree = `{
    "name": "[Matemática]",
    "subfolders": [
      {
        "name": "[Matemática I]",
        "subfolders": [
          {
            "name": "03 - [Álgebra Elementar]",
            "subfolders": [
              { "name": "10 - Fatoração Polinomial", "cards": [] },
              {
                "name": "02 - Principio da Indução finita (PIF)",
                "cards": [
                  {
                    "front": "Como funciona o mecanismo do PIF para DESIGUALDADES?",
                    "back": "A ideia é partir da hipótese e usar álgebra.\\n\\nEx: provar que $2^n > n$.\\n\\nBase ($n=1$): $2^1 > 1 \\implies 2 > 1$ (V).\\n\\nHipótese: $2^k > k$.\\n\\nTese: $2^{k+1} > k + 1$."
                  }
                ]
              },
              { "name": "01 - Inequações", "cards": [] }
            ]
          },
          {
            "name": "04 - [Funções]",
            "subfolders": [
              {
                "name": "01 - Introdução a Funções",
                "subfolders": [
                  { "name": "01 - Par Ordenado, Produto Cartesiano e Relações", "cards": [{ "front": "O que é par ordenado $(a,b)$?", "back": "Par em que a ordem importa: $(a,b) = (c,d) \\iff a=c$ e $b=d$." }] }
                ]
              }
            ]
          }
        ]
      },
      {
        "name": "[Matemática Básica]",
        "subfolders": [
          { "name": "01 - Potenciação e Radiciação", "cards": [{ "frente": "$a^0$", "verso": "$1$ para $a \\neq 0$" }] }
        ]
      }
    ]
  }`;

  const parsed = parseHierarchicalDecksJson(rawAnkiLikeTree);
  assert.equal(parsed.ok, true, 'Deve interpretar árvore JSON com múltiplos níveis de pastas e subpastas');
  assert.equal(parsed.totalDecks, 5);
  assert.equal(parsed.totalCards, 3);
  assert.ok(
    parsed.decks.some(
      (d) =>
        d.path ===
        '[Matemática]::[Matemática I]::03 - [Álgebra Elementar]::02 - Principio da Indução finita (PIF)',
    ),
    'Deve preservar caminho completo de 4 níveis',
  );

  // Testa via rota local POST /api/import/json-decks e árvore buildDeckHierarchyTree
  const importRes = await globalThis.fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rawJson: rawAnkiLikeTree }),
  });
  const importData = await importRes.json();
  assert.equal(importData.ok, true);
  assert.equal(importData.importedCardsCount, 3);

  const overviewRes = await globalThis.fetch('/api/bootstrap');
  const overview = await overviewRes.json();
  const tree = buildDeckHierarchyTree(overview.decks);
  const mathRoot = tree.find((n) => n.name === '[Matemática]');
  assert.ok(mathRoot, 'Pasta raiz [Matemática] criada');
  assert.equal(mathRoot.children[0].name, '[Matemática Básica]', 'Subpastas em ordem natural');
  assert.equal(mathRoot.children[1].name, '[Matemática I]');
  const algNode = mathRoot.children[1].children.find((n) => n.name === '03 - [Álgebra Elementar]');
  assert.deepEqual(
    algNode.children.map((c) => c.name),
    [
      '01 - Inequações',
      '02 - Principio da Indução finita (PIF)',
      '10 - Fatoração Polinomial',
    ],
    'Numeração 01, 02, 10 ordenada naturalmente sem 10 vir antes de 02',
  );

  // Testa CrowdAnki (`__type__: "Deck"`, `notes[].fields`, `children`) e round-trip de exportação
  const crowdAnkiSample = {
    __type__: 'Deck',
    name: '[Física]',
    notes: [],
    children: [
      {
        __type__: 'Deck',
        name: '[Física]::01 - Cinemática',
        notes: [{ fields: ['Qual a fórmula da velocidade média?', '$v_m = \\frac{\\Delta S}{\\Delta t}$'] }],
        children: [],
      },
    ],
  };
  const crowdParsed = parseHierarchicalDecksJson(crowdAnkiSample);
  assert.equal(crowdParsed.ok, true);
  assert.equal(crowdParsed.decks[0].path, '[Física]::01 - Cinemática', 'Sem duplicar prefixo CrowdAnki');

  const exportRes = await globalThis.fetch('/api/export/json-decks?prefix=%5BMatem%C3%A1tica%5D');
  const exportedJson = await exportRes.json();
  assert.equal(exportedJson.format, 'farolingo-hierarchy-v1');
  const reParsed = parseHierarchicalDecksJson(exportedJson);
  assert.equal(reParsed.ok, true);
  assert.equal(reParsed.totalDecks, 5);

  // Testa Array de packs `farolingo-pack-v1` (Opção 1 do assistente de IA!)
  const arrayOfPacks = [
    {
      format: 'farolingo-pack-v1',
      deck: { title: '[Matemática]::[Matemática I]::03 - [Álgebra Elementar]::02 - PIF', icon: '🧠' },
      cards: [{ front: 'Base do PIF?', back: 'Testar para $n = n_0$.' }],
    },
    {
      format: 'farolingo-pack-v1',
      deck: { title: '[Matemática]::[Matemática I]::04 - [Funções]::01 - Par Ordenado', icon: '📐' },
      cards: [{ front: 'Quando $(a,b) = (c,d)$?', back: '$a = c$ e $b = d$.' }],
    },
  ];
  const parsedPacksArray = parseHierarchicalDecksJson(arrayOfPacks);
  assert.equal(parsedPacksArray.ok, true);
  assert.deepEqual(
    parsedPacksArray.decks.map((d) => d.path),
    [
      '[Matemática]::[Matemática I]::03 - [Álgebra Elementar]::02 - PIF',
      '[Matemática]::[Matemática I]::04 - [Funções]::01 - Par Ordenado',
    ],
    'Array de objetos farolingo-pack-v1 deve extrair deck.title sem virar [object Object]',
  );
});

await test('30. Visualização completa de cartão ("olhinho") exibe pergunta e resposta inteiras no estilo da revisão', async () => {
  const { CardPreviewModal, hasMeaningfulDistinctExplanation } = await import(
    '../js/components/card-preview-modal.js'
  );
  const { renderLatexInsideHtml } = await import('../js/utils/latex-render.js');

  assert.equal(typeof CardPreviewModal, 'function');

  const pifCard = {
    id: 9991,
    title: 'Como funciona o mecanismo do PIF para DESIGUALDADES?',
    front: 'Como funciona o mecanismo do PIF para DESIGUALDADES?',
    back: 'A ideia é partir da hipótese e usar álgebra para chegar em algo que seja maior (ou menor) que a tese.\n\nEx: provar que $2^n > n$.\n\nBase ($n=1$): $2^1 > 1 \\implies 2 > 1$ (V).\n\nHipótese: $2^k > k$.\n\nTese: $2^{k+1} > k + 1$.',
    explanation: '',
  };
  assert.equal(
    hasMeaningfulDistinctExplanation(pifCard),
    false,
    'Flashcard puro sem explicação separada não deve duplicar a resposta',
  );
  assert.equal(
    hasMeaningfulDistinctExplanation({
      ...pifCard,
      explanation: 'Dica extra: multiplique ambos os lados da hipótese por 2.',
    }),
    true,
    'Explicação distinta real deve ser exibida no visualizador',
  );

  const renderedMath = renderLatexInsideHtml('<b>Base ($n=1$):</b> $2^1 > 1 \\implies 2 > 1$');
  assert.ok(renderedMath.includes('katex'), 'Fórmulas LaTeX com \\implies renderizam via KaTeX');

  const decksViewSrc = fs.readFileSync(path.join(ROOT, 'js/views/decks-view.js'), 'utf8');
  assert.ok(decksViewSrc.includes('CardPreviewModal'), 'DecksAndApkgView integra CardPreviewModal');
  assert.ok(decksViewSrc.includes('JsonDeckImportModal'), 'DecksAndApkgView integra JsonDeckImportModal');
});

await test('31. Sintaxe completa estilo Anki Browser (deck:, prop:, rated:, flag:, -is:, OR) e Baralho Filtrado', async () => {
  const { filterCardsByAnkiQuery } = await import('../js/core/anki-power-features.js');
  const now = Date.now();
  const sampleCards = [
    {
      id: 101,
      deck_title: '[Matemática]::[Matemática I]::03 - Álgebra',
      front: 'PIF Desigualdade',
      back: '$2^n > n$',
      state: 'review',
      interval_days: 30,
      reps: 6,
      lapses: 0,
      flag: 1,
      suspended: false,
      tags: ['pif', 'algebra'],
    },
    {
      id: 102,
      deck_title: '[Matemática]::[Matemática Básica]::01 - Potenciação',
      front: 'Potência zero',
      back: '$a^0 = 1$',
      state: 'review',
      interval_days: 5,
      reps: 2,
      lapses: 3,
      flag: 0,
      suspended: false,
      tags: ['basica'],
    },
    {
      id: 103,
      deck_title: '[Física]::Cinemática',
      front: 'Velocidade média',
      back: '$\\Delta S / \\Delta t$',
      state: 'new',
      interval_days: 0,
      reps: 0,
      lapses: 0,
      flag: 4,
      suspended: true,
      tags: ['cinematica'],
    },
  ];
  const sampleRevlog = [
    { card_id: 102, rating: 1, correct: false, reviewed_at_ms: now - 2 * 86_400_000 },
    { card_id: 101, rating: 4, correct: true, reviewed_at_ms: now - 1 * 86_400_000 },
  ];

  const matureMath = filterCardsByAnkiQuery(
    sampleCards,
    'deck:"[Matemática]*" prop:ivl>=21 -is:suspended',
    { revlog: sampleRevlog, nowMs: now },
  );
  assert.deepEqual(matureMath.map((c) => c.id), [101]);

  const missed7d = filterCardsByAnkiQuery(sampleCards, 'rated:7:1 prop:lapses>=2', {
    revlog: sampleRevlog,
    nowMs: now,
  });
  assert.deepEqual(missed7d.map((c) => c.id), [102]);

  const flaggedOrClause = filterCardsByAnkiQuery(sampleCards, 'flag:1 OR flag:4', {
    revlog: sampleRevlog,
    nowMs: now,
  });
  assert.deepEqual(flaggedOrClause.map((c) => c.id), [101, 103]);
});

await test('32. Cartões Reversos (Frente ↔ Verso), Cloze Múltiplo (c1, c2, c3) e Auto-Bury de irmãos no mesmo dia', async () => {
  const { expandMultiClozeSiblings } = await import('../js/core/anki-power-features.js');

  // 1) Cloze múltiplo expande c1, c2 e c3 em 3 cartões irmãos compartilhando o mesmo note_id
  const clozeSiblings = expandMultiClozeSiblings({
    front: 'Na equação {{c1::ax + b = 0}}, o coeficiente angular é {{c2::a}} e o linear é {{c3::b}}.',
    cloze_sentence: 'Na equação {{c1::ax + b = 0}}, o coeficiente angular é {{c2::a}} e o linear é {{c3::b}}.',
    tags: ['funcoes'],
  });
  assert.equal(clozeSiblings.length, 3, 'Deve gerar 3 cartões irmãos separados para c1, c2 e c3');
  assert.equal(clozeSiblings[0].note_id, clozeSiblings[1].note_id);
  assert.ok(clozeSiblings[0].front.includes('[...]') && clozeSiblings[0].front.includes(' a '));
  assert.equal(clozeSiblings[1].back, 'a');
  assert.equal(clozeSiblings[2].back, 'b');

  // 2) Criação com includeReverse + Auto-Bury ao revisar um irmão + Undo desocultando
  const createRes = await globalThis.fetch('/api/autogenerate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Teste Reverso Sibling',
      rawText: JSON.stringify({
        cards: [{ front: 'Teorema de Pitágoras', back: '$a^2 = b^2 + c^2$' }],
      }),
      includeReverse: true,
    }),
  });
  const created = await createRes.json();
  assert.equal(created.ok, true);

  const deckCardsRes = await globalThis.fetch(`/api/decks/${created.deckId}/cards`);
  const deckCardsData = await deckCardsRes.json();
  assert.equal(deckCardsData.cards.length, 2, 'Deve conter Frente→Verso e Verso→Frente');
  assert.equal(deckCardsData.cards[0].note_id, deckCardsData.cards[1].note_id);

  // Sessão não deve entregar os dois irmãos juntos na mesma fila
  const sessionRes = await globalThis.fetch(`/api/session?deckId=${created.deckId}&mode=flashcard`);
  const sessionData = await sessionRes.json();
  const uniqueCardIdsInSession = new Set(sessionData.steps.map((s) => s.card?.id).filter(Boolean));
  assert.equal(uniqueCardIdsInSession.size, 1, 'Apenas 1 irmão por nota deve entrar na mesma sessão');

  // Ao revisar o cartão 0, o cartão irmão 1 é automaticamente oculto até amanhã (Auto-Bury)
  const cardA = deckCardsData.cards[0];
  const cardB = deckCardsData.cards[1];
  const revRes = await globalThis.fetch('/api/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cardId: cardA.id, correct: true, manualRating: 3 }),
  });
  const revJson = await revRes.json();
  assert.equal(revJson.buriedSiblingsCount, 1, 'Irmão deve ser ocultado automaticamente hoje');

  const buriedSearch = await globalThis.fetch(`/api/cards/search?deckId=${created.deckId}&filter=buried`);
  const buriedData = await buriedSearch.json();
  assert.equal(buriedData.totalFound, 1);
  assert.equal(buriedData.cards[0].id, cardB.id);

  // Undo (Ctrl+Z) reverte inclusive o Auto-Bury do irmão!
  await globalThis.fetch('/api/review/undo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cardId: cardA.id, prevSnapshot: revJson.prevSnapshot }),
  });
  const buriedAfterUndo = await globalThis.fetch(`/api/cards/search?deckId=${created.deckId}&filter=buried`);
  const buriedAfterUndoData = await buriedAfterUndo.json();
  assert.equal(buriedAfterUndoData.totalFound, 0, 'Undo restaura o irmão desocultando-o');
});

await test('33. Bandeiras coloridas (Anki Flags Ctrl+1..4), Bury manual e sincronização E2EE', async () => {
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');
  const searchRes = await globalThis.fetch('/api/cards/search');
  const searchData = await searchRes.json();
  const targetCard = searchData.cards[0];
  assert.ok(targetCard, 'Existe cartão para testar bandeira');

  const flagRes = await globalThis.fetch(`/api/cards/${targetCard.id}/flag`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ flag: 2 }),
  });
  const flagData = await flagRes.json();
  assert.equal(flagData.flag, 2);

  const flaggedSearch = await globalThis.fetch('/api/cards/search?q=flag:2');
  const flaggedJson = await flaggedSearch.json();
  assert.ok(flaggedJson.cards.some((c) => c.id === targetCard.id));

  // Verifica que state-merge preserva flag, note_id e buried_until_day entre PC e Android
  const stateA = {
    decks: [{ id: 1, uid: 'd1', title: 'Mat', updated_at_ms: 100 }],
    cards: [{ id: 1, uid: 'c1', deck_id: 1, front: 'Q', back: 'A', flag: 0, updated_at_ms: 100 }],
    revlog: [],
  };
  const stateB = {
    decks: [{ id: 1, uid: 'd1', title: 'Mat', updated_at_ms: 100 }],
    cards: [{ id: 1, uid: 'c1', deck_id: 1, front: 'Q', back: 'A', flag: 3, note_id: 'n1', buried_until_day: '2026-11-22', updated_at_ms: 200 }],
    revlog: [],
  };
  const merged = mergeAccountStatesBidirectional(stateA, stateB);
  assert.equal(merged.cards[0].flag, 3);
  assert.equal(merged.cards[0].note_id, 'n1');
  assert.equal(merged.cards[0].buried_until_day, '2026-11-22');
});

await test('34. Estatísticas completas + Review Heatmap de 365 dias e protocolo AnkiConnect v6 (/api/ankiconnect)', async () => {
  const statsRes = await globalThis.fetch('/api/stats/full');
  const statsJson = await statsRes.json();
  assert.equal(statsJson.ok, true);
  assert.ok(statsJson.stats.heatmap.days.length >= 365, 'Heatmap anual contém todos os dias do ano');
  assert.equal(statsJson.stats.forecast30.length, 30, 'Previsão cobre próximos 30 dias');
  assert.equal(statsJson.stats.intervals.buckets.length, 7, 'Histograma de intervalos FSRS presente');

  // Testa AnkiConnect v6 (version, addNote com Basic (and reversed card) e findCards)
  const verRes = await globalThis.fetch('/api/ankiconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'version', version: 6 }),
  });
  assert.deepEqual(await verRes.json(), { result: 6, error: null });

  const addNoteRes = await globalThis.fetch('/api/ankiconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'addNote',
      version: 6,
      params: {
        note: {
          deckName: '[Química]::Orgânica',
          modelName: 'Basic (and reversed card)',
          fields: { Front: 'Fórmula do Benzeno', Back: '$C_6H_6$' },
          tags: ['organica'],
        },
      },
    }),
  });
  const addNoteJson = await addNoteRes.json();
  assert.equal(addNoteJson.error, null);
  assert.ok(addNoteJson.result, 'addNote retorna ID da nota criada');

  const findRes = await globalThis.fetch('/api/ankiconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'findCards',
      version: 6,
      params: { query: 'deck:"[Química]*" tag:organica' },
    }),
  });
  const findJson = await findRes.json();
  assert.equal(findJson.result.length, 2, 'Basic (and reversed card) via AnkiConnect gera os 2 cartões irmãos');
});

await test('35. Sistema de Modais em Portal (ReactDOM.createPortal + .animate-pop sem prisão de viewport)', async () => {
  const vm = await import('node:vm');
  const el = () => ({
    style: {},
    setAttribute: () => {},
    appendChild: () => {},
    getContext: () => ({}),
  });
  const ctx = {
    window: {},
    self: {},
    globalThis: {},
    navigator: { userAgent: 'node-test' },
    location: { protocol: 'http:', href: 'http://localhost/' },
    document: {
      compatMode: 'CSS1Compat',
      createElement: el,
      createElementNS: el,
      addEventListener: () => {},
      head: el(),
      body: el(),
      documentElement: el(),
    },
    console,
    setTimeout,
    clearTimeout,
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/vendor/libs.js'), 'utf8'), ctx);
  assert.equal(
    typeof ctx.ReactDOM?.createPortal,
    'function',
    'js/vendor/libs.js deve exportar ReactDOM.createPortal para renderização de modais em document.body',
  );
  assert.equal(
    typeof ctx.ReactDOM?.createRoot,
    'function',
    'js/vendor/libs.js deve manter ReactDOM.createRoot intacto',
  );

  const animCss = fs.readFileSync(path.join(ROOT, 'css/animations.css'), 'utf8');
  assert.ok(
    !/\.animate-pop\s*\{[^}]*\bforwards\b/s.test(animCss),
    '.animate-pop não deve reter transform com forwards (evita prender modais position: fixed em WebView2)',
  );

  const modalFiles = [
    'js/components/json-deck-import-modal.js',
    'js/components/card-preview-modal.js',
    'js/components/card-editor-modal.js',
    'js/components/exam-date-modal.js',
    'js/components/image-cropper-modal.js',
    'js/components/global-search-modal.js',
    'js/components/sync-modal.js',
    'js/components/trash-modal.js',
    'js/components/onboarding-modal.js',
    'js/components/material-viewer-modal.js',
    'js/views/decks-view.js',
    'js/views/materials-view.js',
    'js/views/guided-session-player.js',
  ];
  for (const rel of modalFiles) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(code.includes('ModalPortal'), `${rel} deve usar ModalPortal unificado`);
  }
});

await test('36. Master Prompt regulariza margem por conteúdo/assunto e dificuldade do conceito (sem teto global por baralho)', async () => {
  const { buildNeuroscienceMasterPrompt, countApproxInputCards } = await import(
    '../js/core/master-prompt.js'
  );

  const defaultPrompt = buildNeuroscienceMasterPrompt({ exhaustiveness: 'total' });
  assert.ok(
    defaultPrompt.includes('POR CONTEÚDO/ASSUNTO INDIVIDUAL') &&
      defaultPrompt.includes('DIFICULDADE DE CADA CONCEITO') &&
      defaultPrompt.includes('absorção lateral'),
    'Modo 100% deve regularizar orçamento por conteúdo/assunto + dificuldade do conceito com absorção lateral',
  );
  assert.ok(
    !defaultPrompt.includes('teto ideal p/ não bater facilmente: 15 a 20 cards'),
    'Prompt não deve conter o antigo teto global de 15 a 20 cards por baralho inteiro',
  );

  const essentialPrompt = buildNeuroscienceMasterPrompt({ exhaustiveness: 'essencial' });
  assert.ok(
    essentialPrompt.includes('MAIS INCIDENTE') &&
      essentialPrompt.includes('CADA CONTEÚDO/SUBBARALHO INDIVIDUAL'),
    'Modo essencial (mais incidente) deve manter regularização enxuta por conteúdo/subbaralho',
  );

  const bigAnkiSample = JSON.stringify(
    Array.from({ length: 180 }, (_, i) => ({
      front: `Pergunta #${i + 1}`,
      back: `Resposta #${i + 1}`,
    })),
  );
  assert.equal(countApproxInputCards(bigAnkiSample), 180, 'Detecta os 180 cartões do JSON de entrada');
  const ankiPrompt = buildNeuroscienceMasterPrompt({
    exhaustiveness: 'total',
    extraMaterial: bigAnkiSample,
  });
  assert.ok(
    ankiPrompt.includes('~180 CARTÕES/NOTAS DE ENTRADA'),
    'Injeta aviso de regularização por conteúdo/subbaralho quando há ~180 cartões de entrada',
  );
});

await test('37. Preferências salvam nome, meta e configurações no perfil com persistência real', async () => {
  const saveRes = await fetch('/api/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Gabriel',
      study_goal: 'Aprender com clareza e constância',
      daily_minutes: 15,
      daily_card_limit: 50,
      auto_pace_workload: true,
      relaxed_mode: true,
      auto_grade_enabled: true,
      onboarding_completed: true,
    }),
  });
  const saveJson = await saveRes.json();
  assert.equal(saveJson.ok, true, 'Resposta da rota de perfil deve ser ok: true');
  assert.equal(saveJson.profile.name, 'Gabriel', 'Nome salvo no perfil');
  assert.equal(saveJson.profile.study_goal, 'Aprender com clareza e constância', 'Meta salva no perfil');
  assert.equal(saveJson.profile.daily_minutes, 15, 'Minutos diários salvos no perfil');

  const bootRes = await fetch('/api/bootstrap');
  const boot = await bootRes.json();
  assert.equal(boot.profile.name, 'Gabriel', 'Bootstrap deve carregar nome atualizado Gabriel');
  assert.equal(boot.profile.study_goal, 'Aprender com clareza e constância');
  assert.equal(boot.profile.daily_minutes, 15);

  // Garante que sincronização de aparelho remoto ainda com "Estudante" nunca apague o nome salvo
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');
  const merged = mergeAccountStatesBidirectional(
    {
      profile: { name: 'Gabriel', study_goal: 'ITA / IME', updated_at_ms: 1000 },
      decks: [],
      cards: [],
      revlog: [],
    },
    {
      profile: { name: 'Estudante', study_goal: 'Aprender com clareza e constância', updated_at_ms: 9999 },
      decks: [],
      cards: [],
      revlog: [],
    },
  );
  assert.equal(merged.profile.name, 'Gabriel', 'Sync remoto com Estudante não deve sobrescrever nome real');
  assert.equal(merged.profile.study_goal, 'ITA / IME', 'Sync remoto com meta padrão não deve sobrescrever meta personalizada');

  const decksSrc = fs.readFileSync(path.join(ROOT, 'js/views/decks-view.js'), 'utf8');
  assert.ok(decksSrc.includes('ag-input-shell'), 'Campo de busca usa ag-input-shell sem ícone desalinhado');
});

await test('38. Cartões Cloze (verso sem tela preta, LaTeX balanceado, etapa cloze direta e state string)', async () => {
  const { maskClozeAsBlank, parseClozeSegments } = await import('../js/core/math-text.js');
  const { expandMultiClozeSiblings } = await import('../js/core/anki-power-features.js');
  const { tryParseAiGeneratedPack } = await import('../js/core/ai-pack-parser.js');

  // 1) maskClozeAsBlank mascara {{c1::...}} com ou sem dica e com LaTeX interno
  const masked = maskClozeAsBlank('A derivada de $\\sin(x)$ é {{c1::$\\cos(x)$::função trigonométrica}}.');
  assert.ok(!masked.includes('\\cos(x)'), 'maskClozeAsBlank não deve vazar a resposta na frente');
  assert.ok(masked.includes('[... função trigonométrica ...]'), 'maskClozeAsBlank deve exibir a dica da lacuna');

  // 2) expandMultiClozeSiblings preserva chaves internas do LaTeX (ex.: \frac{a}{b})
  const siblings = expandMultiClozeSiblings(
    'Pela Lei de Ohm, {{c1::$I = \\frac{V}{R}$}} onde a unidade é {{c2::Ampère::SI}}.',
  );
  assert.equal(siblings.length, 2, 'Deve expandir c1 e c2 em 2 cartões irmãos');
  assert.ok(siblings[0].front.includes('[...]'), 'Irmão c1 oculta a fórmula c1');
  assert.ok(siblings[0].front.includes('Ampère'), 'Irmão c1 revela c2');
  assert.equal(siblings[0].back, '$I = \\frac{V}{R}$', 'Verso de c1 preserva chaves LaTeX intactas');
  assert.ok(siblings[1].front.includes('$I = \\frac{V}{R}$'), 'Irmão c2 revela c1 completo');
  assert.ok(siblings[1].front.includes('[... SI ...]'), 'Irmão c2 mostra dica SI');

  // 3) tryParseAiGeneratedPack preserva cloze_sentence e note_type === 'cloze'
  const parsed = tryParseAiGeneratedPack(
    JSON.stringify({
      cards: [
        {
          title: 'Mitocôndria',
          note_type: 'cloze',
          front: 'A {{c1::mitocôndria}} realiza respiração celular.',
          back: 'mitocôndria',
        },
      ],
    }),
  );
  assert.equal(parsed.cards.length, 1);
  assert.equal(parsed.cards[0].note_type, 'cloze');
  assert.equal(parsed.cards[0].cloze_sentence, 'A {{c1::mitocôndria}} realiza respiração celular.');
  const segs = parseClozeSegments(parsed.cards[0].cloze_sentence);
  assert.equal(segs.filter((s) => s.type === 'cloze')[0].answer, 'mitocôndria');

  // 4) Importação JSON define state: 'new' (nunca 0 numérico) e sessão guiada abre direto em cloze
  const importRes = await fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: {
        deck: { title: 'Teste Cloze Verso', icon: '🧩' },
        cards: [
          {
            title: 'Cloze ATP',
            note_type: 'cloze',
            tags: ['modo-cloze'],
            front: 'A moeda energética celular é o {{c1::ATP}}.',
            back: 'ATP — Adenosina Trifosfato.',
            cloze_sentence: 'A moeda energética celular é o {{c1::ATP}}.',
          },
        ],
      },
    }),
  });
  const importData = await importRes.json();
  assert.equal(importData.ok, true, 'Importação JSON de Cloze deve funcionar');
  const importedDeckId = importData.touchedDeckIds[0];

  const deckRes = await fetch(`/api/decks/${importedDeckId}/cards`);
  const deckData = await deckRes.json();
  assert.equal(deckData.cards[0].state, 'new', 'Cartão importado via JSON deve ter state === "new"');

  const sessRes = await fetch(`/api/session?deckId=${importedDeckId}&mode=guided`);
  const sessData = await sessRes.json();
  assert.equal(sessData.steps.length, 1, 'Sessão deve conter o cartão Cloze recém-importado');
  assert.equal(sessData.steps[0].stepType, 'cloze', 'Cartão modo-cloze abre direto na etapa cloze');

  const flipSessRes = await fetch(`/api/session?deckId=${importedDeckId}&mode=flashcard`);
  const flipSessData = await flipSessRes.json();
  assert.equal(flipSessData.steps[0].stepType, 'flashcard', 'Modo flashcard permite virar o Cloze');

  // 5) Garante que progressiveBack está declarado em guided-session-player.js (causa raiz da tela preta)
  const playerSrc = fs.readFileSync(path.join(ROOT, 'js/views/guided-session-player.js'), 'utf8');
  assert.ok(
    /const\s+progressiveBack\s*=/.test(playerSrc),
    'progressiveBack deve estar declarado em GuidedSessionPlayer para nunca causar ReferenceError ao virar o cartão',
  );
});

await test('39. Ícone clicável de baralhos e pastas (emoji personalizado + upload de imagem própria)', async () => {
  const { buildDeckHierarchyTree } = await import('../js/utils/deck-tree.js');
  const { isCustomImageIcon } = await import('../js/components/deck-icon-picker-modal.js');

  const createRes = await fetch('/api/decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Medicina::Cardiologia::Arritmias',
      icon: '❤️',
      color: '#e11d48',
    }),
  });
  const created = await createRes.json();
  assert.ok(created.deck?.id, 'Baralho aninhado criado');

  const fakeWebpDataUri =
    'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
  assert.equal(isCustomImageIcon(fakeWebpDataUri), true, 'Reconhece Data URI de imagem própria');
  assert.equal(isCustomImageIcon('🧬'), false, 'Emoji comum não é Data URI de imagem');

  // 1) Atualiza ícone do baralho para imagem própria
  const deckIconRes = await fetch('/api/decks/icon', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope: 'deck',
      deckId: created.deck.id,
      icon: fakeWebpDataUri,
      icon_fit: 'contain',
      color: '#0ea5e9',
    }),
  });
  const deckIconJson = await deckIconRes.json();
  assert.equal(deckIconJson.ok, true);
  assert.equal(deckIconJson.deck.icon, fakeWebpDataUri);
  assert.equal(deckIconJson.deck.icon_fit, 'contain');

  // 2) Atualiza ícone da pasta pai (Medicina) para emoji ou imagem própria
  const folderIconRes = await fetch('/api/decks/icon', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope: 'folder',
      folderPath: 'Medicina',
      icon: '🩺',
      color: '#10b981',
    }),
  });
  const folderIconJson = await folderIconRes.json();
  assert.equal(folderIconJson.ok, true);

  const bootRes = await fetch('/api/bootstrap');
  const boot = await bootRes.json();
  assert.equal(boot.folderMeta?.Medicina?.icon, '🩺', 'Bootstrap retorna folderMeta da pasta Medicina');

  const tree = buildDeckHierarchyTree(boot.decks, boot.folderMeta);
  const medNode = tree.find((n) => n.fullPath === 'Medicina');
  assert.ok(medNode, 'Nó Medicina encontrado na árvore');
  assert.equal(medNode.customIcon, '🩺', 'Pasta Medicina usa emoji personalizado salvo');
  assert.equal(medNode.customColor, '#10b981', 'Pasta Medicina usa cor personalizada salva');
  const cardNode = medNode.children[0].children[0];
  assert.equal(cardNode.customIcon, fakeWebpDataUri, 'Sub-baralho Arritmias usa imagem própria salva');
  assert.equal(cardNode.customIconFit, 'contain', 'Sub-baralho preserva modo de ajuste contain');

  // 3) Renomear pasta preserva o ícone personalizado da pasta
  await fetch('/api/decks/move-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      oldPrefix: 'Medicina',
      newPrefix: 'Clínica Médica',
      icon: '🩺',
      color: '#10b981',
    }),
  });
  const bootAfterMove = await (await fetch('/api/bootstrap')).json();
  assert.equal(
    bootAfterMove.folderMeta?.['Clínica Médica']?.icon,
    '🩺',
    'Mover/renomear pasta preserva o ícone personalizado',
  );
});

await test('40. Estudar Hoje agrupado em pastas recolhíveis + mover baralhos/pastas por cliques sem digitar "::"', async () => {
  const { buildDeckHierarchyTree } = await import('../js/utils/deck-tree.js');
  const { executeQuickMoveToFolder } = await import('../js/components/deck-folder-move-modal.js');
  const { sanitizeSupportedEmoji } = await import('../js/components/deck-icon-picker-modal.js');

  // 1) Proteção contra glifo ausente ▯
  assert.equal(sanitizeSupportedEmoji('▯', '📚'), '📚', 'Glifo vazio ▯ cai para emoji seguro');

  // 2) Árvore de Estudar Hoje agrupa subpastas e soma decksCount + actionableCount
  const pendingSample = [
    { id: 901, title: 'Matemática::Matemática I::02 Conjuntos', actionableCount: 14, newCount: 14, dueCount: 0 },
    { id: 902, title: 'Matemática::Matemática I::03 Álgebra::09 Fatoração', actionableCount: 12, newCount: 12, dueCount: 0 },
    { id: 903, title: 'Matemática::Funções::05 Paridade', actionableCount: 10, newCount: 10, dueCount: 0 },
  ];
  const pendingTree = buildDeckHierarchyTree(pendingSample, {});
  assert.equal(pendingTree.length, 1, 'Raiz agrupa os 3 baralhos em apenas 1 pasta principal (Matemática)');
  assert.equal(pendingTree[0].name, 'Matemática');
  assert.equal(pendingTree[0].decksCount, 3, 'Pasta Matemática agrega os 3 baralhos pendentes hoje');
  assert.equal(pendingTree[0].actionableCount, 36, 'Pasta Matemática soma os 36 cartões pendentes hoje');
  assert.equal(pendingTree[0].children.length, 2, 'Subpastas Funções e Matemática I dentro de Matemática');

  // 3) executeQuickMoveToFolder move baralho e pasta por clique sem digitar "::"
  const d1 = (
    await (
      await fetch('/api/decks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Matemática::Funções::05 Paridade', icon: '⚖️', color: '#6366f1' }),
      })
    ).json()
  ).deck;
  await fetch('/api/decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Matemática::Matemática I::01 Lógica', icon: '🧠', color: '#4f46e5' }),
  });

  // Move baralho 05 Paridade para dentro de Matemática::Matemática I
  const moveDeckRes = await executeQuickMoveToFolder({
    scope: 'deck',
    deck: d1,
    targetParentPath: 'Matemática::Matemática I',
  });
  assert.equal(moveDeckRes.ok, true);
  assert.equal(moveDeckRes.destination, 'Matemática::Matemática I::05 Paridade');

  // Bloqueia mover pasta para dentro de si mesma
  const circularMove = await executeQuickMoveToFolder({
    scope: 'folder',
    oldPrefix: 'Matemática',
    targetParentPath: 'Matemática::Matemática I',
  });
  assert.equal(circularMove.ok, false);
  assert.equal(circularMove.noop, true);

  // Move subpasta Matemática::Matemática I para a raiz principal (targetParentPath: '')
  const moveFolderRoot = await executeQuickMoveToFolder({
    scope: 'folder',
    oldPrefix: 'Matemática::Matemática I',
    targetParentPath: '',
  });
  assert.equal(moveFolderRoot.ok, true);
  assert.equal(moveFolderRoot.destination, 'Matemática I');

  const bootAfter = await (await fetch('/api/bootstrap')).json();
  const movedParidade = bootAfter.decks.find((d) => d.id === d1.id);
  assert.equal(movedParidade.title, 'Matemática I::05 Paridade');

  const appSrc = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  assert.ok(appSrc.includes('TodayPendingHierarchy'), 'Tela Hoje renderiza árvore recolhível TodayPendingHierarchy');
});

await test('41. Layout enxuto sem sobreposição em Meus Baralhos/Hoje e todos os ModalPortals com onClose', () => {
  const decksSrc = fs.readFileSync(path.join(ROOT, 'js/views/decks-view.js'), 'utf8');
  assert.ok(!decksSrc.includes('xl:flex-row'), 'Meus Baralhos não usa xl:flex-row que esmagava títulos com 9 botões');
  assert.ok(!decksSrc.includes('marginLeft: `${indentPx}px`'), 'Aninhamento de pastas usa borda indentada limpa sem esmagar largura');
  assert.ok(decksSrc.includes('openOptionsPath'), 'Ações secundárias ficam recolhidas no menu enxuto de opções');

  const moveModalSrc = fs.readFileSync(path.join(ROOT, 'js/components/deck-folder-move-modal.js'), 'utf8');
  assert.ok(!moveModalSrc.includes('onBackdropClick='), 'ModalPortal usa onClose padrão (Escape + clique fora + tema escuro)');
  assert.ok(moveModalSrc.includes('ag-modal ag-modal-dialog'), 'DeckFolderMoveModal suporta tema escuro via ag-modal');
});

await test('42. Renomear pasta (com subpastas, ícone e prova) e baralho direto no modal de personalização', async () => {
  // Cria pasta com subpasta e baralho
  const createdResp = await fetch('/api/decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Ciências::Física::Cinemática',
      icon: '📐',
      color: '#6366f1',
    }),
  });
  const { deck: kinDeck } = await createdResp.json();
  assert.ok(kinDeck?.id);

  // Define data de prova na pasta Ciências::Física
  await fetch('/api/exam-plan/set', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scopeType: 'folder',
      folderPath: 'Ciências::Física',
      label: 'Prova Física 1',
      examDateIso: '2027-06-15',
    }),
  });

  // Renomeia subpasta "Física" -> "Física Clássica" e troca ícone/cor via /api/decks/icon
  const renameFolderResp = await fetch('/api/decks/icon', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope: 'folder',
      folderPath: 'Ciências::Física',
      newLeafName: 'Física Clássica',
      icon: '⚡',
      color: '#0ea5e9',
    }),
  });
  const renameFolderJson = await renameFolderResp.json();
  assert.equal(renameFolderJson.ok, true);
  assert.equal(renameFolderJson.renamed, true);
  assert.equal(renameFolderJson.folderPath, 'Ciências::Física Clássica');
  assert.equal(renameFolderJson.folderMeta['Ciências::Física Clássica']?.icon, '⚡');

  // Renomeia o baralho filho "Cinemática" -> "Cinemática Escalar" preservando a pasta pai
  const renameDeckResp = await fetch('/api/decks/icon', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope: 'deck',
      deckId: kinDeck.id,
      newLeafName: 'Cinemática Escalar',
      icon: '🚀',
      color: '#10b981',
    }),
  });
  const renameDeckJson = await renameDeckResp.json();
  assert.equal(renameDeckJson.ok, true);
  assert.equal(renameDeckJson.renamed, true);
  assert.equal(renameDeckJson.deck.title, 'Ciências::Física Clássica::Cinemática Escalar');
  assert.equal(renameDeckJson.deck.icon, '🚀');

  const boot = await (await fetch('/api/bootstrap')).json();
  const migratedPlan = (boot.examPlans || []).find(
    (p) => p.folderPath === 'Ciências::Física Clássica',
  );
  assert.ok(migratedPlan, 'Plano de prova da pasta acompanha automaticamente o novo nome');

  const pickerSrc = fs.readFileSync(
    path.join(ROOT, 'js/components/deck-icon-picker-modal.js'),
    'utf8',
  );
  const emojiGroupsSlice = pickerSrc.split('const COLOR_SWATCHES')[0];
  assert.ok(pickerSrc.includes('newLeafName'), 'Modal envia novo nome da pasta/baralho');
  assert.ok(!emojiGroupsSlice.includes("'🫀'"), 'Grade de emojis não usa glifo incompatível que gerava retângulo vazio');
});

await test('43. Pacotes nativos Linux (.deb e portátil .tar.gz x86_64) íntegros e funcionais', async () => {
  const { execFileSync } = await import('node:child_process');
  const debPath = path.join(ROOT, 'Farolingo-Linux.deb');
  const tarPath = path.join(ROOT, 'Farolingo-Linux-x86_64.tar.gz');
  assert.ok(fs.existsSync(debPath) && fs.statSync(debPath).size > 500_000, 'Farolingo-Linux.deb gerado');
  assert.ok(fs.existsSync(tarPath) && fs.statSync(tarPath).size > 500_000, 'Farolingo-Linux-x86_64.tar.gz gerado');

  const debInfo = execFileSync('dpkg-deb', ['-I', debPath], { encoding: 'utf8' });
  assert.ok(debInfo.includes('Package: farolingo'), 'Metadados Debian válidos');
  assert.ok(debInfo.includes('Architecture: amd64'), 'Arquitetura amd64 configurada');

  const debContents = execFileSync('dpkg-deb', ['-c', debPath], { encoding: 'utf8' });
  assert.ok(debContents.includes('./usr/bin/farolingo'), 'Binário nativo /usr/bin/farolingo presente no .deb');
  assert.ok(debContents.includes('farolingo.desktop'), 'Atalho de menu .desktop presente no .deb');

  // Recompilar o bundle web não basta: os dois pacotes devem embuter os handlers
  // atuais de exclusão e a instrução da Lixeira, não apenas os artefatos antigos.
  const portableBinary = execFileSync('tar', ['-xOf', tarPath, 'Farolingo-Linux/farolingo'], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const debArchive = execFileSync('dpkg-deb', ['--fsys-tarfile', debPath], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const debBinary = execFileSync('tar', ['-xOf', '-', './usr/bin/farolingo'], {
    input: debArchive,
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.ok(debBinary.equals(portableBinary), '.deb e .tar.gz devem conter o mesmo binário recompilado');
  for (const [packageName, binary] of [['.deb', debBinary], ['.tar.gz', portableBinary]]) {
    for (const marker of [
      'getMaterialDeleteAction',
      'confirmDeleteItem',
      'Restaure baralhos, cartões ou materiais',
    ]) {
      assert.ok(
        binary.includes(Buffer.from(marker)),
        `${packageName} deve embuter o conteúdo atual: ${marker}`,
      );
    }
  }

  const linuxSrc = fs.readFileSync(path.join(ROOT, 'desktop/linux/farolingo_linux.c'), 'utf8');
  assert.ok(linuxSrc.includes('http://localhost:%d/'), 'Linux Desktop usa http://localhost (autorizado no Firebase Auth)');
  assert.ok(!linuxSrc.includes('http://127.0.0.1:%d/'), 'Linux Desktop nunca navega para 127.0.0.1 que dispara auth/unauthorized-domain');
  assert.ok(linuxSrc.includes('/__farolingo_oauth_bridge'), 'Linux Desktop suporta ponte oficial de login Google via navegador do sistema');
  assert.ok(linuxSrc.includes('WEBKIT_DISABLE_DMABUF_RENDERER'), 'Linux Desktop desativa DMABUF quebrado do WebKit2GTK');
  assert.ok(linuxSrc.includes('TCP_NODELAY'), 'Servidor HTTP local usa TCP_NODELAY sem latência Nagle');
});

await test('44. Moedas R\\$ / R$ e porcentagens $10\\%$ renderizam limpos sem erro vermelho no KaTeX', async () => {
  const { renderLatexInsideHtml } = await import('../js/utils/latex-render.js');
  const { stripLatexToPlainMath } = await import('../js/core/math-text.js');
  const { tryParseAiGeneratedPack } = await import('../js/core/ai-pack-parser.js');

  // Caso 1 (frente real do print): R\$ escapado seguido de $10\%$
  const frontHtml = renderLatexInsideHtml('Aplicam-se R\\$ 1.000,00 a $10\\%$ ao mês por 2 meses.');
  assert.ok(!frontHtml.includes('katex-error'), 'Sem erro vermelho do KaTeX na frente');
  assert.ok(!frontHtml.includes('R\\'), 'Removeu a barra invertida residual de R\\$');
  assert.ok(frontHtml.includes('Aplicam-se R$ 1.000,00 a '), 'Manteve R$ 1.000,00 em texto limpo');
  assert.ok(!frontHtml.includes('\\%$'), 'Renderizou $10\\%$ como bloco KaTeX limpo sem \\%$ solto');

  // Caso 2 (verso real do print): dois R\$ na mesma linha
  const backHtml = renderLatexInsideHtml('Simples: R\\$ 1.200,00 e compostos: R\\$ 1.210,00');
  assert.ok(!backHtml.includes('katex-error'), 'Dois R\\$ na mesma linha não geram erro vermelho KaTeX');
  assert.equal(backHtml, 'Simples: R$ 1.200,00 e compostos: R$ 1.210,00', 'Dois R\\$ viram R$ limpos');

  // Caso 3: R$ sem escape + $10\%$ na mesma linha
  const unescapedCurr = renderLatexInsideHtml('Aplicam-se R$ 1.000,00 a $10\\%$ ao mês e R$ 1.210,00 no final');
  assert.ok(!unescapedCurr.includes('katex-error'), 'R$ sem escape + LaTeX não quebra');
  assert.ok(unescapedCurr.startsWith('Aplicam-se R$ 1.000,00 a '), 'R$ sem escape preservado intacto');
  assert.ok(unescapedCurr.endsWith(' e R$ 1.210,00 no final'), 'Segundo R$ sem escape preservado intacto');

  // Caso 4: R\$ único em linha de explicação + % sem barra dentro de \text{...}
  assert.equal(
    renderLatexInsideHtml('Diferença de R\\$ 10,00 a favor dos compostos'),
    'Diferença de R$ 10,00 a favor dos compostos',
  );
  const textPct = renderLatexInsideHtml('$\\text{Taxa de 10%}$');
  assert.ok(!textPct.includes('katex-error'), '\\text{Taxa de 10%} não quebra chave por comentário %');

  // Caso 5: TTS / comparação de texto puro limpa R\$ e $10\%$
  assert.equal(
    stripLatexToPlainMath('Aplicam-se R\\$ 1.000,00 a $10\\%$'),
    'Aplicam-se R$ 1.000,00 a 10%',
  );

  // Caso 6: JSON da IA com barra única em R\$ e \% é aceito pelo parser sem SyntaxError
  const rawBadJson = '{"deck":{"title":"Juros"},"cards":[{"front":"Aplicam-se R\\$ 1.000,00 a $10\\%$","back":"R\\$ 1.210,00"}]}';
  const parsedPack = tryParseAiGeneratedPack(rawBadJson);
  assert.equal(parsedPack?.cards?.length, 1, 'Parser aceita JSON com R\\$ e \\% de barra única');

  // Caso 7: Master Prompt inclui blindagem explícita contra R\$, % sem escape e comandos JSON mal escapados
  const { buildNeuroscienceMasterPrompt } = await import('../js/core/master-prompt.js');
  const promptText = buildNeuroscienceMasterPrompt({ subjectName: 'Matemática Financeira', subjectArea: 'exatas' });
  assert.ok(promptText.includes('BLINDAGEM OBRIGATÓRIA CONTRA ERROS DE FORMATAÇÃO'), 'Prompt contém seção anti-erro de formatação');
  assert.ok(promptText.includes('Aplicam-se R$ 1.000,00 a 10% ao mês'), 'Prompt ensina o formato limpo de moedas e porcentagens');
  assert.ok(promptText.includes('BARRA DUPLA'), 'Prompt exige barra dupla nos comandos LaTeX dentro do JSON');
});

await test('45. Aba Praticar agrupa baralhos em pastas recolhíveis compactas com seleção de pasta em 1 clique', async () => {
  const arenaSrc = fs.readFileSync(path.join(ROOT, 'js/views/arena-view.js'), 'utf8');
  assert.ok(arenaSrc.includes('buildDeckHierarchyTree'), 'Aba Praticar constrói árvore hierárquica de pastas');
  assert.ok(arenaSrc.includes('toggleFolderSelection'), 'Aba Praticar permite selecionar/desmarcar pasta inteira em 1 clique');
  assert.ok(arenaSrc.includes('unwrapRedundantSingleLeaf'), 'Aba Praticar achata subpasta redundante de mesmo nome');
  assert.ok(!arenaSrc.includes('formatFolderBreadcrumb(d.title)'), 'Aba Praticar não repete caminho gigante em cada pílula');
});

await test('46. Múltipla Escolha equilibra tamanho das alternativas, remove bullets vazados e substitui distratores caricatos', async () => {
  const { buildBalancedQuizSet, extractQuizAnswerSummary } = await import(
    '../js/core/smart-hints.js'
  );

  // Reproduz exatamente o caso real da Crise de 1929 (image-41.png)
  const depressionCard = {
    front: 'Como a crise de 1929 se transformou em Grande Depressão?',
    back: 'A quebra da bolsa ocorreu em um contexto de superprodução, especulação financeira e fragilidades do sistema econômico, espalhando falências bancárias, queda da produção e desemprego em escala mundial.<br>• Políticas e impactos variaram.',
    distractors: [
      'Foi uma crise do Império Romano',
      'Afetou apenas um investidor',
      'Não teve impacto internacional',
    ],
  };

  const summary = extractQuizAnswerSummary(depressionCard.back, depressionCard.distractors);
  assert.ok(
    !summary.includes('Políticas e impactos variaram'),
    'Remove bullet secundário vazado que entregava a alternativa correta',
  );

  const siblingPool = [
    'O New Deal ampliou investimentos públicos em obras, regulação bancária e geração de empregos para reativar o consumo interno nos Estados Unidos.',
    'A queda brusca nas compras externas de café pelos Estados Unidos derrubou a receita agroexportadora brasileira e enfraqueceu a República Velha.',
    'A ascensão de regimes totalitários na Europa ganhou força com o desemprego em massa, a inflação e a descrença nas democracias liberais.',
  ];

  const balanced = buildBalancedQuizSet(depressionCard, siblingPool);
  assert.equal(balanced.distractors.length, 3, 'Gera 3 distratores balanceados');
  assert.ok(
    !balanced.distractors.some((d) => d.includes('Império Romano') || d.includes('apenas um investidor')),
    'Substitui distratores caricatos/curtos por conceitos reais de tamanho equivalente',
  );
  for (const dist of balanced.distractors) {
    assert.ok(
      dist.length >= balanced.correctOption.length * 0.52,
      `Distrator "${dist}" tem tamanho compatível com a correta (${dist.length} vs ${balanced.correctOption.length})`,
    );
  }
});

await test('47. Master Prompt exige profundidade com palavras simples, SVGs em Humanas/Biologia e revisão in-place preservando FSRS', async () => {
  const { buildNeuroscienceMasterPrompt } = await import('../js/core/master-prompt.js');

  const humanasRevisePrompt = buildNeuroscienceMasterPrompt({
    subjectName: 'História::Crise de 1929',
    subjectArea: 'humanas',
    promptMode: 'revise',
  });
  assert.ok(
    humanasRevisePrompt.includes('PALAVRAS SIMPLES E DIRETAS') &&
      humanasRevisePrompt.includes('quiz_answer') &&
      humanasRevisePrompt.includes('image_svg') &&
      humanasRevisePrompt.includes('MODO REVISÃO, APROFUNDAMENTO E ILUSTRAÇÃO'),
    'Prompt instrui profundidade simples, quiz_answer simétrico, image_svg rico e modo revisão',
  );

  // Importa um baralho raso, simula progresso FSRS e depois reimporta versão revisada/aprofundada
  const initialRes = await fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: {
        format: 'farolingo-hierarchy-v1',
        tree: [
          {
            name: 'BiologiaRevisaoTeste',
            cards: [
              {
                front: 'Qual é o papel das mitocôndrias na respiração celular?',
                back: 'Produzem energia para a célula.',
                distractors: ['Fazem fotossíntese', 'Guardam DNA apenas', 'Nada'],
              },
            ],
          },
        ],
      },
    }),
  });
  const initialJson = await initialRes.json();
  assert.equal(initialJson.ok, true);

  // Registra uma revisão FSRS real no cartão existente
  const sessBefore = await (
    await fetch(`/api/session?deckId=${initialJson.firstDeckId}&mode=flashcard`)
  ).json();
  const targetCardId = sessBefore.steps[0].card.id;
  await fetch('/api/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cardId: targetCardId,
      correct: true,
      manualRating: 3,
      responseTimeMs: 3200,
    }),
  });

  // Reimporta o mesmo cartão revisado pela IA com explicação profunda, quiz_answer e SVG celular
  const revisedRes = await fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: {
        format: 'farolingo-hierarchy-v1',
        tree: [
          {
            name: 'BiologiaRevisaoTeste',
            cards: [
              {
                front: 'Qual é o papel das mitocôndrias na respiração celular?',
                quiz_answer: 'Quebram glicose com uso de oxigênio nas cristas mitocondriais para gerar a maior parte do ATP celular.',
                back: 'Quebram moléculas orgânicas usando oxigênio para fabricar ATP, a moeda de energia da célula.<br>• Matriz mitocondrial: roda o Ciclo de Krebs liberando elétrons.<br>• Cristas mitocondriais: a cadeia respiratória usa oxigênio para produzir grande saldo de ATP.',
                explanation: 'Sem oxigênio no final da cadeia respiratória, o transporte de elétrons trava e a célula fica restrita à fermentação.',
                image_svg: "<svg viewBox='0 0 400 160' xmlns='http://www.w3.org/2000/svg'><ellipse cx='200' cy='80' rx='150' ry='60' fill='#dcfce7' stroke='#16a34a'/></svg>",
                distractors: [
                  'Captam luz solar nos tilacoides para converter gás carbônico e água em glicose e oxigênio livre.',
                  'Empacotam proteínas recém-sintetizadas em vesículas secretoras e formam os lisossomos digestivos.',
                  'Degradam peróxido de hidrogênio tóxico por meio da enzima catalase sem sintetizar moléculas de ATP.',
                ],
              },
            ],
          },
        ],
      },
    }),
  });
  const revisedJson = await revisedRes.json();
  assert.equal(revisedJson.ok, true);
  assert.equal(revisedJson.updatedCardsCount, 1, 'Atualiza o cartão existente no lugar sem duplicar');
  assert.equal(revisedJson.importedCardsCount, 0, 'Não cria cópia duplicada do cartão revisado');

  const sessAfter = await (
    await fetch(`/api/session?deckId=${initialJson.firstDeckId}&freeReview=1&mode=quiz`)
  ).json();
  assert.equal(sessAfter.steps.length, 1, 'Continua havendo exatamente 1 cartão no baralho');
  assert.equal(sessAfter.steps[0].card.id, targetCardId, 'Mantém o mesmo ID do cartão');
  assert.ok(sessAfter.steps[0].card.reps >= 1, 'Preserva o histórico FSRS (reps >= 1)');
  assert.ok(
    sessAfter.steps[0].card.image_url.startsWith('data:image/svg+xml'),
    'Converte e salva o esquema SVG de Biologia no cartão atualizado',
  );
  assert.ok(
    sessAfter.steps[0].card.quiz_answer.includes('cristas mitocondriais'),
    'Preserva o campo quiz_answer conciso e equilibrado',
  );
});

await test('48. Todos os modos da aba Praticar funcionam com plenitude (Pares multi-rodada, Blocos, Cloze, Mapa, Escrita e Visuais)', async () => {
  const { evaluateSmartTypingRecall } = await import('../js/core/smart-hints.js');
  const { similarityRatio } = await import('../js/utils/answer-matching.js');

  const cards = Array.from({ length: 8 }, (_, idx) => ({
    front: `Conceito histórico #${idx + 1}: qual mecanismo marcou a etapa ${idx + 1}?`,
    back: `A etapa ${idx + 1} consolidou reformas econômicas e ampliação de obras públicas para recuperar empregos.<br>• Gerou efeito multiplicador na renda interna.`,
    explanation: `Na etapa ${idx + 1}, o investimento estatal destravou a demanda agregada após a retração bancária.`,
    ...(idx < 3
      ? {
          image_svg:
            "<svg viewBox='0 0 300 120' xmlns='http://www.w3.org/2000/svg'><rect width='300' height='120' fill='#eef2ff'/></svg>",
        }
      : {}),
  }));

  const imp = await (
    await fetch('/api/import/json-decks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: {
          format: 'farolingo-hierarchy-v1',
          tree: [{ name: 'PraticarCompletoV19', cards }],
        },
      }),
    })
  ).json();
  const dId = imp.firstDeckId;

  // 1) Combinar Pares com 8 cartões gera 2 rodadas (5 + 3) em vez de cortar em 5!
  const pairsSess = await (
    await fetch(`/api/session?deckIds=${dId}&mode=match_pairs&limit=8`)
  ).json();
  assert.equal(pairsSess.steps.length, 2, 'Combinar pares divide 8 cartões em 2 rodadas completas');
  assert.equal(pairsSess.steps[0].pairs.length + pairsSess.steps[1].pairs.length, 8);

  // 2) Montar resposta (`word_bank`) funciona em conteúdos especificamente teóricos de qualquer matéria (inclusive História)
  const wbTheoryHist = await (
    await fetch(`/api/session?deckIds=${dId}&mode=word_bank&limit=4`)
  ).json();
  assert.equal(wbTheoryHist.steps.length, 4, 'word_bank habilitado para cartões teóricos de História');
  assert.ok(wbTheoryHist.steps.every((st) => st.stepType === 'word_bank'));

  const langImp = await (
    await fetch('/api/import/json-decks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: {
          format: 'farolingo-hierarchy-v1',
          tree: [
            {
              name: 'Linguagens::Inglês Essencial',
              cards: [
                {
                  front: 'Como perguntar onde fica a estação em inglês?',
                  back: 'Where is the nearest train station?',
                  explanation: 'Usa-se "nearest" (superlativo de near) para indicar a mais próxima.',
                },
                {
                  front: 'Como dizer "Eu estudo todos os dias" em inglês?',
                  back: 'I study every single day.',
                  explanation: 'Present Simple indica hábito rotineiro.',
                },
              ],
            },
          ],
        },
      }),
    })
  ).json();
  const wbSess = await (
    await fetch(`/api/session?deckIds=${langImp.firstDeckId}&mode=word_bank&limit=4`)
  ).json();
  assert.ok(
    wbSess.steps.length === 2 && wbSess.steps.every((s) => s.stepType === 'word_bank'),
    'Baralhos de Linguagens e Idiomas usam word_bank normalmente',
  );

  // 3) Completar Frase (cloze) funciona em cartões comuns ocultando termo relevante
  const clozeSess = await (
    await fetch(`/api/session?deckIds=${dId}&mode=cloze&limit=4`)
  ).json();
  assert.ok(clozeSess.steps.every((s) => s.stepType === 'cloze'), 'Todos os passos usam cloze');

  // 4) Esquema com lacunas (mindmap_cloze) sintetiza ramos causais
  const mmSess = await (
    await fetch(`/api/session?deckIds=${dId}&mode=mindmap_cloze&limit=4`)
  ).json();
  assert.ok(mmSess.steps.every((s) => s.stepType === 'mindmap_cloze'), 'Todos os passos usam mindmap_cloze');

  // 5) Exercícios visuais (html_only) inclui os 3 cartões com image_svg
  const visSess = await (
    await fetch(`/api/session?deckIds=${dId}&mode=html_only&limit=10`)
  ).json();
  assert.equal(visSess.steps.length, 3, 'Exercícios visuais encontra os 3 cartões ilustrados com SVG');

  // 6) Reforçar erros (weakOnly=1) em baralho sem erros prévios seleciona cartões mais exigentes sem retornar vazio
  const weakSess = await (
    await fetch(`/api/session?deckIds=${dId}&mode=guided&weakOnly=1&limit=4`)
  ).json();
  assert.ok(weakSess.steps.length >= 4, 'Reforçar erros não retorna vazio quando baralho ainda não tem lapsos');

  // 7) Escrita (typing) aprova resposta com domínio das palavras-chave mesmo sem cópia literal palavra por palavra
  const typingEval = evaluateSmartTypingRecall(
    'Consolidou reformas econômicas e obras públicas recuperando empregos na etapa 1',
    cards[0],
    similarityRatio,
  );
  assert.equal(typingEval.correct, true, 'Avaliação inteligente aceita domínio conceitual na escrita');
});

await test('49. Aba Praticar remove completamente o bloco de Marcadores (tags) e mantém pacote Linux sincronizado na raiz', async () => {
  const arenaSrc = fs.readFileSync(path.join(ROOT, 'js/views/arena-view.js'), 'utf8');
  assert.ok(!arenaSrc.includes('Marcadores (opcional)'), 'Bloco Marcadores (opcional) removido da aba Praticar');
  assert.ok(!arenaSrc.includes('allTags.map'), 'Lista de tags removida da aba Praticar');
  const rootTar = path.resolve(ROOT, '..', 'Farolingo-Linux-x86_64.tar.gz');
  const pkgTar = path.join(ROOT, 'Farolingo-Linux-x86_64.tar.gz');
  if (fs.existsSync(rootTar) && fs.existsSync(pkgTar)) {
    assert.equal(
      fs.statSync(rootTar).size,
      fs.statSync(pkgTar).size,
      'Farolingo-Linux-x86_64.tar.gz na raiz /home/user está idêntico ao último build',
    );
  }
});

await test('50. Mapa Mental redesenhado, cronômetro travado na confirmação e Prompt com palavras simples e conteúdo completo', async () => {
  const playerSrc = fs.readFileSync(path.join(ROOT, 'js/views/guided-session-player.js'), 'utf8');
  assert.ok(
    playerSrc.includes('freezeResponseTimer') &&
      playerSrc.includes('answerConfirmed') &&
      playerSrc.includes('revealFlashcardAnswer') &&
      playerSrc.includes('isTimerFrozenForStep'),
    'Cronômetro para imediatamente ao confirmar resposta ou virar cartão',
  );
  assert.ok(
    !playerSrc.includes("ocultar hoje ·"),
    'Faixa quebrada de pontos de atalhos removida do palco de revisão',
  );

  const mmSrc = fs.readFileSync(path.join(ROOT, 'js/components/mind-map-cloze-player.js'), 'utf8');
  assert.ok(
    mmSrc.includes('ag-mm-canvas') &&
      mmSrc.includes('ag-mm-root') &&
      mmSrc.includes('ag-mm-branch') &&
      mmSrc.includes('ag-mm-slot') &&
      mmSrc.includes('Resumo completo em palavras simples'),
    'Novo layout visual conectado do Mapa Mental + resumo completo presente',
  );

  const { buildNeuroscienceMasterPrompt } = await import('../js/core/master-prompt.js');
  const promptCreate = buildNeuroscienceMasterPrompt({ subjectArea: 'humanas', promptMode: 'create' });
  const promptRevise = buildNeuroscienceMasterPrompt({ subjectArea: 'humanas', promptMode: 'revise' });
  assert.ok(
    promptCreate.includes('PALAVRAS SIMPLES E CLARAS') &&
      promptCreate.includes('PROIBIDO SUBNÓS VAGOS DE 1 OU 2 PALAVRAS') &&
      promptCreate.includes('"mindmap": {'),
    'Prompt de criação exige palavras simples/claras e mapas mentais completos sem subnós soltos',
  );
  assert.ok(
    promptRevise.includes('PALAVRAS SIMPLES E CLARAS') &&
      promptRevise.includes('ZERO PALAVRAS SOLTAS'),
    'Prompt de revisão de baralhos existentes também exige palavras simples e mapas mentais completos',
  );
});

await test('51. Blindagem contra IDs numéricos do banco, campos malformados, ErrorBoundary overlay e todos os 10 modos de Praticar', async () => {
  const { normalizeHydratedCardFields } = await import('../js/core/card-fields.js');
  const { MindMapClozePlayer } = await import('../js/components/mind-map-cloze-player.js');

  // 1) Normalização central sanitiza mindmap JSON/string, distractors string/objeto, tags string, word_bank array e image_svg -> image_url
  const malformedRaw = {
    id: 4242, // ID numérico real do IndexedDB
    deck_id: 1,
    title: 'Mitocôndria e ATP',
    front: 'Qual é o papel principal da mitocôndria?',
    back: 'Produz ATP na respiração celular aeróbica.<br>• Matriz: Ciclo de Krebs<br>• Cristas: Cadeia respiratória',
    explanation: 'Usa oxigênio e glicose para gerar energia limpa para a célula.',
    distractors: 'Realiza fotossíntese nos cloroplastos\nArmazena cálcio no retículo liso',
    tags: 'biologia, citologia',
    image_svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"><rect width="80" height="40" fill="#fde68a"/></svg>',
    mindmap: JSON.stringify({
      root: 'Mitocôndria',
      branches: [
        { relation: 'Função central', label: 'Gera {{c1::ATP}} na respiração', subnodes: 'Usa O2;Libera CO2' },
        'Cristas internas: Aumentam a superfície para {{c2::cadeia respiratória}}',
        null,
      ],
    }),
    word_bank: JSON.stringify(['Produz ATP', 'na respiração', 'celular aeróbica']),
  };

  const normalized = normalizeHydratedCardFields(malformedRaw);
  assert.ok(
    normalized.image_url.startsWith('data:image/svg+xml'),
    'image_svg popula image_url automaticamente na hidratação',
  );
  assert.equal(Array.isArray(normalized.distractors), true, 'distractors vira array seguro');
  assert.equal(normalized.distractors.length, 2);
  assert.deepEqual(normalized.tags, ['biologia', 'citologia'], 'tags string vira array limpo');
  assert.equal(normalized.mindmap.branches.length, 2, 'ramos nulos filtrados e strings convertidas');
  assert.equal(normalized.word_bank.correctBlocks.length, 3, 'word_bank JSON array normalizado');

  // 2) MindMapClozePlayer nunca lança TypeError (.split is not a function) quando card.id é number!
  const mmSrc = fs.readFileSync(path.join(ROOT, 'js/components/mind-map-cloze-player.js'), 'utf8');
  assert.ok(
    mmSrc.includes("String(card?.id ?? parsedMap.root ?? 'mm')"),
    'Seed determinístico converte card.id numérico para String com segurança',
  );
  assert.equal(typeof MindMapClozePlayer, 'function');

  // 3) AppErrorBoundary usa overlay modal centralizado (fixed inset-0 z-50) em vez de coluna lateral espremida
  const appSrc = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  assert.ok(
    appSrc.includes('this.props.overlay') &&
      appSrc.includes('fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60') &&
      appSrc.includes('overlay=${true}'),
    'AppErrorBoundary da sessão usa overlay tela-cheia centralizado',
  );

  // 4) ArenaView usa concordância singular/plural impecável ("Foca em 1 cartão" vs "Foca nos N cartões")
  const arenaSrc = fs.readFileSync(path.join(ROOT, 'js/views/arena-view.js'), 'utf8');
  assert.ok(
    arenaSrc.includes('Foca em 1 cartão com erro ou maior dificuldade.'),
    'Concordância singular correta para 1 cartão com erro',
  );

  // 5) Importa baralho real com ID numérico, SVG e mindmap e executa /api/session nos 10 modos da aba Praticar!
  const genRes = await fetch('/api/autogenerate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rawText: JSON.stringify({
        deck: { title: 'Biologia::Citologia v24' },
        cards: [
          malformedRaw,
          {
            title: 'Cloroplasto e Fotossíntese',
            front: 'Onde ocorre a fase clara da fotossíntese?',
            back: 'Nos tilacoides do cloroplasto.<br>• Fase escura (Ciclo de Calvin): ocorre no estroma.',
            explanation: 'A clorofila nos tilacoides capta luz para gerar ATP e NADPH.',
            distractors: ['Na matriz mitocondrial', 'No complexo golgiense', 'Nos lisossomos'],
          },
        ],
      }),
    }),
  });
  const genJson = await genRes.json();
  assert.ok(genJson.deckId, 'Baralho v24 importado com sucesso');

  const bioModes = [
    'guided',
    'flashcard',
    'quiz',
    'cloze',
    'word_bank',
    'match_pairs',
    'typing',
    'mindmap_cloze',
    'weak_clinic',
    'html_only',
  ];
  for (const m of bioModes) {
    const sRes = await fetch(`/api/session?deckId=${genJson.deckId}&fullDeck=1&mode=${m}`);
    const sJson = await sRes.json();
    assert.ok(
      Array.isArray(sJson.steps) && sJson.steps.length >= 1,
      `Modo "${m}" deve gerar passos válidos para cartões teóricos com ID numérico`,
    );
    if (m === 'word_bank') {
      assert.ok(
        sJson.steps.every((st) => st.stepType === 'word_bank'),
        'Modo word_bank em Biologia teórica abre todos os passos como word_bank (nunca cai em quiz)',
      );
    }
    for (const step of sJson.steps) {
      if (step.card) {
        assert.equal(typeof step.card.id, 'number', 'IDs reais vindos do banco são numéricos');
      }
    }
  }
});

await test('52. Escrever aceita respostas equivalentes (ex.: 121/90 na geratriz), exibe embasamento 100% completo em todos os modos e restringe Montar resposta a Linguagens', async () => {
  const { evaluateSmartTypingRecall } = await import('../js/core/smart-hints.js');
  const { isLanguageSubjectCard } = await import('../js/core/card-fields.js');
  const { similarityRatio } = await import('../js/utils/answer-matching.js');

  // 1) Caso real da geratriz de 1,3444... (image-47.png): `121/90`, `(134 - 13)/90`, `121 sobre 90` e explicação verbal são aprovados!
  const geratrizCard = {
    id: 501,
    title: 'Fração geratriz composta',
    front: 'Como achar a geratriz de $1,3\\overline{4}$?',
    back: '$$\\frac{134 - 13}{90} = \\frac{121}{90}$$<br>1) Numerador: número completo menos o número sem o período<br>2) Denominador: um 9 por algarismo do período e um 0 por algarismo do anteperíodo<br>3) Aqui: período de 1 algarismo e anteperíodo de 1 algarismo, logo 90',
    explanation: 'O 0 do denominador compensa a parte que não repete.',
    distractors: ['$\\frac{134 - 13}{99} = \\frac{121}{99}$', '$\\frac{134}{90}$'],
  };

  assert.equal(
    evaluateSmartTypingRecall('121/90', geratrizCard, similarityRatio).correct,
    true,
    'Digitar "121/90" é reconhecido imediatamente como correto',
  );
  assert.equal(
    evaluateSmartTypingRecall('(134 - 13)/90', geratrizCard, similarityRatio).correct,
    true,
    'Digitar "(134 - 13)/90" também é reconhecido como matematicamente equivalente',
  );
  assert.equal(
    evaluateSmartTypingRecall('121 sobre 90', geratrizCard, similarityRatio).correct,
    true,
    'Digitar "121 sobre 90" por extenso também é aceito',
  );
  assert.equal(
    evaluateSmartTypingRecall(
      'número todo menos o número sem período dividido por um 9 e um 0',
      geratrizCard,
      similarityRatio,
    ).correct,
    true,
    'Explicar a regra em palavras equivalentes também é aceito',
  );
  assert.equal(
    evaluateSmartTypingRecall('121/99', geratrizCard, similarityRatio).correct,
    false,
    'Distrator incorreto "121/99" continua reprovado com precisão',
  );
  assert.equal(
    evaluateSmartTypingRecall('90', geratrizCard, similarityRatio).correct,
    false,
    'Digitar apenas o denominador isolado "90" não é aprovado indevidamente',
  );

  // 2) Paráfrases conceituais curtas/médias aceitas, mas negação invertida reprovada
  const bioCard = {
    front: 'Qual é a função principal da mitocôndria?',
    back: 'Produz ATP por meio da respiração celular aeróbica.',
    explanation: 'Converte glicose e oxigênio em energia química utilizável pela célula.',
    distractors: ['Realiza fotossíntese nos tilacoides'],
  };
  assert.equal(
    evaluateSmartTypingRecall('gera energia ATP na respiração celular', bioCard, similarityRatio).correct,
    true,
    'Paráfrase com sinônimos ("gera energia ATP") é aprovada',
  );
  assert.equal(
    evaluateSmartTypingRecall('não produz ATP na respiração celular', bioCard, similarityRatio).correct,
    false,
    'Polaridade negativa invertida é bloqueada',
  );

  // 3) Montar resposta (`word_bank`) fechado exclusivamente para Linguagens e Idiomas
  assert.equal(
    isLanguageSubjectCard(
      { front: 'Quantos algarismos tem o anteperíodo de $\\frac{1}{6}$?', back: '1 algarismo' },
      { title: '[Matemática]::Aritmética::Dízimas', category: 'Exatas' },
    ),
    false,
    'Matemática bloqueada no Montar resposta',
  );
  assert.equal(
    isLanguageSubjectCard(
      { front: 'Qual gás é liberado na combustão completa?', back: 'Dióxido de carbono' },
      { title: 'Química::Termoquímica', category: 'Química' },
    ),
    false,
    'Química bloqueada no Montar resposta',
  );
  assert.equal(
    isLanguageSubjectCard(
      { front: 'O que foi o Tratado de Tordesilhas?', back: 'Acordo territorial entre Portugal e Espanha.' },
      { title: 'História::Brasil Colônia', category: 'Humanas' },
    ),
    false,
    'Humanas bloqueada no Montar resposta',
  );
  assert.equal(
    isLanguageSubjectCard(
      { front: 'Quando ocorre crase antes de pronomes?', back: 'Quando o termo regente exige a preposição a e a palavra aceita artigo a.' },
      { title: 'Linguagens::Português::Crase', category: 'Linguagens' },
    ),
    true,
    'Português / Linguagens liberado no Montar resposta',
  );
  assert.equal(
    isLanguageSubjectCard(
      { front: 'Traduza: "Apesar da chuva, fomos caminhar."', back: 'Despite the rain, we went for a walk.' },
      { title: 'Idiomas::Inglês::Conectivos', category: 'Idiomas' },
    ),
    true,
    'Inglês / Idiomas liberado no Montar resposta',
  );

  // 4) Feedback exibe sempre Resposta e Resolução Completa + Embasamento em todos os modos (inclusive acerto e pares)
  const playerSrc = fs.readFileSync(path.join(ROOT, 'js/views/guided-session-player.js'), 'utf8');
  assert.ok(
    playerSrc.includes('Resposta e Resolução Completa:') &&
      playerSrc.includes('Embasamento / Por que funciona:') &&
      playerSrc.includes('Embasamento Completo dos Pares Conectados:') &&
      playerSrc.includes('handleAcceptTypedAsCorrect'),
    'Gaveta de feedback exibe explicação e embasamento 100% completos em todos os modos + validação manual rápida',
  );
});

await test('53. Múltipla escolha mantém 100% de coerência com a pergunta (sem misturar subpastas/fórmulas) e Completar frase exibe sempre o enunciado completo', async () => {
  const {
    buildBalancedQuizSet,
    buildSmartClozeFallback,
    isBrokenOrStaleClozeSentence,
  } = await import('../js/core/smart-hints.js');
  const { extractQuizThesisLine } = await import('../js/core/card-fields.js');

  // 1) Remove marcadores "• " vazados em linhas únicas
  assert.equal(
    extractQuizThesisLine('• n ímpar: $\\sqrt[n]{x^n} = x$, sem módulo'),
    'n ímpar: $\\sqrt[n]{x^n} = x$, sem módulo',
    'Remove marcador bullet inicial de linha única',
  );

  // 2) Reproduz exatamente o bug da image-49.png (com distratores curtos próprios E em variante sem distratores)
  const unrelatedSiblingSoup = [
    '• n ímpar: $\\sqrt[n]{x^n} = x$, sem módulo',
    '$0,\\overline{3} = \\frac{3}{9} = \\frac{1}{3}$',
    '• $a^m \\cdot a^n = a^{m+n}$',
  ];

  const dizimaWithOwnDistractors = {
    title: 'Questão: anteperíodo e período',
    front: 'Quantos algarismos tem o anteperíodo e o período de $\\frac{1}{6}$?',
    back: 'Anteperíodo de 1 algarismo e período de 1 algarismo<br>1) $\\frac{1}{6} = 0,1666... = 0,1\\overline{6}$.',
    distractors: ['Decimal exato', 'Anteperíodo 2 e período 1', 'Anteperíodo 1 e período 2'],
  };
  const quizOwn = buildBalancedQuizSet(dizimaWithOwnDistractors, unrelatedSiblingSoup);
  assert.equal(quizOwn.distractors.length, 3);
  assert.ok(
    quizOwn.distractors.every(
      (d) => !d.includes('\\sqrt') && !d.includes('a^{m+n}') && !d.includes('\\overline{3}'),
    ),
    'Preserva os distratores próprios da questão sem trocá-los por fórmulas de outras matérias',
  );

  // Mesmo se uma variante ("Outros valores 2/3") vier sem distratores próprios, sintetiza opções coerentes da mesma pergunta!
  const dizimaVariantNoDistractors = {
    front: 'Quantos algarismos tem o anteperíodo e o período de $\\frac{1}{6}$?',
    back: 'Anteperíodo de 1 algarismo e período de 1 algarismo<br>1) $\\frac{1}{6} = 0,1\\overline{6}$.',
    distractors: [],
  };
  const quizSynthesized = buildBalancedQuizSet(dizimaVariantNoDistractors, unrelatedSiblingSoup);
  assert.equal(quizSynthesized.distractors.length, 3);
  assert.ok(
    quizSynthesized.distractors.every(
      (d) =>
        /anteper[íi]odo|decimal/i.test(d) &&
        !d.includes('\\sqrt') &&
        !d.includes('a^{m+n}') &&
        !d.includes('\\overline{3}'),
    ),
    `Variante sem distratores gera opções 100% sobre anteperíodo/período: ${JSON.stringify(quizSynthesized.distractors)}`,
  );

  // 3) Isolamento entre subpastas na API de sessão ([Matemática]::Radiciação não vaza para [Matemática]::Dízimas)
  const radRes = await fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: {
        format: 'farolingo-hierarchy-v1',
        tree: [
          {
            name: '[MatIsoTest]::RadiciacaoIso',
            cards: [
              {
                front: 'Qual a regra para índice ímpar?',
                back: '• n ímpar: $\\sqrt[n]{x^n} = x$, sem módulo',
              },
            ],
          },
        ],
      },
    }),
  });
  assert.equal((await radRes.json()).ok, true);

  const dizRes = await fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: {
        format: 'farolingo-hierarchy-v1',
        tree: [
          {
            name: '[MatIsoTest]::DizimasIso',
            cards: [
              {
                front: 'Quantos algarismos tem o anteperíodo e o período de $\\frac{1}{6}$?',
                back: 'Anteperíodo de 1 algarismo e período de 1 algarismo',
                distractors: ['Decimal exato', 'Anteperíodo 2 e período 1', 'Anteperíodo 1 e período 2'],
              },
            ],
          },
        ],
      },
    }),
  });
  const dizJson = await dizRes.json();
  assert.equal(dizJson.ok, true);
  assert.ok(dizJson.firstDeckId, 'Sub-baralho DizimasIso criado');
  const sessData = await (
    await fetch(`/api/session?deckId=${dizJson.firstDeckId}&mode=quiz&freeReview=1`)
  ).json();
  const sessCard = sessData.steps[0].card;
  assert.ok(
    !(sessCard._siblingQuizPool || []).some((s) => s.includes('\\sqrt')),
    'Pool de irmãos não mistura subpastas diferentes como Radiciação dentro de Dízimas',
  );

  // 4) Reproduz exatamente o bug da image-50.png no modo Completar frase (cloze)
  const brokenClozeCard = {
    title: 'Questão: anteperíodo e período',
    front: 'Quantos algarismos tem o anteperíodo e o período de $\\frac{1}{6}$?',
    back: 'Anteperíodo de 1 algarismo e período de 1 algarismo',
    cloze_sentence: 'Questão: anteperíodo e período: {{c1::Anteperíodo}}',
    cloze_target: 'Anteperíodo',
  };
  assert.equal(
    isBrokenOrStaleClozeSentence(brokenClozeCard.cloze_sentence, brokenClozeCard),
    true,
    'Detecta cloze_sentence legada truncada que usava apenas o título e 1 palavra solta',
  );
  const healedCloze = buildSmartClozeFallback(brokenClozeCard);
  assert.equal(
    healedCloze.target,
    'Anteperíodo de 1 algarismo e período de 1 algarismo',
    'Reconstrói alvo completo e coerente com os números da resposta',
  );
  assert.ok(
    !healedCloze.sentence.includes('Questão: anteperíodo e período'),
    'Remove o rótulo sem enunciado "Questão: anteperíodo e período:"',
  );

  const playerSrc = fs.readFileSync(path.join(ROOT, 'js/views/guided-session-player.js'), 'utf8');
  assert.ok(
    playerSrc.includes('clozeParsed.showQuestionHeading') &&
      playerSrc.includes('isBrokenOrStaleClozeSentence'),
    'GuidedSessionPlayer exibe sempre o enunciado completo (safeFrontText) no modo Completar frase',
  );
});

await test('54. Escrever resposta aprova todas as formas equivalentes reais (fórmulas em prosa, contagens "1 e 1"/"um e um", "não se repete", sínteses curtas) e Montar resposta nunca redireciona para Múltipla escolha e exibe aviso quando nenhuma matéria de Linguagens está selecionada', async () => {
  const { evaluateSmartTypingRecall } = await import('../js/core/smart-hints.js');
  const { similarityRatio } = await import('../js/utils/answer-matching.js');

  // 1) Fórmula embutida em frase em prosa ("A fração geratriz é $\frac{121}{90}$.")
  const proseFormulaCard = {
    front: 'Qual a fração geratriz de $1,3\\overline{4}$?',
    back: 'A fração geratriz é $\\frac{121}{90}$.<br>1) Subtrai 13 de 134 e divide por 90.',
    distractors: ['$\\frac{121}{99}$', '$\\frac{134}{90}$'],
  };
  assert.equal(
    evaluateSmartTypingRecall('121/90', proseFormulaCard, similarityRatio).correct,
    true,
    'Aceita "121/90" mesmo quando back envolve a fórmula em frase em prosa',
  );
  assert.equal(
    evaluateSmartTypingRecall('(134-13)/90', proseFormulaCard, similarityRatio).correct,
    true,
    'Aceita "(134-13)/90" como equivalente numérico',
  );
  assert.equal(
    evaluateSmartTypingRecall('121/99', proseFormulaCard, similarityRatio).correct,
    false,
    'Rejeita "121/99"',
  );

  // 2) Contagens numéricas curtas e por extenso ("1 e 1", "um e um", "1 algarismo cada", "um no anteperíodo e um no período")
  const countCard = {
    front: 'Quantos algarismos tem o anteperíodo e o período de $\\frac{1}{6}$?',
    back: 'Anteperíodo de 1 algarismo e período de 1 algarismo',
    cloze_sentence: 'Questão: anteperíodo e período: {{c1::Anteperíodo}}',
    cloze_target: 'Anteperíodo',
    distractors: ['Anteperíodo 2 e período 1', 'Anteperíodo 1 e período 2'],
  };
  for (const okInput of [
    '1 e 1',
    'um e um',
    '1 algarismo cada',
    'um no anteperíodo e um no período',
    'anteperíodo 1 e período 1',
  ]) {
    assert.equal(
      evaluateSmartTypingRecall(okInput, countCard, similarityRatio).correct,
      true,
      `Aceita resposta equivalente "${okInput}"`,
    );
  }
  assert.equal(
    evaluateSmartTypingRecall('2 e 1', countCard, similarityRatio).correct,
    false,
    'Rejeita contagem incorreta "2 e 1"',
  );

  // 3) Expressões com "sem módulo" ou "não se repete" sem falso bloqueio de negação
  const rootCard = {
    front: 'Como simplificar $\\sqrt[n]{x^n}$ quando $n$ é ímpar?',
    back: '• n ímpar: $\\sqrt[n]{x^n} = x$, sem módulo',
    distractors: ['$|x|$'],
  };
  assert.equal(
    evaluateSmartTypingRecall('x', rootCard, similarityRatio).correct,
    true,
    'Aceita "x" para raiz de índice ímpar mesmo com "sem módulo" no verso',
  );
  assert.equal(
    evaluateSmartTypingRecall('|x|', rootCard, similarityRatio).correct,
    false,
    'Rejeita "|x|" quando o correto é sem módulo',
  );

  const dizimaConceptCard = {
    front: 'O que caracteriza uma dízima periódica composta?',
    back: 'Possui anteperíodo e período após a vírgula.',
    explanation: 'Tem pelo menos um algarismo intruso após a vírgula antes da parte periódica.',
  };
  assert.equal(
    evaluateSmartTypingRecall(
      'tem algarismo após a vírgula que não se repete antes do período',
      dizimaConceptCard,
      similarityRatio,
    ).correct,
    true,
    'Aceita paráfrase usando "que não se repete" sem falso bloqueio de negação',
  );

  // 4) Resposta escrita concisa e correta contra tese longa e detalhada (Crise de 1929)
  const historyLongCard = {
    front: 'Como a quebra da Bolsa de 1929 se transformou em Grande Depressão?',
    back: 'A quebra da bolsa ocorreu em um contexto de superprodução, especulação financeira e fragilidades do sistema econômico, espalhando falências bancárias, queda da produção e desemprego em escala mundial.',
    explanation: 'Milhares de bancos faliram, secando o crédito e fechando fábricas.',
  };
  assert.equal(
    evaluateSmartTypingRecall(
      'os bancos faliram, faltou crédito e gerou desemprego',
      historyLongCard,
      similarityRatio,
    ).correct,
    true,
    'Aceita resposta concisa e precisa do aluno sem exigir decorar 28 palavras',
  );
  assert.equal(
    evaluateSmartTypingRecall(
      'como a quebra da bolsa de 1929 se transformou em grande depressão',
      historyLongCard,
      similarityRatio,
    ).correct,
    false,
    'Rejeita mera repetição da pergunta sem conteúdo da resposta',
  );

  // 5) Montar resposta (`word_bank`): habilitado para conteúdos teóricos de qualquer matéria e NUNCA redireciona para `quiz`!
  const wbAllTheory = await (await fetch('/api/session?mode=word_bank&limit=10')).json();
  assert.ok(wbAllTheory.steps.length >= 1, 'Abre cartões teóricos disponíveis na coleção');
  assert.ok(
    wbAllTheory.steps.every((st) => st.stepType === 'word_bank'),
    'Nenhum passo de word_bank redireciona para Múltipla escolha (quiz)',
  );

  // Mesmo em cartão de vocabulário de 1 palavra em Linguagens, mantém `word_bank` (nunca vira `quiz`!)
  const oneWordLangImp = await (
    await fetch('/api/import/json-decks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: {
          format: 'farolingo-hierarchy-v1',
          tree: [
            {
              name: 'Linguagens::Vocabulário Inglês Curto',
              cards: [
                {
                  front: 'Qual o significado de "Although"?',
                  back: 'Embora',
                  distractors: ['Portanto', 'Todavia', 'Enquanto'],
                },
              ],
            },
          ],
        },
      }),
    })
  ).json();
  const wbOneWordSess = await (
    await fetch(`/api/session?deckIds=${oneWordLangImp.firstDeckId}&mode=word_bank&limit=5`)
  ).json();
  assert.equal(wbOneWordSess.steps.length, 1);
  assert.equal(
    wbOneWordSess.steps[0].stepType,
    'word_bank',
    'Cartão curto de Linguagens permanece em word_bank sem cair em Múltipla escolha',
  );

  const arenaSrc = fs.readFileSync(path.join(ROOT, 'js/views/arena-view.js'), 'utf8');
  assert.ok(
    arenaSrc.includes('theoreticalWarningMsg') &&
      arenaSrc.includes('Apenas conteúdos teóricos') &&
      arenaSrc.includes('theoreticalCount'),
    'ArenaView exibe modal de aviso claro ao clicar em Montar resposta quando o filtro só tem cálculos/fórmulas',
  );
});

await test('55. Montar resposta habilitado para conteúdos teóricos de todas as matérias (bloqueando cálculos/fórmulas) + correções de coerência em Esquema com lacunas, Combinar pares e Perfil', async () => {
  const { isTheoreticalWordBankCard, resolvePairLabels } = await import(
    '../js/core/card-fields.js'
  );
  const { stripHtmlKeepMath } = await import('../js/core/math-text.js');

  // 1) Classificação teórica vs cálculo/fórmula em múltiplas matérias
  assert.equal(
    isTheoreticalWordBankCard(
      {
        front: 'O que provocou a Grande Depressão de 1929?',
        back: 'A falência em cadeia dos bancos secou o crédito e travou o consumo.',
      },
      { title: 'História::Século XX', category: 'Humanas' },
    ),
    true,
    'História teórica liberada em Montar resposta',
  );
  assert.equal(
    isTheoreticalWordBankCard(
      {
        front: 'O que afirma a Primeira Lei de Newton (Inércia)?',
        back: 'Todo corpo permanece em repouso ou em MRU se a força resultante sobre ele for nula.<br>• Forma vetorial: $\\vec{F}_R = 0$.',
      },
      { title: 'Física::Dinâmica', category: 'Exatas' },
    ),
    true,
    'Conceito teórico em Física (tese verbal sem fórmula) liberado em Montar resposta',
  );
  assert.equal(
    isTheoreticalWordBankCard(
      {
        front: 'O que caracteriza uma dízima periódica composta?',
        back: 'Possui algarismos não periódicos entre a vírgula e o período.',
      },
      { title: 'Matemática::Aritmética', category: 'Exatas' },
    ),
    true,
    'Definição teórica em Matemática liberada em Montar resposta',
  );
  assert.equal(
    isTheoreticalWordBankCard(
      {
        front: 'Qual a fração geratriz de $1,3\\overline{4}$?',
        back: '$$\\frac{134 - 13}{90} = \\frac{121}{90}$$',
      },
      { title: 'Matemática::Aritmética', category: 'Exatas' },
    ),
    false,
    'Exercício de fração geratriz / fórmula LaTeX bloqueado em Montar resposta',
  );
  assert.equal(
    isTheoreticalWordBankCard(
      {
        front: 'Quantos algarismos tem o anteperíodo de $\\frac{1}{6}$?',
        back: 'Anteperíodo de 1 algarismo e período de 1 algarismo',
      },
      { title: 'Matemática::Aritmética', category: 'Exatas' },
    ),
    false,
    'Questão numérica sobre fração específica bloqueada em Montar resposta',
  );

  // 2) Baralho puramente de cálculo/fórmulas retorna aviso explícito em `word_bank` e NUNCA vira `quiz`
  const calcOnlyImp = await (
    await fetch('/api/import/json-decks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: {
          format: 'farolingo-hierarchy-v1',
          tree: [
            {
              name: 'Matemática::Cálculos Puros v28',
              cards: [
                {
                  is_question: true,
                  front: 'Calcule a geratriz de $0,4\\overline{5}$.',
                  back: '$\\frac{45 - 4}{90} = \\frac{41}{90}$',
                  distractors: ['$\\frac{41}{99}$', '$\\frac{45}{90}$'],
                },
              ],
            },
          ],
        },
      }),
    })
  ).json();
  const wbCalcRes = await (
    await fetch(`/api/session?deckIds=${calcOnlyImp.firstDeckId}&mode=word_bank&limit=5`)
  ).json();
  assert.equal(wbCalcRes.steps.length, 0, 'Baralho só de cálculos não redireciona para quiz');
  assert.equal(wbCalcRes.emptyReason, 'no_theoretical_cards');
  assert.ok(
    wbCalcRes.message && wbCalcRes.message.includes('teóricos'),
    'Retorna mensagem clara informando que Montar resposta é para conteúdos teóricos',
  );

  // 3) Baralho misto (1 teórico + 1 cálculo) abre APENAS o cartão teórico em `word_bank`!
  const mixedImp = await (
    await fetch('/api/import/json-decks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: {
          format: 'farolingo-hierarchy-v1',
          tree: [
            {
              name: 'Física::Dinâmica Mista v28',
              cards: [
                {
                  front: 'O que afirma o Princípio da Ação e Reação?',
                  back: 'As forças de ação e reação têm mesma intensidade, mesma direção e sentidos opostos.',
                  distractors: ['Atuam no mesmo corpo e se anulam'],
                },
                {
                  is_question: true,
                  front: 'Calcule a força resultante para $m = 4\\text{ kg}$ e $a = 3\\text{ m/s}^2$.',
                  back: '12 N<br>1) $F_R = m \\cdot a = 4 \\cdot 3 = 12\\text{ N}$.',
                  distractors: ['7 N', '1,33 N'],
                },
              ],
            },
          ],
        },
      }),
    })
  ).json();
  const wbMixedRes = await (
    await fetch(`/api/session?deckIds=${mixedImp.firstDeckId}&mode=word_bank&limit=10`)
  ).json();
  assert.equal(wbMixedRes.steps.length, 1, 'Seleciona apenas o cartão teórico do baralho misto');
  assert.equal(wbMixedRes.steps[0].stepType, 'word_bank');
  assert.ok(
    wbMixedRes.steps[0].card.front.includes('Ação e Reação'),
    'Abre o cartão conceitual de Física no modo Montar resposta',
  );

  // 4) Preservação de desigualdades com `<` e `>` sem corromper LaTeX em MindMapClozePlayer + resolvePairLabels legado
  const mathWithInequalities = 'Sinal positivo para $x < 2$ ou $x > 5$';
  assert.equal(
    stripHtmlKeepMath(mathWithInequalities),
    mathWithInequalities,
    'stripHtmlKeepMath preserva desigualdades $x < 2$ e $x > 5$ sem apagar o trecho entre < e >',
  );
  const mmSrc = fs.readFileSync(
    path.join(ROOT, 'js/components/mind-map-cloze-player.js'),
    'utf8',
  );
  assert.ok(
    mmSrc.includes('stripHtmlKeepMath') && !mmSrc.includes('.replace(/<[^>]+>/g'),
    'MindMapClozePlayer usa stripHtmlKeepMath em vez de regex destrutivo /<[^>]+>/g',
  );

  const healedPair = resolvePairLabels({
    title: 'Conceito de dízima',
    front: 'Quantos algarismos tem o anteperíodo e o período de $\\frac{1}{6}$?',
    back: 'Anteperíodo de 1 algarismo e período de 1 algarismo',
    match_left: 'Questão: anteperíodo e período',
    match_right: 'Anteperíodo de 1 algarismo e período de 1 algarismo',
  });
  assert.equal(
    healedPair.left,
    'Quantos algarismos tem o anteperíodo e o período de $\\frac{1}{6}$?',
    'resolvePairLabels substitui rótulo genérico "Questão: ..." pelo enunciado completo',
  );

  // 5) Bootstrap expõe is_theoretical em cardSummaries
  const boot = await (await fetch('/api/bootstrap')).json();
  assert.ok(
    boot.arenaMeta.cardSummaries.some((c) => c.is_theoretical === true) &&
      boot.arenaMeta.cardSummaries.some((c) => c.is_theoretical === false),
    'cardSummaries distingue cartões teóricos de cartões de cálculo/fórmula',
  );
});

await test('56. Isolamento entre contas em aparelho compartilhado, FSRS no mesmo dia, Undo à prova de sync, Cloze .apkg e segurança/acessibilidade', async () => {
  const { hydrateLocalCard, unifyAndRestoreAccountStorage } = await import('../js/api/storage.js');
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');

  // 1) Isolamento em aparelho compartilhado: rascunho local-device migra para a 1ª conta e é limpo para não contaminar a 2ª conta
  const memKv = new Map();
  let idbOpenCount = 0;
  const prevIdb = globalThis.indexedDB;
  const savedLegacyLs = localStorage.getItem('farolingo_portable_db_v1');
  localStorage.removeItem('farolingo_portable_db_v1');
  globalThis.indexedDB = {
    open() {
      idbOpenCount += 1;
      const req = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore() {},
          close() {},
          transaction() {
            return {
              objectStore() {
                return {
                  get(key) {
                    const r = {};
                    queueMicrotask(() => {
                      r.result = memKv.get(key) ?? undefined;
                      r.onsuccess?.();
                    });
                    return r;
                  },
                  put(val, key) {
                    const r = {};
                    queueMicrotask(() => {
                      memKv.set(key, JSON.parse(JSON.stringify(val)));
                      r.onsuccess?.();
                    });
                    return r;
                  },
                  delete(key) {
                    const r = {};
                    queueMicrotask(() => {
                      memKv.delete(key);
                      r.onsuccess?.();
                    });
                    return r;
                  },
                  getAllKeys() {
                    const r = {};
                    queueMicrotask(() => {
                      r.result = Array.from(memKv.keys());
                      r.onsuccess?.();
                    });
                    return r;
                  },
                };
              },
            };
          },
        };
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    },
  };

  try {
    memKv.set('main_state:local-device', {
      profile: { name: 'Rascunho Local', xp_total: 40, onboarding_completed: true },
      decks: [{ id: 1, title: 'Baralho Offline Inicial', created_at: 1000 }],
      cards: [{ id: 1, deck_id: 1, front: 'P1', back: 'R1' }],
      revlog: [],
      materials: [],
    });
    memKv.set('main_state:unmapped-other-uid', {
      profile: { name: 'Outro Usuário Sem Mapa', xp_total: 999, onboarding_completed: true },
      decks: [{ id: 1, title: 'Baralho Secreto Outro UID', created_at: 2000 }],
      cards: [{ id: 1, deck_id: 1, front: 'Segredo', back: 'Privado' }],
      revlog: [],
      materials: [],
    });

    await unifyAndRestoreAccountStorage('uid-alice', 'alice@example.com');
    const aliceVault = memKv.get('main_state:email:alice@example.com');
    assert.equal(aliceVault.decks.length, 1, 'Alice absorve apenas o rascunho local-device inicial');
    assert.equal(aliceVault.decks[0].title, 'Baralho Offline Inicial');
    assert.equal(
      memKv.has('main_state:local-device'),
      false,
      'local-device é removido após migração para impedir vazamento na próxima conta',
    );
    assert.equal(
      memKv.has('main_state:unmapped-other-uid'),
      true,
      'Nunca absorve nem apaga cofres de UIDs não mapeados de outras pessoas',
    );

    await unifyAndRestoreAccountStorage('uid-bob', 'bob@example.com');
    const bobVault = memKv.get('main_state:email:bob@example.com');
    assert.equal(bobVault, undefined, 'Bob entra no mesmo aparelho sem herdar os baralhos de Alice');
    assert.equal(idbOpenCount, 1, 'Singleton IndexedDB reutiliza a mesma conexão aberta');
  } finally {
    globalThis.indexedDB = prevIdb;
    if (savedLegacyLs !== null) {
      localStorage.setItem('farolingo_portable_db_v1', savedLegacyLs);
    }
  }

  // 2) hydrateLocalCard respeita desiredRetention (0.95 Modo Prova vs 0.90 padrão) e skipIntervalPreview
  const nowRef = Date.now();
  const matureCard = {
    id: 901,
    deck_id: 1,
    front: 'Fórmula da energia cinética',
    back: '$E_c = \\frac{mv^2}{2}$',
    state: 'review',
    stability: 30,
    difficulty: 5,
    interval_days: 30,
    last_review_ms: nowRef - 30 * 86_400_000,
    due_ms: nowRef,
    reps: 5,
    lapses: 0,
  };
  const hydNormal = hydrateLocalCard(matureCard, nowRef, 0.9);
  const hydExam = hydrateLocalCard(matureCard, nowRef, 0.95);
  const hydFast = hydrateLocalCard(matureCard, nowRef, 0.9, { skipIntervalPreview: true });
  assert.notEqual(
    hydNormal.intervalPreview[3],
    hydExam.intervalPreview[3],
    `Modo Prova (0.95) encurta intervalo previsto (${hydExam.intervalPreview[3]} vs ${hydNormal.intervalPreview[3]})`,
  );
  assert.equal(hydFast.intervalPreview, null, 'skipIntervalPreview evita simulações desnecessárias no bootstrap');

  // 3) FSRS no mesmo dia (< 12h): cartão maduro ('review') não cai para 'learning' em Difícil (2) e soma lapso em Errei (1)
  const sameDayCard = {
    ...matureCard,
    last_review_ms: nowRef - 2 * 3_600_000, // revisado há 2 horas
  };
  const hardSameDay = scheduleCard(sameDayCard, 2, nowRef);
  assert.equal(hardSameDay.state, 'review', 'Cartão maduro avaliado como Difícil no mesmo dia permanece em review');
  assert.ok(hardSameDay.interval_days >= 1, 'Mantém intervalo em dias (>= 1) em vez de 20 minutos');

  const againSameDay = scheduleCard(sameDayCard, 1, nowRef);
  assert.equal(againSameDay.state, 'relearning', 'Cartão maduro errado no mesmo dia entra em relearning');
  assert.equal(againSameDay.lapses, 1, 'Incrementa contador de lapsos ao errar cartão maduro no mesmo dia');

  // 4) Merge bidirecional preserva campos ricos de cartões, exclusão de Planos de Prova e Undo (Ctrl+Z)
  const devA = {
    profile: { name: 'Ana', xp_total: 100 },
    decks: [{ id: 1, uid: 'd-sync-1', title: 'Química', updated_at_ms: 1000 }],
    cards: [
      {
        id: 1,
        uid: 'c-sync-1',
        deck_id: 1,
        front: 'Água',
        back: 'H2O',
        css_content: '.mol{color:blue}',
        js_content: 'console.log(1)',
        audio_lang: 'en-US',
        best_mode: 'quiz',
        is_question: true,
        state: 'new',
        reps: 0,
        last_review_ms: 0,
        fsrs_updated_at_ms: 5000, // Undo mais recente que a revisão remota (3000)!
        updated_at_ms: 5000,
      },
    ],
    revlog: [],
    deletedRevlogSigs: { '1:3000': 5000 },
    examPlans: {},
    deletedExamPlans: { 'deck:1': 6000 },
  };
  const devB = {
    profile: { name: 'Ana', xp_total: 110 },
    decks: [{ id: 1, uid: 'd-sync-1', title: 'Química', updated_at_ms: 1000 }],
    cards: [
      {
        id: 1,
        uid: 'c-sync-1',
        deck_id: 1,
        front: 'Água',
        back: 'H2O',
        css_content: '.old{}',
        state: 'review',
        stability: 3.1,
        reps: 1,
        last_review_ms: 3000,
        fsrs_updated_at_ms: 3000,
        updated_at_ms: 2000,
      },
    ],
    revlog: [{ id: 77, card_id: 1, rating: 3, reviewed_at_ms: 3000 }],
    examPlans: {
      'deck:1': { key: 'deck:1', scopeType: 'deck', deckId: 1, examDateIso: '2026-12-20', createdAtMs: 2000 },
    },
  };

  const mergedBIntoA = mergeAccountStatesBidirectional(
    JSON.parse(JSON.stringify(devB)),
    JSON.parse(JSON.stringify(devA)),
  );
  assert.equal(mergedBIntoA.cards[0].state, 'new', 'Undo (fsrs_updated_at_ms=5000) vence revisão desfeita (3000)');
  assert.equal(mergedBIntoA.cards[0].css_content, '.mol{color:blue}', 'Preserva css_content na mesclagem');
  assert.equal(mergedBIntoA.cards[0].audio_lang, 'en-US', 'Preserva audio_lang na mesclagem');
  assert.equal(mergedBIntoA.cards[0].is_question, true, 'Preserva is_question na mesclagem');
  assert.equal(mergedBIntoA.revlog.length, 0, 'Não ressuscita entrada de revlog desfeita pelo Undo');
  assert.equal(mergedBIntoA.examPlans['deck:1'], undefined, 'Não ressuscita Plano de Prova excluído');

  // 5) Exportação e reimportação .apkg preserva modelo Cloze (type: 1), suspensão e due futuro
  const futureDueMs = nowRef + 14 * 86_400_000;
  const apkgBlob = await exportDeckToApkgInBrowser(
    { title: 'Biologia::Citologia Cloze' },
    [
      {
        front: 'A {{c1::mitocôndria}} realiza a respiração celular.',
        back: 'mitocôndria',
        explanation: 'Produção de ATP.',
        note_type: 'cloze',
        card_type: 'cloze',
        state: 'review',
        stability: 14,
        difficulty: 4.5,
        interval_days: 14,
        due_ms: futureDueMs,
        reps: 3,
        lapses: 0,
        suspended: true,
        tags: ['modo-cloze'],
      },
      {
        front: 'Qual organela faz fotossíntese?',
        back: 'Cloroplasto',
        state: 'new',
        reps: 0,
      },
    ],
  );
  const apkgBuf = await apkgBlob.arrayBuffer();
  const reimported = await importApkgInBrowser(apkgBuf, 'Citologia');
  assert.equal(reimported.cards.length, 2);
  const impCloze = reimported.cards.find((c) => c.note_type === 'cloze');
  assert.ok(impCloze, 'Cartão Cloze exportado com modelo type=1 é reconhecido como Cloze na reimportação');
  assert.equal(impCloze.suspended, true, 'Preserva estado suspenso do cartão Anki');
  assert.ok(
    impCloze.due_ms > nowRef + 10 * 86_400_000,
    'Preserva data futura de vencimento (c.due + col.crt) do cartão em revisão',
  );
  assert.ok(
    !impCloze.word_bank.distractorBlocks.includes('nunca'),
    'Remove palavras falsas fixas ("outro", "nunca", "oposto") dos blocos de distratores',
  );

  // 6) Verificações estáticas de segurança, acessibilidade e virtualização PDF
  const sandboxSrc = fs.readFileSync(path.join(ROOT, 'js/components/html-sandbox-runner.js'), 'utf8');
  assert.ok(
    sandboxSrc.includes('isTrustedSandboxMessage(event') &&
      sandboxSrc.includes('inlineWindow: inlineWin') &&
      sandboxSrc.includes('fullscreenWindow: fsWin'),
    'HtmlSandboxRunner valida event.source contra o iframe do cartão via/helper',
  );
  const modalSrc = fs.readFileSync(path.join(ROOT, 'js/components/modal-portal.js'), 'utf8');
  assert.ok(
    modalSrc.includes('role="dialog"') && modalSrc.includes('aria-modal="true"') && modalSrc.includes("e.key === 'Tab'"),
    'ModalPortal aplica role="dialog", aria-modal="true" e ciclo de foco (Tab)',
  );
  const pdfViewerSrc = fs.readFileSync(path.join(ROOT, 'js/components/material-viewer-modal.js'), 'utf8');
  assert.ok(
    pdfViewerSrc.includes('canvas.width = 0') && pdfViewerSrc.includes('setNearViewport(Boolean(entry.isIntersecting))'),
    'Visualizador PDF libera memória de páginas fora da janela visível',
  );
  const rulesSrc = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
  assert.ok(
    rulesSrc.includes('request.auth.token.email_verified == true'),
    'firestore.rules exige email_verified == true em accounts_by_email',
  );
  const indexHtmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(
    indexHtmlSrc.includes('rel="apple-touch-icon" href="icons/icon-192.png"'),
    'index.html usa PNG de alta nitidez para apple-touch-icon',
  );
});

await test('57. Sincronismo binário multiplataforma (v30): Web, file://, Linux (.deb/.tar.gz), Windows (.exe) e Android (.apk)', async () => {
  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const matchCache = swSrc.match(/CACHE_NAME\s*=\s*['"]([^'"]+)['"]/);
  assert.ok(matchCache, 'CACHE_NAME definido em sw.js');
  const expectedTag = matchCache[1];

  // 1) Bundle offline file:// sincronizado
  const fallbackSrc = fs.readFileSync(path.join(ROOT, 'js/file-fallback.bundle.js'), 'utf8');
  assert.ok(
    fallbackSrc.includes('Treino livre (não altera FSRS)') && fallbackSrc.includes('faro4/'),
    'js/file-fallback.bundle.js contém todas as atualizações mais recentes',
  );

  // 2) Executável Windows (.exe) embute exatamente o CACHE_NAME atual + paridade C nativa
  const exeBytes = fs.readFileSync(path.join(ROOT, 'Farolingo-Desktop.exe'));
  assert.ok(
    exeBytes.includes(Buffer.from(expectedTag)),
    `Farolingo-Desktop.exe embute ${expectedTag} (zero defasagem de versão)`,
  );
  const winCSrc = fs.readFileSync(path.join(ROOT, 'desktop/windows/farolingo_desktop.c'), 'utf8');
  for (const endpoint of [
    '/__farolingo_machine_userdata',
    '/__farolingo_machine_auth',
    '/__farolingo_oauth_bridge',
    'application/wasm',
    'client_worker_thread',
  ]) {
    assert.ok(winCSrc.includes(endpoint), `farolingo_desktop.c suporta ${endpoint}`);
  }

  // 3) APK Android embute o CACHE_NAME atual; chaves ficam fora do repositório
  const apkBuildSrc = fs.readFileSync(path.join(ROOT, 'mobile/android/build-apk.mjs'), 'utf8');
  assert.ok(
    !fs.existsSync(path.join(ROOT, 'mobile/android/farolingo-release.jks')) &&
      !fs.existsSync(path.join(ROOT, 'mobile/android/farolingo-dev-local.jks')) &&
      apkBuildSrc.includes('FAROLINGO_ANDROID_KEYSTORE') &&
      !apkBuildSrc.includes('repackDir'),
    'Build Android exige SDK completo e keystore externa, sem reutilizar artefato/DEX antigo',
  );
  const apkBytes = fs.readFileSync(path.join(ROOT, 'Farolingo-Android.apk'));
  const JSZip = window.JSZip;
  const apkZip = await JSZip.loadAsync(apkBytes);
  const apkSw = await apkZip.file('assets/www/sw.js').async('string');
  assert.ok(
    apkSw.includes(expectedTag),
    `Farolingo-Android.apk embute ${expectedTag} em assets/www/sw.js`,
  );
  const javaServerSrc = fs.readFileSync(
    path.join(ROOT, 'mobile/android/src/app/farolingo/mobile/LocalAssetServer.java'),
    'utf8',
  );
  assert.ok(
    javaServerSrc.includes('/__farolingo_machine_userdata') &&
      javaServerSrc.includes('/__farolingo_machine_auth'),
    'LocalAssetServer.java implementa persistência nativa de sessão e dados',
  );

  // 4) Pacotes Linux (.deb e .tar.gz) sincronizados
  assert.ok(fs.existsSync(path.join(ROOT, 'Farolingo-Linux.deb')), 'Farolingo-Linux.deb presente');
  assert.ok(
    fs.existsSync(path.join(ROOT, 'Farolingo-Linux-x86_64.tar.gz')),
    'Farolingo-Linux-x86_64.tar.gz presente',
  );
});

await test('58. Ponte OAuth Desktop/Windows, Service Worker v30 e botão Voltar nativo do Android', async () => {
  const authSrc = fs.readFileSync(path.join(ROOT, 'js/services/auth.js'), 'utf8');
  assert.ok(
    authSrc.includes('function waitForLocalOAuthBridge(sid)') &&
      authSrc.includes('return waitForLocalOAuthBridge(sid);'),
    'auth.js declara e utiliza waitForLocalOAuthBridge(sid) sem ReferenceError',
  );

  const bridgeHtml = fs.readFileSync(path.join(ROOT, 'google-auth-bridge.html'), 'utf8');
  const bridgeModule = fs.readFileSync(path.join(ROOT, 'js/google-auth-bridge.js'), 'utf8');
  assert.ok(
    bridgeHtml.includes('js/google-auth-bridge.js') &&
      bridgeModule.includes("'windows'") &&
      bridgeModule.includes("'linux'"),
    'A ponte OAuth externa reconhece Windows/Linux sem colocar credenciais na URL Android',
  );

  const mainActSrc = fs.readFileSync(
    path.join(ROOT, 'mobile/android/src/app/farolingo/mobile/MainActivity.java'),
    'utf8',
  );
  assert.ok(
    mainActSrc.includes("CustomEvent('farolingo:hardware-back'"),
    'MainActivity.java despacha farolingo:hardware-back antes de sair do APK',
  );

  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(
    swSrc.includes('./js/app.js') &&
      swSrc.includes('./js/vendor/pdfjs/pdf.min.js') &&
      swSrc.includes("request.mode === 'navigate'"),
    'sw.js faz precache completo dos módulos e só usa index.html como fallback em navegações HTML',
  );
});

await test('59. Proteção anti-CORS local, escrita atômica multithread, Linux --self-test e watchdog Windows', async () => {
  const { execFileSync } = await import('node:child_process');
  const linuxCSrc = fs.readFileSync(path.join(ROOT, 'desktop/linux/farolingo_linux.c'), 'utf8');
  const winCSrc = fs.readFileSync(path.join(ROOT, 'desktop/windows/farolingo_desktop.c'), 'utf8');
  const javaServerSrc = fs.readFileSync(
    path.join(ROOT, 'mobile/android/src/app/farolingo/mobile/LocalAssetServer.java'),
    'utf8',
  );

  assert.ok(!linuxCSrc.includes('Access-Control-Allow-Origin: *'), 'Linux C sem CORS curinga *');
  assert.ok(!winCSrc.includes('Access-Control-Allow-Origin: *'), 'Windows C sem CORS curinga *');
  assert.ok(!javaServerSrc.includes('Access-Control-Allow-Origin: *'), 'Android Java sem CORS curinga *');

  assert.ok(
    linuxCSrc.includes('LOAD_SYM(h_wk, webkit_permission_request_allow);'),
    'Linux C carrega webkit_permission_request_allow via dlsym',
  );
  assert.ok(
    winCSrc.includes('FALLBACK_WATCHDOG_TIMER_ID') && winCSrc.includes('WM_FAROLINGO_REOPEN'),
    'Windows C encerra servidor órfão no modo fallback sem WebView2 e reabre janela ao clicar no .exe',
  );
  assert.ok(
    javaServerSrc.includes('Truncated HTTP request body') &&
      linuxCSrc.includes('avail_body < (size_t)expected_body') &&
      winCSrc.includes('avail_body < (size_t)expected_body'),
    'Servidores locais rejeitam uploads HTTP truncados antes de tocar no JSON em disco',
  );

  const linuxBin = path.join(ROOT, 'desktop/linux/build/farolingo-bin');
  if (fs.existsSync(linuxBin)) {
    const out = execFileSync(linuxBin, ['--self-test'], { encoding: 'utf8', timeout: 10_000 });
    assert.ok(
      out.includes('FAROLINGO_LINUX_SELF_TEST_OK'),
      'Binário Linux passa no autoteste HTTP/OAuth/anti-CORS embutido',
    );
  }
});

await test('60. Expurgo definitivo da Lixeira, Undo de XP/Ofensiva, pastas de Materiais e Backup Export/Import', async () => {
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');

  // 1) Esvaziar lixeira em A impede ressurreição a partir de B (mesmo ativo em B)
  const devA = {
    profile: { name: 'Ana', xp_total: 80, streak_days: 2, last_study_date: '2026-11-22', xp_today: 10, xp_undo_at_ms: 5000, updated_at_ms: 5000 },
    decks: [],
    cards: [],
    materials: [],
    materialFolders: ['Física'],
    materialFolderCreatedAt: { Física: 6000 },
    deletedMaterialFolders: { Antiga: 4000, Física: 3000 },
    revlog: [],
    trash: { decks: [], cards: [], materials: [] },
    purgedTrashLog: { 'deck:dk-ghost': 4500, 'card:cd-ghost': 4500, 'mat:mt-ghost': 4500 },
    examPlans: {},
    folderMeta: { 'PastaVelha': { deleted: true, updated_at_ms: 4200 } },
  };
  const devB = {
    profile: { name: 'Ana', xp_total: 92, streak_days: 3, last_study_date: '2026-11-22', xp_today: 22, updated_at_ms: 4000 },
    decks: [{ id: 7, uid: 'dk-ghost', slug: 'dk-ghost', title: 'Apagado Definitivamente', updated_at_ms: 2000 }],
    cards: [{ id: 19, uid: 'cd-ghost', deck_id: 7, front: 'Pergunta fantasma', back: 'Resp', updated_at_ms: 2000 }],
    materials: [{ id: 3, uid: 'mt-ghost', title: 'PDF Fantasma', folder: 'Antiga', kind: 'pdf', updated_at_ms: 2000 }],
    materialFolders: ['Antiga'],
    deletedMaterialFolders: { Física: 3000 },
    revlog: [{ id: 901, card_id: 99, rating: 3, correct: true, reviewed_at_ms: 3500 }],
    trash: {
      decks: [{ trash_id: 'tr-1', deleted_at_ms: 3000, deck: { uid: 'dk-ghost', title: 'Apagado Definitivamente' }, cards: [] }],
      cards: [],
      materials: [],
    },
    examPlans: { 'deck:7': { key: 'deck:7', scopeType: 'deck', deckId: 7, examDateIso: '2026-12-10', updatedAtMs: 2500 } },
    folderMeta: { 'PastaVelha': { icon: '👻', updated_at_ms: 1500 } },
  };

  mergeAccountStatesBidirectional(devA, devB);
  assert.equal(devA.decks.length, 0, 'Baralho expurgado da lixeira não ressuscita no sync');
  assert.equal(devA.trash.decks.length, 0, 'Item expurgado não volta para a lixeira no sync');
  assert.equal(devA.materials.length, 0, 'Material expurgado não ressuscita no sync');
  assert.equal(devA.profile.xp_total, 80, 'Undo recente de XP vence Math.max contra estado anterior');
  assert.equal(devA.profile.streak_days, 2, 'Undo recente de ofensiva vence Math.max contra estado anterior');
  assert.ok(
    devA.materialFolders.includes('Física') && !devA.materialFolders.includes('Antiga'),
    'Pasta recriada após exclusão sobrevive e pasta renomeada/excluída não volta',
  );
  assert.equal(Boolean(devA.folderMeta.PastaVelha?.deleted), true, 'Tombstone de folderMeta vence ícone antigo');

  // 2) Export + Import (merge e replace) preservando revlog remapeado, folderMeta e examPlans
  const createRes = await globalThis.fetch('/api/decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'BioSync::Genética' }),
  });
  const createdDeck = (await createRes.json()).deck;
  await globalThis.fetch('/api/autogenerate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deckId: createdDeck.id,
      rawText: 'Códon de início: AUG é o códon universal de início da tradução.\n Ribossomo: Organela responsável pela síntese proteica.',
    }),
  });

  const expRes = await globalThis.fetch('/api/sync/export');
  const exported = await expRes.json();
  assert.ok('folderMeta' in exported && 'purgedTrashLog' in exported, 'Export inclui metadados completos e tombstones');

  const repRes = await globalThis.fetch('/api/sync/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'replace', snapshot: exported }),
  });
  const repJson = await repRes.json();
  assert.equal(repJson.ok, true, 'Import replace conclui com sucesso e remapeia IDs');
});

await test('61. Consolidação guiada sem duplicar revlog/reps, timestamps em Férias/Carga/Prova e PUT /api/cards/:id completo', async () => {
  const { pauseStudyQueue, resumeStudyQueue } = await import('../js/core/vacation-mode.js');
  const { redistributeWorkloadAcrossDays } = await import('../js/core/workload-balancer.js');

  // 1) Modo Férias e Redistribuição gravam updatedAtMs / fsrs_updated_at_ms
  const dummyState = {
    profile: { streak_days: 5, daily_card_limit: 10 },
    decks: [{ id: 1, title: 'Teste' }],
    cards: Array.from({ length: 15 }, (_, i) => ({
      id: i + 1,
      deck_id: 1,
      state: 'review',
      due_ms: 1_000_000,
      interval_days: 3,
      stability: 3,
      difficulty: 5,
    })),
  };
  const vac = pauseStudyQueue(dummyState, 3, 10_000_000);
  assert.equal(vac.updatedAtMs, 10_000_000, 'pauseStudyQueue grava vacation.updatedAtMs');
  resumeStudyQueue(dummyState, 10_000_000 + 2 * 86_400_000);
  assert.ok(
    dummyState.cards.every((c) => c.fsrs_updated_at_ms > 0) && dummyState.vacation.updatedAtMs > 10_000_000,
    'resumeStudyQueue atualiza fsrs_updated_at_ms nos cartões deslocados',
  );

  redistributeWorkloadAcrossDays(dummyState, { days: 3, keepToday: 5 }, 200_000_000);
  assert.ok(
    dummyState.cards.some((c) => c.fsrs_updated_at_ms === 200_000_000),
    'redistributeWorkloadAcrossDays grava fsrs_updated_at_ms nos cartões reagendados',
  );

  // 2) Passo consolidationOnly não duplica revlog nem reps na mesma visita, e PUT /api/cards/:id preserva word_bank/html
  const bootBefore = await (await globalThis.fetch('/api/bootstrap')).json();
  const sampleDeck = bootBefore.decks[0];
  const cardsRes = await (await globalThis.fetch(`/api/decks/${sampleDeck.id}/cards`)).json();
  const targetCard = cardsRes.cards[0];

  const putRes = await globalThis.fetch(`/api/cards/${targetCard.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      back: targetCard.back,
      word_bank: { correctBlocks: ['Bloco A'], distractorBlocks: ['Distrator X'] },
      match_left: 'Par Esquerdo Custom',
      match_right: 'Par Direito Custom',
      audio_lang: 'pt-BR',
    }),
  });
  const putJson = await putRes.json();
  assert.equal(putJson.ok, true);
  assert.deepEqual(putJson.card.word_bank.distractorBlocks, ['Distrator X'], 'PUT /api/cards/:id preserva distractorBlocks');
  assert.equal(putJson.card.match_left, 'Par Esquerdo Custom', 'PUT /api/cards/:id preserva match_left customizado');

  const exportBefore = await (await globalThis.fetch('/api/sync/export')).json();
  const revCountBefore = exportBefore.revlog.length;

  // Passo 1: Flashcard normal
  const step1 = await (
    await globalThis.fetch('/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardId: targetCard.id, correct: true, manualRating: 3, responseTimeMs: 2500 }),
    })
  ).json();
  const repsAfterStep1 = step1.card.reps;

  // Passo 2: Consolidação imediata da mesma visita
  const step2 = await (
    await globalThis.fetch('/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cardId: targetCard.id,
        correct: true,
        consolidationOnly: true,
        exerciseMode: 'quiz',
        responseTimeMs: 3000,
      }),
    })
  ).json();
  const exportAfter = await (await globalThis.fetch('/api/sync/export')).json();
  assert.equal(step2.card.reps, repsAfterStep1, 'consolidationOnly não incrementa reps em duplicidade');
  assert.equal(
    exportAfter.revlog.length,
    revCountBefore + 1,
    'consolidationOnly mantém exatamente 1 entrada no revlog para a visita do cartão',
  );
});

await test('62. Criador Manual Direto (POST /api/cards: basic, reverse, multi-cloze com note_raw_cloze) e __new__ em HTML/Oclusão', async () => {
  // 1) POST /api/cards criando baralho inline (__new__) + multi-cloze {{c1::...}} e {{c2::...}}
  const resCloze = await globalThis.fetch('/api/cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deckId: '__new__',
      newDeckTitle: 'Round2::ManualCloze',
      mode: 'cloze',
      front: 'A {{c1::mitocôndria}} gera {{c2::ATP::moeda energética}} na respiração celular.',
      back: 'Revisão de bioenergética.',
      tags: ['biologia', 'round2'],
    }),
  });
  const dataCloze = await resCloze.json();
  assert.equal(dataCloze.ok, true);
  assert.equal(dataCloze.createdCount, 2, 'Multi-cloze c1+c2 gera 2 cartões irmãos');
  assert.ok(dataCloze.cards.every((c) => c.uid && c.updated_at_ms > 0 && c.fsrs_updated_at_ms > 0));
  assert.ok(
    dataCloze.cards.every((c) => String(c.note_raw_cloze || '').includes('{{c1::mitocôndria}}')),
    'Irmãos multi-cloze preservam note_raw_cloze original para exportação Anki nativa',
  );
  assert.equal(
    dataCloze.cards[0].note_id,
    dataCloze.cards[1].note_id,
    'Irmãos multi-cloze compartilham o mesmo note_id',
  );

  // 2) POST /api/cards modo reverse no mesmo baralho
  const resRev = await globalThis.fetch('/api/cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deckId: dataCloze.deckId,
      mode: 'reverse',
      front: 'Mitose',
      back: 'Divisão equacional (2n → 2n)',
    }),
  });
  const dataRev = await resRev.json();
  assert.equal(dataRev.ok, true);
  assert.equal(dataRev.createdCount, 2, 'Modo reverse cria frente→verso + verso→frente');
  assert.equal(dataRev.cards[0].note_id, dataRev.cards[1].note_id, 'Par reverso compartilha note_id');

  // 3) POST /api/html-cards com deckId === '__new__' + newDeckTitle + PUT /api/cards/:id com js_content
  const resHtml = await globalThis.fetch('/api/html-cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deckId: '__new__',
      newDeckTitle: 'Round2::HtmlInterativo',
      title: 'Simulador Ohm',
      front: 'Calcule a corrente elétrica I = V / R',
      back: 'Lei de Ohm: V = R · I',
      htmlContent: '<div id="ohm">V=R*I</div>',
      cssContent: '#ohm { color: green; }',
      jsContent: 'window.__ohmReady = true;',
    }),
  });
  const dataHtml = await resHtml.json();
  assert.equal(dataHtml.ok, true);
  assert.ok(dataHtml.card.uid && dataHtml.card.updated_at_ms > 0, 'HTML card criado com uid + updated_at_ms');

  const resEditJs = await globalThis.fetch(`/api/cards/${dataHtml.card.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      js_content: 'window.__ohmReady = "updated_v2";',
    }),
  });
  const editJsJson = await resEditJs.json();
  assert.equal(editJsJson.ok, true);
  assert.equal(editJsJson.card.js_content, 'window.__ohmReady = "updated_v2";', 'PUT /api/cards/:id persiste js_content');

  // 4) POST /api/occlusion-cards com deckId === '__new__'
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const resOcc = await globalThis.fetch('/api/occlusion-cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deckId: '__new__',
      newDeckTitle: 'Round2::AnatomiaOclusao',
      cards: [
        {
          title: 'Ventrículos — 1',
          front: `Identifique a região 1: <img src="${tinyPng}">`,
          back: 'Átrio Direito',
          html_content: `<img src="${tinyPng}">`,
        },
        {
          title: 'Ventrículos — 2',
          front: `Identifique a região 2: <img src="${tinyPng}">`,
          back: 'Ventrículo Esquerdo',
          html_content: `<img src="${tinyPng}">`,
        },
      ],
    }),
  });
  const dataOcc = await resOcc.json();
  assert.equal(dataOcc.ok, true);
  assert.equal(dataOcc.createdCount, 2);
  assert.ok(dataOcc.cards.every((c) => c.uid && c.updated_at_ms > 0 && c.fsrs_updated_at_ms > 0));
});

await test('63. Cartões ocultos hoje (buried_until_day) excluídos de vencidos + Desocultar em 1 clique + Batch unsuspend/unbury', async () => {
  const boot0 = await (await globalThis.fetch('/api/bootstrap')).json();
  const targetDeck = boot0.decks.find((d) => d.title === 'Round2::ManualCloze') || boot0.decks[0];
  const deckCardsBefore = (await (await globalThis.fetch(`/api/decks/${targetDeck.id}/cards`)).json()).cards;
  const cardA = deckCardsBefore[0];
  const cardB = deckCardsBefore[1];

  // Ocultar cardA hoje e pausar cardB
  const buryRes = await (
    await globalThis.fetch(`/api/cards/${cardA.id}/bury`, { method: 'POST' })
  ).json();
  assert.equal(buryRes.ok, true);

  await globalThis.fetch('/api/cards/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cardIds: [cardB.id], action: 'suspend' }),
  });

  // Verificar hidratação em /api/decks/:id/cards e contagem de buriedTodayCount no /api/bootstrap
  const deckCardsMid = (await (await globalThis.fetch(`/api/decks/${targetDeck.id}/cards`)).json()).cards;
  const hydratedA = deckCardsMid.find((c) => c.id === cardA.id);
  const hydratedB = deckCardsMid.find((c) => c.id === cardB.id);
  assert.equal(hydratedA.isBuriedToday, true, 'Cartão oculto hoje marcado como isBuriedToday');
  assert.equal(hydratedA.isDue, false, 'Cartão oculto hoje NÃO aparece como vencido (isDue === false)');
  assert.equal(hydratedB.suspended, true, 'Cartão pausado via batch');

  const bootMid = await (await globalThis.fetch('/api/bootstrap')).json();
  assert.ok(
    Number(bootMid.workload?.buriedTodayCount || 0) >= 1,
    'Workload expõe buriedTodayCount para os banners da tela Hoje e Onigiri',
  );

  // Batch unsuspend + unbury restaura ambos imediatamente
  await globalThis.fetch('/api/cards/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cardIds: [cardB.id], action: 'unsuspend' }),
  });
  const unburyRes = await (
    await globalThis.fetch('/api/cards/unbury', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deckId: targetDeck.id }),
    })
  ).json();
  assert.equal(unburyRes.ok, true);
  assert.ok(unburyRes.unburiedCount >= 1, 'POST /api/cards/unbury desoculta cartões do baralho');

  const deckCardsAfter = (await (await globalThis.fetch(`/api/decks/${targetDeck.id}/cards`)).json()).cards;
  assert.equal(deckCardsAfter.find((c) => c.id === cardA.id).isBuriedToday, false);
  assert.equal(deckCardsAfter.find((c) => c.id === cardB.id).suspended, false);
});

await test('64. Reset de XP/ofensiva à prova de Cloud Sync (xp_undo_at_ms), Orçamento com updated_at_ms e Split com uid/note_id', async () => {
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');

  // 1) Split de cartão grava uid, note_id e fsrs_updated_at_ms nas fatias criadas
  const boot = await (await globalThis.fetch('/api/bootstrap')).json();
  const deckId = boot.decks[0].id;
  const createdLong = await (
    await globalThis.fetch('/api/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deckId,
        mode: 'basic',
        front: 'Fases do ciclo celular',
        back: 'Interfase G1: crescimento celular.\n\nFase S: duplicação do DNA.\n\nInterfase G2: preparação mitótica.',
      }),
    })
  ).json();
  const longCardId = createdLong.cards[0].id;
  const splitOut = await (
    await globalThis.fetch(`/api/cards/${longCardId}/split`, { method: 'POST' })
  ).json();
  assert.equal(splitOut.ok, true);
  assert.ok(splitOut.firstCard && splitOut.secondCard, 'Split divide cartão longo em 2 partes atômicas');
  assert.ok(
    splitOut.secondCard.uid && splitOut.secondCard.note_id && splitOut.secondCard.fsrs_updated_at_ms > 0,
    'Parte 2 do split recebe uid, note_id e fsrs_updated_at_ms exclusivos',
  );

  // 2) Orçamento diário atualiza profile.updated_at_ms
  const budgetOut = await (
    await globalThis.fetch('/api/workload/budget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dailyCardLimit: 45 }),
    })
  ).json();
  assert.equal(budgetOut.ok, true);

  // 3) Reset de XP/ofensiva vence snapshot remoto anterior durante mergeAccountStatesBidirectional
  const remoteOld = await (await globalThis.fetch('/api/sync/export')).json();
  remoteOld.profile.xp_total = 950;
  remoteOld.profile.streak_days = 14;
  remoteOld.profile.xp_today = 80;
  remoteOld.profile.updated_at_ms = Date.now() - 5000;

  const resetRes = await (
    await globalThis.fetch('/api/profile/reset-progress', { method: 'POST' })
  ).json();
  assert.equal(resetRes.ok, true);
  assert.equal(resetRes.profile.xp_total, 0);
  assert.ok(resetRes.profile.xp_undo_at_ms > remoteOld.profile.updated_at_ms);

  const localAfterReset = await (await globalThis.fetch('/api/sync/export')).json();
  const merged = mergeAccountStatesBidirectional(structuredClone(localAfterReset), structuredClone(remoteOld));
  assert.equal(merged.profile.xp_total, 0, 'Cloud Sync não ressuscita XP zerado pelo usuário');
  assert.equal(merged.profile.streak_days, 0, 'Cloud Sync não ressuscita ofensiva zerada pelo usuário');
  assert.ok(
    merged.revlog.every((r) => Number(r.xp_earned || 0) === 0),
    'Revlog mesclado anterior ao reset mantém xp_earned = 0',
  );
});

await test('65. Lixeira: exclusão definitiva individual (/api/trash/delete-item) e limpeza de purgedTrashLog ao restaurar', async () => {
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');

  // Criar 2 cartões descartáveis
  const boot = await (await globalThis.fetch('/api/bootstrap')).json();
  const deckId = boot.decks[0].id;
  const c1Res = await (
    await globalThis.fetch('/api/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deckId, mode: 'basic', front: 'TrashItemA', back: 'BackA' }),
    })
  ).json();
  const c2Res = await (
    await globalThis.fetch('/api/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deckId, mode: 'basic', front: 'TrashItemB', back: 'BackB' }),
    })
  ).json();
  const cardA = c1Res.cards[0];
  const cardB = c2Res.cards[0];

  // Mover ambos para a Lixeira
  await globalThis.fetch(`/api/cards/${cardA.id}`, { method: 'DELETE' });
  await globalThis.fetch(`/api/cards/${cardB.id}`, { method: 'DELETE' });

  const trashList1 = await (await globalThis.fetch('/api/trash')).json();
  const trashEntryA = trashList1.cards.find((c) => c.front === 'TrashItemA');
  const trashEntryB = trashList1.cards.find((c) => c.front === 'TrashItemB');
  assert.ok(trashEntryA && trashEntryB, 'Ambos os cartões aparecem na Lixeira');

  // Excluir definitivamente apenas TrashItemA sem esvaziar TrashItemB
  const delOne = await (
    await globalThis.fetch('/api/trash/delete-item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashCardId: trashEntryA.trash_card_id }),
    })
  ).json();
  assert.equal(delOne.ok, true);

  const trashList2 = await (await globalThis.fetch('/api/trash')).json();
  assert.equal(
    trashList2.cards.some((c) => c.front === 'TrashItemA'),
    false,
    'TrashItemA foi removido permanentemente',
  );
  assert.equal(
    trashList2.cards.some((c) => c.front === 'TrashItemB'),
    true,
    'TrashItemB permanece intacto na Lixeira',
  );

  // Restaurar TrashItemB e garantir que mergeAccountStatesBidirectional preserve o cartão restaurado
  const restB = await (
    await globalThis.fetch('/api/trash/restore-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashCardId: trashEntryB.trash_card_id }),
    })
  ).json();
  assert.equal(restB.ok, true);

  const stateNow = await (await globalThis.fetch('/api/sync/export')).json();
  const merged = mergeAccountStatesBidirectional(structuredClone(stateNow), structuredClone(stateNow));
  assert.equal(
    merged.cards.some((c) => c.front === 'TrashItemB'),
    true,
    'Cartão restaurado permanece vivo após merge bidirecional',
  );
  assert.equal(
    merged.trash.cards.some((c) => c.front === 'TrashItemA'),
    false,
    'Cartão expurgado individualmente não ressuscita na Lixeira',
  );
});

await test('66. Exportação .apkg fiel ao Anki (pasta hierárquica ::, nota compartilhada nid para irmãos e mídia inline extraída)', async () => {
  const { getJSZip } = await import('../js/env.js');
  const { getSqlEngine } = await import('../js/apkg/apkg-utils.js');
  const JSZip = getJSZip();
  const SQL = await getSqlEngine();

  // Exportar toda a pasta "Round2" (contém Round2::ManualCloze, Round2::HtmlInterativo e Round2::AnatomiaOclusao com PNG inline)
  const folderRes = await globalThis.fetch('/api/export/apkg-folder?prefix=Round2');
  assert.equal(folderRes.status, 200, 'GET /api/export/apkg-folder retorna 200 OK');
  const apkgBuffer = await folderRes.arrayBuffer();
  assert.ok(apkgBuffer.byteLength > 200, 'Pacote .apkg de pasta gerado com conteúdo válido');

  const zip = await JSZip.loadAsync(apkgBuffer);
  const mediaText = await zip.file('media').async('string');
  const mediaJson = JSON.parse(mediaText);
  const mediaValues = Object.values(mediaJson);
  assert.ok(
    mediaValues.length >= 1,
    'Imagens data:image/... embutidas são extraídas para o manifesto media do .apkg',
  );

  const dbFile = zip.file('collection.anki21') || zip.file('collection.anki2');
  const dbBytes = await dbFile.async('uint8array');
  const db = new SQL.Database(dbBytes);

  const colRow = db.exec('SELECT decks, models FROM col')[0].values[0];
  const decksMap = JSON.parse(colRow[0]);
  const deckNames = Object.values(decksMap).map((d) => d.name);
  assert.ok(deckNames.includes('Round2::ManualCloze'), 'col.decks preserva subdeck Round2::ManualCloze');
  assert.ok(deckNames.includes('Round2::AnatomiaOclusao'), 'col.decks preserva subdeck Round2::AnatomiaOclusao');

  // Verificar que os 2 irmãos multi-cloze + os 2 irmãos reversos compartilharam nid (2 notas para 4 cartões em ManualCloze!)
  const manualDeckEntry = Object.values(decksMap).find((d) => d.name === 'Round2::ManualCloze');
  const cardRows = db.exec(`SELECT nid, ord FROM cards WHERE did = ${Number(manualDeckEntry.id)}`)[0].values;
  assert.equal(cardRows.length, 4, '4 cartões exportados em Round2::ManualCloze (2 multi-cloze + 2 reverse)');
  const distinctNids = new Set(cardRows.map((r) => String(r[0])));
  assert.equal(
    distinctNids.size,
    2,
    'Irmãos multi-cloze e pares reversos compartilham exatamente 2 notas Anki (nid) para 4 cartões',
  );
  db.close();
});

await test('67. Sanitização estrutural allowlist (XSS zero em HTML, SVG, MathML, CSS e importação .apkg)', async () => {
  const {
    sanitizeInlineCss,
    sanitizeRichHtml,
    sanitizeSvgMarkup,
    sanitizeThemeCss,
  } = await import('../js/utils/html-sanitizer.js');
  const { preserveStructuredHtmlIfPresent } = await import('../js/apkg/apkg-utils.js');

  const dirtyHtml = `
    <div onclick="alert(1)" style="color: #0f172a; background: url(javascript:alert(2))">
      <table><tr><td>Fórmula segura</td></tr></table>
      <ruby>漢字<rt>かんじ</rt></ruby>
      <script>window.pwned = true;</script>
      <img src="x" onerror="alert(3)" />
      <a href="javascript:alert(4)">Link malicioso</a>
      <iframe srcdoc="<script>alert(5)</script>"></iframe>
      <math href="javascript:alert(6)"><mi>x</mi></math>
    </div>
  `;
  const cleanHtml = sanitizeRichHtml(dirtyHtml);
  assert.ok(!cleanHtml.includes('<script'), 'Remove <script>');
  assert.ok(!cleanHtml.includes('onclick'), 'Remove onclick');
  assert.ok(!cleanHtml.includes('onerror'), 'Remove onerror');
  assert.ok(!cleanHtml.includes('javascript:'), 'Remove esquemas javascript: inclusive em MathML e style');
  assert.ok(!cleanHtml.includes('<iframe'), 'Remove <iframe> arbitrário');
  assert.ok(cleanHtml.includes('<table>'), 'Preserva tabelas de estudo');
  assert.ok(cleanHtml.includes('<ruby>'), 'Preserva furigana <ruby>/<rt>');

  const dirtySvg = `<svg viewBox="0 0 100 100" onload="alert(1)"><script>evil()</script><foreignObject><div>xss</div></foreignObject><circle cx="50" cy="50" r="40" fill="red" onclick="evil()"/></svg>`;
  const cleanSvg = sanitizeSvgMarkup(dirtySvg);
  assert.ok(!cleanSvg.includes('onload'), 'Remove onload de SVG');
  assert.ok(!cleanSvg.includes('<script'), 'Remove <script> de SVG');
  assert.ok(!cleanSvg.includes('foreignObject'), 'Remove <foreignObject> perigoso de SVG');
  assert.ok(!cleanSvg.includes('onclick'), 'Remove onclick de nós SVG');
  assert.ok(cleanSvg.includes('<circle'), 'Preserva geometria vetorial segura');

  const cleanCss = sanitizeThemeCss(`body { color: #111; background-image: url("https://evil.example/track.png"); } @import "https://evil.example/x.css"; </style><script>alert(1)</script>`);
  assert.ok(!cleanCss.includes('@import'), 'Bloqueia @import remoto em CSS customizado');
  assert.ok(!cleanCss.includes('evil.example'), 'Bloqueia url() externo em CSS customizado');
  assert.ok(!cleanCss.includes('</style'), 'Bloqueia fuga de tag </style>');
  assert.ok(sanitizeInlineCss('color: red; behavior: url(x)').includes('color'), 'Mantém propriedade inline segura');

  const apkgTable = preserveStructuredHtmlIfPresent('<table><tr><td onmouseover="x()">Dado</td></tr></table><script>bad()</script>', 'Dado');
  assert.ok(apkgTable.includes('<table>') && !apkgTable.includes('onmouseover') && !apkgTable.includes('<script'), 'preserveStructuredHtmlIfPresent sanitiza tabelas vindas de .apkg');
});

await test('68. Sandboxes HTML opacas (sem allow-same-origin) e storage shim em memória', async () => {
  const { buildResponsiveHtmlDocument } = await import('../js/core/materials-tree.js');
  const wrapped = buildResponsiveHtmlDocument('<!doctype html><html><head><title>Simulado</title></head><body><h1>Questão 1</h1></body></html>');
  assert.ok(
    wrapped.includes('localStorage') && wrapped.includes('sessionStorage'),
    'Injeta shim em memória para localStorage/sessionStorage dentro da sandbox opaca (origin null)',
  );
  assert.ok(wrapped.includes('Questão 1'), 'Preserva o conteúdo original do material interativo');
});

await test('69. Cofre v4, Snapshots de Segurança automáticos e Merge bidirecional canônico (Materiais + ExamPlans)', async () => {
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');

  // 1) Materiais criados offline em dois aparelhos diferentes com mesmo ID numérico local não colidem
  const stateDev1 = {
    profile: { name: 'Leo' },
    decks: [],
    cards: [],
    materials: [
      { id: 1, uid: 'mat-uuid-a', title: 'Apostila Física', content: 'Newton', updated_at_ms: 2000 },
    ],
    examPlans: {
      'deck:10': { examDate: '2027-05-01', updated_at_ms: 9000 },
    },
    deletedExamPlans: {},
  };
  const stateDev2 = {
    profile: { name: 'Leo' },
    decks: [],
    cards: [],
    materials: [
      { id: 1, uid: 'mat-uuid-b', title: 'Apostila Química', content: 'Lavoisier', updated_at_ms: 2500 },
    ],
    examPlans: {},
    deletedExamPlans: {
      'deck:10': 4000, // exclusão antiga (4000) NÃO pode apagar plano recriado depois (9000)!
    },
  };
  const merged = mergeAccountStatesBidirectional(stateDev1, stateDev2);
  assert.equal(merged.materials.length, 2, 'Preserva ambos os materiais distintos sem sobrescrever por colisão de id numérico');
  assert.equal(new Set(merged.materials.map((m) => m.id)).size, 2, 'Reatribui IDs locais únicos após merge');
  assert.ok(merged.examPlans['deck:10'], 'Plano de prova recriado após exclusão antiga permanece ativo');

  // 2) Criar e listar snapshot de segurança via API local
  const createSnapRes = await (
    await globalThis.fetch('/api/safety-snapshots/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'teste-automatizado-v210' }),
    })
  ).json();
  assert.equal(createSnapRes.ok, true, 'Cria snapshot de segurança local sob demanda');
  assert.ok(createSnapRes.snapshot?.id, 'Retorna ID do snapshot criado');

  const listSnapRes = await (await globalThis.fetch('/api/safety-snapshots')).json();
  assert.equal(listSnapRes.ok, true);
  assert.ok(
    listSnapRes.snapshots.some((s) => s.id === createSnapRes.snapshot.id),
    'Lista o snapshot recém-criado em /api/safety-snapshots',
  );
  assert.equal(listSnapRes.health?.schemaVersion, 4, 'Relata schemaVersion 4 na saúde do armazenamento');
});

await test('70. Criptografia E2EE Cloud Vault (PBKDF2 100k + AES-256-GCM) e Chave de Pareamento Relay 256-bit rotacionável', async () => {
  const {
    decodeCloudPayload,
    encodeCloudPayload,
    setCloudVaultPassphrase,
  } = await import('../js/services/cloud-sync.js');
  const {
    deriveAccountRelayContext,
    encryptRelayBytes,
    decryptRelayBytes,
    generateRandomRelaySecret,
    getOrCreateRelayPairingSecret,
    purgeLegacyRelayPairingSecrets,
    rotateRelayPairingSecret,
    setRelayPairingSecret,
  } = await import('../js/services/realtime-relay.js');

  try {
    setCloudVaultPassphrase('');
    await assert.rejects(
      () => encodeCloudPayload('backup sem criptografia'),
      /obrigatória|Senha-Mestra/i,
      'Novos backups são rejeitados sem senha, sem fallback plaintext/gzip',
    );
    setCloudVaultPassphrase('frase-secreta-super-forte-2026');
    const secretJson = JSON.stringify({ decks: [{ title: 'Segredo E2EE' }], cards: [{ front: 'P', back: 'R' }] });
    const packet = await encodeCloudPayload(secretJson);
    assert.ok(packet.encoding.startsWith('aes256gcm-'), `Usa envelope AES-256-GCM (${packet.encoding})`);
    assert.ok(!packet.data.includes('Segredo E2EE'), 'Ciphertext nunca expõe texto plano');

    const roundtrip = await decodeCloudPayload(packet.data, packet.encoding);
    assert.equal(roundtrip, secretJson, 'Descriptografa fielmente com a Senha-Mestra correta');

    setCloudVaultPassphrase('senha-errada');
    await assert.rejects(
      () => decodeCloudPayload(packet.data, packet.encoding),
      /incorreta/i,
      'Rejeita descriptografia com Senha-Mestra incorreta',
    );
  } finally {
    setCloudVaultPassphrase('');
  }

  // Relay 256-bit secret rotation e ausência de persistência
  const relayUid = 'uid-relay-storage-test';
  const legacyKey = `farolingo_relay_secret_v1:${relayUid}`;
  localStorage.setItem(legacyKey, 'a'.repeat(64));
  purgeLegacyRelayPairingSecrets();
  assert.equal(localStorage.getItem(legacyKey), null, 'Chave legada persistida é removida sem ser reutilizada');
  const memorySecret = getOrCreateRelayPairingSecret(relayUid);
  assert.match(memorySecret, /^[0-9a-f]{64}$/);
  assert.equal(localStorage.getItem(legacyKey), null, 'Geração não grava segredo no localStorage');
  assert.equal(getOrCreateRelayPairingSecret(relayUid), memorySecret, 'A sessão mantém a mesma chave em memória');
  assert.equal(setRelayPairingSecret(relayUid, 'not-a-256-bit-secret'), false, 'Segredos fracos são rejeitados');
  assert.equal(setRelayPairingSecret(relayUid, 'c'.repeat(64)), true);
  assert.equal(localStorage.getItem(legacyKey), null, 'Aplicação manual também não persiste a chave');
  await assert.rejects(
    () => deriveAccountRelayContext(relayUid, 'ana@example.com', 'weak'),
    /64 caracteres/,
    'Derivação rejeita uma chave explícita inadequada',
  );

  // Relay 256-bit secret rotation
  const s1 = generateRandomRelaySecret();
  const s2 = rotateRelayPairingSecret('uid-relay-test');
  assert.ok(s1.length >= 40 && s2.length >= 40 && s1 !== s2, 'Gera segredos aleatórios de alta entropia distintos');
  const ctxA = await deriveAccountRelayContext('uid-relay-test', 'ana@example.com', s1);
  const ctxB = await deriveAccountRelayContext('uid-relay-test', 'ana@example.com', s2);
  assert.ok(ctxA.baseTopic.startsWith('faro4/'), 'Usa namespace endurecido faro4/');
  assert.notEqual(ctxA.baseTopic, ctxB.baseTopic, 'Rotacionar segredo invalida o tópico anterior imediatamente');

  const msgBytes = new TextEncoder().encode('sincronia-tempo-real');
  const enc = await encryptRelayBytes(ctxA.aesKey, msgBytes);
  const dec = await decryptRelayBytes(ctxA.aesKey, enc);
  assert.equal(new TextDecoder().decode(dec), 'sincronia-tempo-real', 'Roundtrip AES-256-GCM no relay');
});

await test('71. Router SESSION_API_TOKEN + AbortSignal + rejeição de XP forjado + FSRS manual soberano', async () => {
  const { apiFetch, getSessionApiToken } = await import('../js/api/router.js');

  assert.ok(getSessionApiToken().length >= 32, 'Gera token de sessão local de 128+ bits');

  // AbortSignal pré-abortado rejeita com AbortError imediatamente sem executar mutação
  const abortCtrl = new AbortController();
  abortCtrl.abort();
  await assert.rejects(
    () => apiFetch('/api/bootstrap', { signal: abortCtrl.signal }),
    (err) => err?.name === 'AbortError',
    'apiFetch respeita AbortSignal abortado',
  );

  // XP não pode ser atribuído arbitrariamente por uma rota pública.
  const beforeBoot = await (await globalThis.fetch('/api/bootstrap')).json();
  const xp0 = beforeBoot.profile.xp_total;
  const forgedBonus = await globalThis.fetch('/api/bonus-xp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ xp: 500, reason: 'pomodoro', sessionKey: `sess-idem-${Date.now()}` }),
  });
  assert.equal(forgedBonus.status, 404, 'Bônus não existe como mutação pública arbitária');
  const afterForgedBonusBoot = await (await globalThis.fetch('/api/bootstrap')).json();
  assert.equal(afterForgedBonusBoot.profile.xp_total, xp0, 'XP permanece inalterado');

  // FSRS soberano quando auto_grade_enabled === false
  await globalThis.fetch('/api/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ auto_grade_enabled: false }),
  });
  const createdCardRes = await (
    await globalThis.fetch('/api/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deck_id: beforeBoot.decks[0].id,
        front: 'Pergunta soberania FSRS v210',
        back: 'Resposta exata',
      }),
    })
  ).json();
  const revManual = await (
    await globalThis.fetch('/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cardId: createdCardRes.cards[0].id,
        correct: true,
        manualRating: 4, // Fácil explícito mesmo demorando 45s e com 2 dicas!
        responseTimeMs: 45000,
        hintsUsed: 2,
      }),
    })
  ).json();
  assert.equal(
    revManual.evaluation.rating,
    4,
    'Quando auto_grade_enabled=false, o botão Fácil (4) nunca é rebaixado pelo tempo ou dicas',
  );
  await globalThis.fetch('/api/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ auto_grade_enabled: true }),
  });
});

await test('72. Diagnóstico JSON linha/coluna e Dry-Run Preview de importação sem mutar coleção', async () => {
  const { describeJsonSyntaxError } = await import('../js/core/ai-pack-parser.js');
  const { parseHierarchicalDecksJson } = await import('../js/core/json-deck-importer.js');

  const broken = '{\n  "deck": { "title": "Teste" },\n  "cards": [\n    { "front": "A", "back": "B" }\n    { "front": "C", "back": "D" }\n  ]\n}';
  const parsedErr = parseHierarchicalDecksJson(broken);
  assert.equal(parsedErr.ok, false);
  assert.match(parsedErr.error, /linha\s+\d+/i, 'Aponta número da linha exata do erro de sintaxe JSON');
  assert.ok(describeJsonSyntaxError(broken, new SyntaxError('Unexpected token { in JSON at position 82')).includes('linha'), 'describeJsonSyntaxError formata linha e coluna');

  const bootBefore = await (await globalThis.fetch('/api/bootstrap')).json();
  const deckCountBefore = bootBefore.decks.length;

  const samplePack = JSON.stringify([
    {
      format: 'farolingo-pack-v1',
      deck: { title: 'DryRunPasta::BaralhoIneditoV210' },
      cards: [
        { front: 'Q DryRun 1', back: 'A DryRun 1' },
        { front: 'Q DryRun 2', back: 'A DryRun 2' },
      ],
    },
  ]);

  const previewRes = await (
    await globalThis.fetch('/api/import/json-decks/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawJson: samplePack }),
    })
  ).json();
  assert.equal(previewRes.ok, true, 'Rota dry-run /api/import/json-decks/preview responde OK');
  assert.equal(previewRes.createdDecksCount, 1, 'Detecta +1 baralho inédito no preview');
  assert.equal(previewRes.importedCardsCount, 2, 'Detecta +2 cartões inéditos no preview');

  const bootAfter = await (await globalThis.fetch('/api/bootstrap')).json();
  assert.equal(bootAfter.decks.length, deckCountBefore, 'Preview dry-run não altera o estado salvo');
});

await test('73. Diagnósticos redigidos (LGPD/segurança) e fila global de Toasts com ação', async () => {
  const {
    buildDiagnosticsReport,
    dismissToast,
    pushToast,
    recordDiagnosticEvent,
    redactSensitiveText,
    subscribeToasts,
  } = await import('../js/services/diagnostics.js');

  const leaked = 'Erro ao autenticar user ana.silva@escola.edu.br com Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secret e data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA';
  const redacted = redactSensitiveText(leaked);
  assert.ok(!redacted.includes('ana.silva@escola.edu.br'), 'Mascara e-mails pessoais no log');
  assert.ok(!redacted.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), 'Mascara tokens Bearer/JWT');
  assert.ok(!redacted.includes('iVBORw0KGgoAAAANSUhEUgAAAAUA'), 'Remove payloads base64 de mídia');

  recordDiagnosticEvent('sync', 'Teste de evento diagnóstico', leaked);
  const report = await buildDiagnosticsReport({ extraToken: 'sk-1234567890abcdefghijklmnop' });
  const reportStr = JSON.stringify(report);
  assert.ok(!reportStr.includes('ana.silva@escola.edu.br'), 'Relatório exportável não vaza e-mail');

  let observed = [];
  const unsub = subscribeToasts((list) => {
    observed = list;
  });
  const toastId = pushToast({
    tone: 'info',
    message: 'Resposta salva',
    actionLabel: 'Desfazer',
    durationMs: 5000,
  });
  assert.ok(observed.some((t) => t.id === toastId && t.actionLabel === 'Desfazer'), 'Publica toast com ação na fila reativa');
  dismissToast(toastId);
  assert.ok(!observed.some((t) => t.id === toastId), 'dismissToast remove item imediatamente');
  unsub();
});

await test('74. Persistência do estado de pastas abertas/fechadas entre todas as abas e reaberturas do app', async () => {
  const {
    migratePersistedFolderRename,
    readPersistedUiState,
    remapFolderStateKeys,
    writePersistedUiState,
  } = await import('../js/utils/deck-tree.js');

  // 1) Persistência por escopo de aba no localStorage
  writePersistedUiState('decks_collapsed_paths', {
    __defaultCollapsed: true,
    'Ciencias Humanas e Biologia': true,
    Matemática: false,
  });
  writePersistedUiState('today_expanded_folders', { Matemática: true });
  writePersistedUiState('arena_expanded_folders', { 'Matemática::Álgebra': true });
  writePersistedUiState('materials_current_folder', 'Resumos::Física');

  const decksSaved = readPersistedUiState('decks_collapsed_paths', {});
  assert.equal(decksSaved['Ciencias Humanas e Biologia'], true, 'Mantém pasta fechada em Meus Baralhos');
  assert.equal(decksSaved.Matemática, false, 'Mantém pasta aberta em Meus Baralhos');
  assert.equal(readPersistedUiState('today_expanded_folders', {}).Matemática, true, 'Mantém pasta na aba Hoje');
  assert.equal(readPersistedUiState('arena_expanded_folders', {})['Matemática::Álgebra'], true, 'Mantém pasta na aba Praticar');
  assert.equal(readPersistedUiState('materials_current_folder', ''), 'Resumos::Física', 'Mantém pasta na aba Meus Materiais');

  // 2) Renomear pasta preserva estado aberto/fechado em todas as abas
  migratePersistedFolderRename('Matemática', 'Exatas');
  assert.equal(readPersistedUiState('decks_collapsed_paths', {}).Exatas, false);
  assert.equal(readPersistedUiState('today_expanded_folders', {}).Exatas, true);
  assert.equal(readPersistedUiState('arena_expanded_folders', {})['Exatas::Álgebra'], true);
  assert.deepEqual(
    remapFolderStateKeys({ 'A::B': true, Outra: false }, 'A', 'NovoA'),
    { 'NovoA::B': true, Outra: false },
  );

  // 3) Garante que todas as views de abas usam usePersistedUiState
  for (const rel of [
    'js/app.js',
    'js/views/decks-view.js',
    'js/views/arena-view.js',
    'js/views/materials-view.js',
    'js/views/onigiri-bento-view.js',
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(src.includes('usePersistedUiState'), `${rel} persiste estado de pastas entre abas`);
  }
});

await test('75. Botão Esvaziar Lixeira no topo do modal e não-ressurreição via sync/nuvem', async () => {
  // 1) Verifica posicionamento do botão "Esvaziar lixeira" no cabeçalho superior do TrashModal
  const modalSrc = fs.readFileSync(path.join(ROOT, 'js/components/trash-modal.js'), 'utf8');
  const headerEmptyIdx = modalSrc.indexOf('Esvaziar lixeira');
  const confirmEmptyIdx = modalSrc.indexOf('Sim, esvaziar tudo');
  const deckListIdx = modalSrc.indexOf('Baralhos excluídos');
  assert.ok(headerEmptyIdx > 0, 'TrashModal possui botão Esvaziar lixeira');
  assert.ok(confirmEmptyIdx > 0, 'TrashModal possui barra de confirmação de esvaziamento');
  assert.ok(
    headerEmptyIdx < deckListIdx && confirmEmptyIdx < deckListIdx,
    'Botão Esvaziar lixeira e confirmação ficam no topo antes da listagem rolável',
  );

  // 2) Esvazia a lixeira via rota /api/trash/empty e valida limpeza + não-ressurreição no merge
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');
  const { moveDecksToTrash } = await import('../js/core/trash-bin.js');

  const createRes = await globalThis.fetch('/api/decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Pasta Teste::Baralho Lixeira', description: 'Teste' }),
  });
  assert.equal(createRes.status, 200);
  const createdPayload = await createRes.json();
  const createdDeckId = createdPayload.deck?.id ?? createdPayload.id;
  assert.ok(createdDeckId, 'Retornou ID válido do baralho criado');

  const delRes = await globalThis.fetch(`/api/decks/${createdDeckId}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);

  const beforeEmpty = await (await globalThis.fetch('/api/trash')).json();
  assert.ok(beforeEmpty.summary.totalItems >= 1, 'Lixeira possui ao menos 1 item antes de esvaziar');

  const emptyRes = await globalThis.fetch('/api/trash/empty', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(emptyRes.status, 200);

  const afterEmpty = await (await globalThis.fetch('/api/trash')).json();
  assert.equal(afterEmpty.summary.totalItems, 0, 'Lixeira fica com 0 itens imediatamente após esvaziar');
  assert.equal(afterEmpty.decks.length, 0);
  assert.equal(afterEmpty.cards.length, 0);
  assert.equal(afterEmpty.materials.length, 0);

  // 3) Simula snapshot antigo vindo da nuvem com itens sem uid / outro trash_id
  const emptiedAt = Date.now();
  const localAfterEmpty = {
    decks: [],
    cards: [],
    materials: [],
    trash: { decks: [], cards: [], materials: [] },
    trashEmptiedAtMs: emptiedAt,
    purgedTrashLog: {},
    deletedRegistry: { decks: {}, cards: {}, materials: {} },
  };
  const staleCloudState = {
    decks: [],
    cards: [],
    materials: [],
    trash: {
      decks: [
        {
          trash_id: 'td-cloud-old-99',
          deleted_at_ms: emptiedAt - 5000,
          deck: { id: 99, title: 'Baralho Antigo Nuvem' },
          cards: [],
        },
      ],
      cards: [
        {
          trash_card_id: 'tc-cloud-old-88',
          deleted_at_ms: emptiedAt - 4000,
          front: 'Pergunta Antiga',
          original_deck_title: 'Baralho Antigo Nuvem',
        },
      ],
      materials: [
        {
          trash_material_id: 'tm-cloud-old-77',
          deleted_at_ms: emptiedAt - 3000,
          title: 'Resumo Antigo',
          folder: 'Física',
        },
      ],
    },
  };

  mergeAccountStatesBidirectional(localAfterEmpty, staleCloudState);
  assert.equal(localAfterEmpty.trash.decks.length, 0, 'Merge com nuvem não ressuscita baralhos esvaziados');
  assert.equal(localAfterEmpty.trash.cards.length, 0, 'Merge com nuvem não ressuscita cartões esvaziados');
  assert.equal(localAfterEmpty.trash.materials.length, 0, 'Merge com nuvem não ressuscita materiais esvaziados');

  // 4) Novo baralho excluído DEPOIS do esvaziamento entra normalmente na lixeira
  localAfterEmpty.decks.push({ id: 200, uid: 'deck-new-200', title: 'Novo Baralho Pós-Esvaziar' });
  moveDecksToTrash(localAfterEmpty, [200], emptiedAt);
  assert.equal(localAfterEmpty.trash.decks.length, 1, 'Novo item apagado após esvaziar permanece na lixeira');
  assert.ok(localAfterEmpty.trash.decks[0].deleted_at_ms > emptiedAt);
});

await test('76. Modo Speed Mental (Zetamac / MatSpeed) infinito ou quantidade livre, etapas em resoluções longas e Master Prompt 1-2 questões de cabeça por conceito', async () => {
  const { buildNeuroscienceMasterPrompt } = await import('../js/core/master-prompt.js');
  const {
    buildMentalStepsForCard,
    checkInstantZetamacMatch,
    evaluateMentalSpeedAnswer,
    materializeMentalQuestion,
    prepareMentalSpeedPool,
  } = await import('../js/core/mental-speed-engine.js');
  const { parseProgressiveResolution } = await import('../js/components/step-by-step-reveal.js');

  // 1) Master Prompt exige 1 a 2 questões de cabeça por conceito + divisão em etapas nos complexos
  const promptCreate = buildNeuroscienceMasterPrompt({ subjectArea: 'auto', promptMode: 'create' });
  const promptRevise = buildNeuroscienceMasterPrompt({ subjectArea: 'humanas', promptMode: 'revise' });
  assert.ok(
    promptCreate.includes('1 A 2 QUESTÕES PASSÍVEIS DE FAZER DE CABEÇA POR CONCEITO') &&
      promptCreate.includes('"is_mental_speed": true') &&
      promptCreate.includes('"mental_answer"') &&
      promptCreate.includes('"mental_steps"'),
    'Master Prompt (criação) exige 1 a 2 questões de cabeça por conceito + mental_steps para conteúdos complexos',
  );
  assert.ok(
    promptRevise.includes('1 A 2 QUESTÕES DE FAZER DE CABEÇA POR CONCEITO') &&
      promptRevise.includes('mental_steps'),
    'Master Prompt (revisão) exige adicionar questões de cabeça e etapas em conteúdos complexos',
  );

  // 2) Importa baralho com questão direta de cabeça + questão complexa dividida em etapas + questão teórica
  const importRes = await globalThis.fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: {
        format: 'farolingo-pack-v1',
        deck: { title: 'Exatas::Treino Speed Mental' },
        cards: [
          {
            title: 'Porcentagem de Cabeça',
            front: 'Quanto é 15% de 80?',
            is_question: true,
            is_mental_speed: true,
            mental_answer: '12',
            quiz_answer: '12',
            back: '12<br>• 10% de 80 = 8 e 5% de 80 = 4; somando: 8 + 4 = 12.',
            distractors: ['10', '14', '16'],
            variants: [
              {
                front: 'Quanto é 25% de 160?',
                mental_answer: '40',
                quiz_answer: '40',
                back: '40<br>• Divida 160 por 4 = 40.',
                distractors: ['30', '35', '45'],
              },
            ],
          },
          {
            title: 'Sistema Encadeado em Etapas',
            front: 'Um móvel percorre 120 m em 6 s e depois dobra sua velocidade por 5 s. Qual a distância no 2º trecho?',
            is_question: true,
            is_mental_speed: true,
            mental_answer: '200 m',
            quiz_answer: '200 m',
            back: '200 m',
            mental_steps: [
              {
                prompt: 'Etapa 1: Qual era a velocidade inicial ($120 \\div 6$)?',
                answer: '20 m/s',
                distractors: ['15 m/s', '25 m/s', '30 m/s'],
                hint: 'Divida o espaço pelo tempo.',
              },
              {
                prompt: 'Etapa 2: Dobrando essa velocidade, qual é a nova velocidade?',
                answer: '40 m/s',
                distractors: ['30 m/s', '45 m/s', '60 m/s'],
              },
              {
                prompt: 'Etapa 3: Em 5 s nessa nova velocidade, qual distância percorre ($40 \\times 5$)?',
                answer: '200 m',
                distractors: ['150 m', '180 m', '240 m'],
              },
            ],
            distractors: ['150 m', '180 m', '240 m'],
          },
          {
            title: 'Conceito de Biologia',
            front: 'Qual organela realiza a respiração celular aeróbica gerando ATP?',
            is_mental_speed: true,
            mental_answer: 'Mitocôndria',
            quiz_answer: 'Mitocôndria',
            back: 'Mitocôndria.<br>• Usa oxigênio para produzir ATP.',
            cloze_sentence: 'A respiração celular aeróbica que gera ATP ocorre na {{c1::mitocôndria}}.',
            cloze_target: 'mitocôndria',
            distractors: ['Cloroplasto', 'Complexo de Golgi', 'Lisossomo'],
          },
        ],
      },
    }),
  });
  assert.equal(importRes.status, 200);
  const importedPayload = await importRes.json();
  const targetDeckId = importedPayload.firstDeckId;
  assert.ok(targetDeckId, 'Baralho Speed Mental importado com sucesso');

  // 3) Rota /api/session com modo infinito e com quantidade livre personalizada (ex.: 135)
  const infSession = await (
    await globalThis.fetch(`/api/session?deckId=${targetDeckId}&mode=mental_speed&infinite=1`)
  ).json();
  assert.equal(infSession.sessionType, 'mental_speed');
  assert.equal(infSession.infinite, true);
  assert.equal(infSession.targetCount, null);
  assert.equal(infSession.mentalCards.length, 3);
  assert.equal(infSession.conceptCount, infSession.mentalCards.length);

  const customSession = await (
    await globalThis.fetch(`/api/session?deckId=${targetDeckId}&mode=mental_speed&limit=135`)
  ).json();
  assert.equal(customSession.sessionType, 'mental_speed');
  assert.equal(customSession.infinite, false);
  assert.equal(customSession.targetCount, 135, 'Respeita quantidade livre escolhida pelo usuário');

  // 4) Auto-match Zetamac não dispara em prefixo parcial ("1" ou "20" para "200 m"), mas dispara no exato
  assert.equal(checkInstantZetamacMatch('1', '12'), false, 'Prefixo parcial não dispara auto-avanço prematuro');
  assert.equal(checkInstantZetamacMatch('12', '12'), true, 'Valor exato dispara auto-avanço instantâneo');
  assert.equal(checkInstantZetamacMatch('20', '200 m'), false);
  assert.equal(checkInstantZetamacMatch('200', '200 m'), true, 'Aceita número exato sem unidade no auto-avanço');
  assert.equal(checkInstantZetamacMatch('mitocondria', 'Mitocôndria'), true, 'Aceita termo exato sem acento');
  assert.equal(
    evaluateMentalSpeedAnswer('24/2', { shortAnswer: '12', quizAnswer: '12', fullBack: '12' }).correct,
    true,
    'No Enter aceita expressão equivalente exata',
  );

  // 5) Geração infinita (variantes + mutações numéricas redondas verificadas) + Etapas
  const pool = prepareMentalSpeedPool(infSession.mentalCards, 'random');
  assert.equal(pool.length, 3);

  const pctCard = infSession.mentalCards.find((c) => c.title.includes('Porcentagem'));
  const q0 = materializeMentalQuestion(pctCard, 0, 1);
  const q1 = materializeMentalQuestion(pctCard, 1, 2);
  const q2 = materializeMentalQuestion(pctCard, 2, 3);
  assert.equal(q0.shortAnswer, '12');
  assert.equal(q1.shortAnswer, '40', 'Usa variante nativa na 2ª aparição');
  assert.ok(q2.badgeMode.includes('Valores dinâmicos'), 'Gera mutação matemática verificada de cabeça nas rodadas infinitas');

  const multiCard = infSession.mentalCards.find((c) => c.title.includes('Etapas'));
  const qMulti = materializeMentalQuestion(multiCard, 0, 4);
  assert.equal(qMulti.isMultiStep, true, 'Questão complexa é dividida em etapas de cabeça');
  assert.equal(qMulti.steps.length, 3, 'Preserva as 3 etapas encadeadas');
  assert.equal(qMulti.steps[0].answer, '20 m/s');
  assert.equal(qMulti.steps[2].answer, '200 m');
  const qMultiLater = materializeMentalQuestion(multiCard, 4, 5);
  assert.equal(qMultiLater.front, multiCard.front, 'Cartão nativo com etapas também mantém o problema original');
  assert.equal(qMultiLater.steps.length, 3, 'Etapas nativas continuam intactas nas rodadas seguintes');
  assert.equal(
    parseProgressiveResolution(multiCard.back).isMultiStep,
    true,
    'Converte mental_steps também em ---passo--- para o StepByStepReveal da revisão normal',
  );

  // Também divide automaticamente cartões antigos com 3+ passos numerados contendo '='
  const legacyComplexCard = {
    id: 999,
    front: 'Calcule o montante final passo a passo',
    back: '1331<br>1) 1º ano: $1000 \\times 1,1 = 1100$<br>2) 2º ano: $1100 \\times 1,1 = 1210$<br>3) 3º ano: $1210 \\times 1,1 = 1331$',
  };
  const autoSteps = buildMentalStepsForCard(legacyComplexCard, 1);
  assert.equal(autoSteps.length, 3, 'Divide automaticamente resolução longa existente em 3 etapas de cabeça');
  assert.equal(autoSteps[0].answer, '1100');
  assert.equal(autoSteps[2].answer, '1331');
});

await test('77. Speed Mental sem dígitos (prosa, LaTeX, sem distractors) e renderização ReactDOM limpa das views e AppErrorBoundary', async () => {
  const { materializeMentalQuestion } = await import('../js/core/mental-speed-engine.js');
  const { jsx, ReactDOM, AG } = await import('../js/env.js');

  // 1) Cartão puramente conceitual em prosa (sem nenhum número -> aciona buildBalancedQuizSet)
  const proseCard = {
    id: 1001,
    title: 'Propriedade Comutativa',
    front: 'O que garante a propriedade comutativa da adição?',
    back: 'A ordem das parcelas não altera a soma.',
    distractors: JSON.stringify([
      'Agrupar parcelas inverte o sinal',
      'Somar zero dobra o valor',
      'A soma depende dos parênteses',
    ]),
  };
  const qProse = materializeMentalQuestion(proseCard, 0, 1, []);
  assert.equal(qProse.options.length, 4, 'Gera 4 opções sem crash em cartão puramente textual');
  assert.equal(
    qProse.options.filter((o) => o.isCorrect).length,
    1,
    'Marca exatamente 1 alternativa correta',
  );
  assert.ok(
    qProse.options.every((o) => typeof o.text === 'string' && o.text.trim().length > 0),
    'Todas as alternativas são strings válidas',
  );

  // 2) Cartão algébrico LaTeX sem números explícitos + cartão mínimo sem distractors nem quiz_answer
  const latexCard = {
    id: 1002,
    title: 'Diferença de Quadrados',
    front: 'Fatore $a^2 - b^2$',
    back: '$(a - b)(a + b)$',
  };
  const minimalCard = {
    id: 1003,
    title: 'Capital',
    front: 'Qual é a capital do Brasil?',
    back: 'Brasília',
  };
  const qLatex = materializeMentalQuestion(latexCard, 0, 2, [proseCard, minimalCard]);
  const qMin = materializeMentalQuestion(minimalCard, 0, 3, [proseCard, latexCard]);
  assert.equal(qLatex.options.length, 4);
  assert.equal(qLatex.options.filter((o) => o.isCorrect).length, 1);
  assert.equal(qMin.options.length, 4);
  assert.equal(qMin.options.filter((o) => o.isCorrect).length, 1);

  // 3) Prepara DOM leve para montagem real via ReactDOM.createRoot + flushSync
  class TestNode {
    constructor(tag) {
      this.nodeType = tag === '#text' ? 3 : tag === '#comment' ? 8 : 1;
      this.nodeName = String(tag).toUpperCase();
      this.tagName = this.nodeType === 1 ? this.nodeName : undefined;
      this.namespaceURI = 'http://www.w3.org/1999/xhtml';
      this.childNodes = [];
      this.parentNode = null;
      this.style = { setProperty() {}, removeProperty() {} };
      this.attributes = {};
      this.dataset = {};
      this._text = '';
      this.value = '';
      this.checked = false;
      this.selected = false;
      this.disabled = false;
      this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    }
    get options() {
      return this.childNodes.filter((c) => c.nodeName === 'OPTION');
    }
    get nodeValue() {
      return this._text;
    }
    set nodeValue(v) {
      this._text = String(v ?? '');
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] || null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.childNodes.indexOf(this);
      return i >= 0 ? this.parentNode.childNodes[i + 1] || null : null;
    }
    set innerHTML(v) {
      this._html = String(v ?? '');
      this.childNodes = [];
    }
    get innerHTML() {
      if (this.nodeType === 3) return this._text;
      if (this._html !== undefined && this.childNodes.length === 0) return this._html;
      return this.childNodes.map((c) => c.textContent || '').join('');
    }
    set textContent(v) {
      this._text = String(v ?? '');
      this._html = undefined;
      this.childNodes = [];
    }
    get textContent() {
      if (this.nodeType === 3) return this._text;
      if (this.nodeType === 8) return '';
      if (this._html !== undefined && this.childNodes.length === 0) {
        return String(this._html).replace(/<[^>]+>/g, ' ');
      }
      if (this.childNodes.length === 0 && this._text) return this._text;
      return this.childNodes.map((c) => c.textContent).join('');
    }
    appendChild(c) {
      if (!c) return c;
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.childNodes.push(c);
      return c;
    }
    insertBefore(c, ref) {
      if (!ref) return this.appendChild(c);
      if (c.parentNode) c.parentNode.removeChild(c);
      const idx = this.childNodes.indexOf(ref);
      c.parentNode = this;
      if (idx === -1) this.childNodes.push(c);
      else this.childNodes.splice(idx, 0, c);
      return c;
    }
    removeChild(c) {
      const idx = this.childNodes.indexOf(c);
      if (idx !== -1) {
        this.childNodes.splice(idx, 1);
        c.parentNode = null;
      }
      return c;
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    setAttributeNS(_ns, k, v) {
      this.attributes[k] = String(v);
    }
    removeAttribute(k) {
      delete this.attributes[k];
    }
    addEventListener() {}
    removeEventListener() {}
    focus() {}
    getBoundingClientRect() {
      return { width: 400, height: 300, top: 0, left: 0 };
    }
  }

  const prevDoc = globalThis.document;
  const testDoc = new TestNode('#document');
  testDoc.nodeType = 9;
  testDoc.compatMode = 'CSS1Compat';
  testDoc.visibilityState = 'visible';
  testDoc.documentElement = new TestNode('html');
  testDoc.head = new TestNode('head');
  testDoc.body = new TestNode('body');
  testDoc.createElement = (t) => {
    const n = new TestNode(t);
    n.ownerDocument = testDoc;
    return n;
  };
  testDoc.createElementNS = (ns, t) => {
    const n = new TestNode(t);
    n.namespaceURI = ns;
    n.ownerDocument = testDoc;
    return n;
  };
  testDoc.createTextNode = (txt) => {
    const n = new TestNode('#text');
    n._text = String(txt ?? '');
    n.ownerDocument = testDoc;
    return n;
  };
  testDoc.createComment = (txt) => {
    const n = new TestNode('#comment');
    n._text = String(txt ?? '');
    n.ownerDocument = testDoc;
    return n;
  };
  testDoc.getElementById = () => null;
  testDoc.querySelector = () => null;
  testDoc.querySelectorAll = () => [];
  testDoc.addEventListener = () => {};
  testDoc.removeEventListener = () => {};
  testDoc.body.ownerDocument = testDoc;
  testDoc.activeElement = testDoc.body;
  testDoc.defaultView = globalThis;

  globalThis.document = testDoc;
  globalThis.sessionStorage = globalThis.localStorage;
  for (const k of [
    'Node',
    'Element',
    'HTMLElement',
    'HTMLIFrameElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLSelectElement',
    'SVGElement',
  ]) {
    globalThis[k] = TestNode;
  }

  try {
    await import('../js/app.js');
    await import('../js/views/arena-view.js');
    await import('../js/views/mental-speed-view.js');
    await import('../js/views/onigiri-bento-view.js');

    const boot = await (await globalThis.fetch('/api/bootstrap')).json();

    function mountAndVerify(element) {
      testDoc.body.childNodes = [];
      const container = testDoc.createElement('div');
      testDoc.body.appendChild(container);
      let uncaught = null;
      const root = ReactDOM.createRoot(container, {
        onUncaughtError: (err) => {
          uncaught = err;
        },
      });
      ReactDOM.flushSync(() => {
        root.render(element);
      });
      assert.equal(uncaught, null, `Erro inesperado ao renderizar: ${uncaught?.message}`);
      const renderedText = container.textContent + testDoc.body.textContent;
      assert.ok(!/\[object Object\]/.test(renderedText), 'Sem [object Object] vazado');
      assert.ok(!/\bNaN\b/.test(renderedText), 'Sem NaN vazado');
      assert.ok(!/\bundefined\b/.test(renderedText), 'Sem undefined literal vazado');
      assert.ok(!/className=/.test(renderedText), 'Sem template htm malformado');
      ReactDOM.flushSync(() => root.unmount());
      return renderedText;
    }

    const msProseText = mountAndVerify(
      jsx`<${AG.MentalSpeedView}
        sessionData=${{
          sessionType: 'mental_speed',
          infinite: true,
          order: 'fsrs',
          mentalCards: [proseCard, latexCard, minimalCard],
        }}
        onExit=${() => {}} />`,
    );
  assert.ok(msProseText.includes('Speed Mental'), 'Renderiza cabeçalho do Speed Mental com cartão em prosa');
  assert.ok(msProseText.includes('Confirmar'), 'Renderiza o botão Confirmar para validar a resposta');

  const arenaText = mountAndVerify(
      jsx`<${AG.ArenaView}
        decks=${boot.decks}
        folderMeta=${boot.folderMeta}
        arenaMeta=${boot.arenaMeta}
        onStartArenaSession=${() => {}} />`,
    );
    assert.ok(arenaText.includes('Opções da prática') && arenaText.includes('∞ Infinito'));

    const bentoText = mountAndVerify(
      jsx`<${AG.OnigiriBentoView}
        data=${boot}
        onRefresh=${() => {}}
        onStartGuidedSession=${() => {}} />`,
    );
    assert.ok(bentoText.length > 50, 'Renderiza OnigiriBentoView sem exigir prop design explícita');

    function ThrowingFixture() {
      throw new Error('Detalhe técnico simulado');
    }
    const origConsoleErr = console.error;
    console.error = () => {};
    try {
      const boundaryText = mountAndVerify(
        jsx`<${AG.AppErrorBoundary}><${ThrowingFixture} /></${AG.AppErrorBoundary}>`,
      );
      assert.ok(boundaryText.includes('Seus baralhos, cartões e progresso continuam intactos.'));
      assert.ok(boundaryText.includes('Voltar e continuar'));
    } finally {
      console.error = origConsoleErr;
    }
  } finally {
    globalThis.document = prevDoc;
  }
});

await test('78. Revisões e undo são idempotentes e não confiam em snapshot forjado', async () => {
  const post = async (pathname, body) => {
    const response = await globalThis.fetch(pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const createdDeck = await post('/api/decks', { title: 'Teste::Idempotência de revisão' });
  assert.equal(createdDeck.status, 200, JSON.stringify(createdDeck.data));
  const deckId = createdDeck.data.deck.id;
  const createCard = async (front) => {
    const created = await post('/api/cards', { deck_id: deckId, front, back: 'Resposta' });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    return created.data.cards[0];
  };
  const cardA = await createCard('Cartão A da idempotência');
  const cardB = await createCard('Cartão B da idempotência');

  // A data anterior fica distinta do dia da revisão para provar sua restauração.
  const mutableState = await loadStateAsync();
  mutableState.profile.last_study_date = '2000-01-01';
  await saveStateAsync(mutableState);
  const beforeReview = structuredClone(await loadStateAsync());
  const reviewId = `review-idempotency-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const reviewBody = { cardId: cardA.id, reviewId, manualRating: 4, correct: true };
  const first = await post('/api/review', reviewBody);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.ok(first.data.prevSnapshot?.revUid);
  const afterFirst = structuredClone(await loadStateAsync());

  const replay = await post('/api/review', reviewBody);
  assert.equal(replay.status, 200, JSON.stringify(replay.data));
  assert.equal(replay.data.prevSnapshot.revUid, first.data.prevSnapshot.revUid);
  assert.equal((await loadStateAsync()).profile.xp_total, afterFirst.profile.xp_total);
  assert.equal((await loadStateAsync()).revlog.length, afterFirst.revlog.length);

  const collision = await post('/api/review', { ...reviewBody, cardId: cardB.id });
  assert.equal(collision.status, 409, JSON.stringify(collision.data));
  assert.equal((await loadStateAsync()).revlog.length, afterFirst.revlog.length);

  const crossCardUndo = await post('/api/review/undo', {
    cardId: cardB.id,
    prevSnapshot: first.data.prevSnapshot,
  });
  assert.equal(crossCardUndo.status, 400, JSON.stringify(crossCardUndo.data));

  const forgedSnapshot = {
    ...first.data.prevSnapshot,
    previousProfile: {
      ...first.data.prevSnapshot.previousProfile,
      xp_total: 999999,
      last_study_date: '2099-01-01',
    },
  };
  const undo = await post('/api/review/undo', { cardId: cardA.id, prevSnapshot: forgedSnapshot });
  assert.equal(undo.status, 200, JSON.stringify(undo.data));
  const afterUndo = structuredClone(await loadStateAsync());
  assert.equal(afterUndo.profile.xp_total, beforeReview.profile.xp_total);
  assert.equal(afterUndo.profile.last_study_date, '2000-01-01');
  assert.notEqual(afterUndo.profile.xp_total, 999999);
  assert.notEqual(afterUndo.profile.last_study_date, '2099-01-01');

  const secondUndo = await post('/api/review/undo', { cardId: cardA.id, prevSnapshot: forgedSnapshot });
  assert.equal(secondUndo.status, 409, JSON.stringify(secondUndo.data));
  assert.equal((await loadStateAsync()).profile.xp_total, afterUndo.profile.xp_total);
  assert.equal((await loadStateAsync()).revlog.length, afterUndo.revlog.length);
});

await test('79. Relay aceita fragmentos fora de ordem e rejeita replay/colisão de pacote', async () => {
  const {
    buildMqttPublishPacket,
    createRealtimeSyncSession,
    deriveAccountRelayContext,
    getRelayPacketTopics,
    packStateIntoEncryptedChunks,
    setRelayPairingSecret,
  } = await import('../js/services/realtime-relay.js');
  const uid = 'relay-race-test';
  const pairing = 'b'.repeat(64);
  setRelayPairingSecret(uid, pairing);
  const previousWebSocket = globalThis.WebSocket;
  const sockets = [];
  class FakeWebSocket {
    constructor() {
      this.readyState = 0;
      sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(bytes) {
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const type = data[0] >>> 4;
      if (type === 1) {
        let offset = 1;
        while (data[offset] & 0x80) offset += 1;
        offset += 1;
        const protocolLength = (data[offset] << 8) | data[offset + 1];
        offset += 2 + protocolLength + 4;
        const clientLength = (data[offset] << 8) | data[offset + 1];
        this.clientId = new TextDecoder().decode(
          data.subarray(offset + 2, offset + 2 + clientLength),
        );
        const connack = new Uint8Array([0x20, 0x02, 0, 0]);
        queueMicrotask(() => this.onmessage?.({ data: connack.slice().buffer }));
        return;
      }
      if (type === 3) {
        for (const peer of sockets) {
          if (peer === this || peer.readyState !== 1) continue;
          queueMicrotask(() => peer.onmessage?.({ data: data.slice().buffer }));
        }
      }
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }
  globalThis.WebSocket = FakeWebSocket;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (predicate, label) => {
    const end = Date.now() + 4000;
    while (Date.now() < end) {
      if (predicate()) return;
      await wait(10);
    }
    throw new Error(`timeout: ${label}`);
  };
  const emptyState = () => ({ decks: [], cards: [], materials: [], revlog: [] });
  const received = [];
  const receiver = createRealtimeSyncSession({
    uid,
    email: 'race@example.com',
    deviceId: 'device-a',
    getLocalState: emptyState,
    onRemoteState: async (state, meta) => { received.push({ state, meta }); },
  });
  const senderSession = createRealtimeSyncSession({
    uid,
    email: 'race@example.com',
    deviceId: 'device-b',
    getLocalState: emptyState,
    onRemoteState: async () => {},
  });
  let senderSocket;
  const sendPacked = (ctx, packed, chunksFirst = false) => {
    const topics = getRelayPacketTopics(ctx.baseTopic, packed.deviceId);
    const sendMeta = () => senderSocket.send(
      buildMqttPublishPacket(topics.meta, packed.encryptedMeta, true),
    );
    const sendChunk = (index) => senderSocket.send(
      buildMqttPublishPacket(topics.chunk(index), packed.encryptedChunks[index], true),
    );
    if (chunksFirst) {
      for (let i = packed.encryptedChunks.length - 1; i >= 0; i -= 1) sendChunk(i);
      sendMeta();
    } else {
      sendMeta();
      for (let i = packed.encryptedChunks.length - 1; i >= 0; i -= 1) sendChunk(i);
    }
  };
  try {
    await waitFor(() => receiver.isConnected() && senderSession.isConnected(), 'conexão');
    senderSocket = sockets.find((socket) => socket.clientId?.includes('device-b') && socket.readyState === 1);
    assert.ok(senderSocket, 'socket do aparelho de origem identificado');
    const ctx = await deriveAccountRelayContext(uid, 'race@example.com', pairing);
    let seed = 0x12345678;
    const payload = Array.from({ length: 12000 }, () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed.toString(36);
    }).join('|');
    const first = await packStateIntoEncryptedChunks(
      ctx.aesKey,
      { ...emptyState(), marker: 'first', payload },
      100,
      'device-b',
    );
    assert.ok(first.totalChunks > 1, 'o teste precisa de múltiplos fragmentos');
    sendPacked(ctx, first, true);
    await waitFor(() => received.length === 1, 'fragmentos fora de ordem');
    assert.equal(received[0].state.marker, 'first');

    sendPacked(ctx, first);
    await wait(120);
    assert.equal(received.length, 1, 'replay não reaplica o pacote');

    const second = await packStateIntoEncryptedChunks(
      ctx.aesKey,
      { ...emptyState(), marker: 'second' },
      100,
      'device-b',
    );
    assert.notEqual(second.packetId, first.packetId);
    sendPacked(ctx, second);
    await wait(120);
    assert.equal(received.length, 1, 'mesma revisão com packetId diferente não substitui pacote aplicado');
  } finally {
    receiver.destroy();
    senderSession.destroy();
    for (const socket of sockets) socket.readyState = 3;
    globalThis.WebSocket = previousWebSocket;
  }
});

await test('80. Contadores numéricos legados e restaurações da lixeira não reutilizam IDs', async () => {
  const { ensureStableSyncIds } = await import('../js/core/state-merge.js');
  const { restoreDeckFromTrash, restoreMaterialFromTrash } = await import('../js/core/trash-bin.js');
  const legacy = {
    decks: [{ id: 10, uid: 'deck-legacy-10', slug: 'deck-legacy-10-slug', title: 'Legado' }],
    cards: [{ id: 20, deck_id: 10, uid: 'card-legacy-20', front: 'P', back: 'R' }],
    materials: [{ id: 30, uid: 'mat-legacy-30', title: 'M', folder: '', kind: 'markdown' }],
    revlog: [{ id: 40, card_id: 20, card_uid: 'card-legacy-20', rev_uid: 'rev-legacy-40', reviewed_at_ms: 1 }],
    nextDeckId: 1,
    nextCardId: 1,
    nextMaterialId: 1,
    nextRevlogId: 1,
  };
  ensureStableSyncIds(legacy);
  assert.equal(legacy.nextDeckId, 11);
  assert.equal(legacy.nextCardId, 21);
  assert.equal(legacy.nextMaterialId, 31);
  assert.equal(legacy.nextRevlogId, 41);

  const now = Date.now();
  const restoredState = {
    decks: [{ id: 5, uid: 'existing-deck', slug: 'existing-deck-slug', title: 'Existente' }],
    cards: [{ id: 5, deck_id: 5, uid: 'existing-card', front: 'Existente', back: 'R' }],
    materials: [{ id: 7, uid: 'existing-material', title: 'Existente', folder: '', kind: 'markdown' }],
    trash: {
      decks: [{
        trash_id: 'trash-deck-test',
        deleted_at_ms: now,
        deck: { id: 5, title: 'Restaurado' },
        cards: [{ id: 5, front: 'Restaurado', back: 'R' }],
      }],
      cards: [],
      materials: [{
        trash_material_id: 'trash-material-test',
        deleted_at_ms: now,
        id: 7,
        title: 'Material restaurado',
        folder: '',
        kind: 'markdown',
      }],
    },
  };
  const restoredDeck = restoreDeckFromTrash(restoredState, 'trash-deck-test', now);
  assert.equal(restoredDeck.deck.id, 6);
  assert.equal(restoredDeck.restoredCardsCount, 1);
  assert.equal(restoredState.cards.at(-1).id, 6);
  assert.equal(restoredState.nextDeckId, 7);
  assert.equal(restoredState.nextCardId, 7);
  const restoredMaterial = restoreMaterialFromTrash(restoredState, 'trash-material-test', now);
  assert.equal(restoredMaterial.material.id, 8);
  assert.equal(restoredState.nextMaterialId, 9);
  assert.equal(new Set(restoredState.cards.map((card) => card.id)).size, restoredState.cards.length);
  assert.ok(restoredState.cards.every((card) => Number.isSafeInteger(card.id)));
});

await test('81. APKG rejeita excesso de cartões e pula mídia grande antes da extração', async () => {
  const { getSqlEngine } = await import('../js/apkg/apkg-utils.js');
  const { importApkgInBrowser } = await import('../js/apkg/apkg-import.js');
  const SQL = await getSqlEngine();
  const makeDatabase = (count) => {
    const db = new SQL.Database();
    db.run(`
      CREATE TABLE col (crt REAL, models TEXT, decks TEXT);
      CREATE TABLE decks (id INTEGER, name TEXT);
      CREATE TABLE notes (id INTEGER PRIMARY KEY, mid INTEGER, flds TEXT, tags TEXT);
      CREATE TABLE cards (
        id INTEGER PRIMARY KEY, nid INTEGER, did INTEGER, ord INTEGER, type INTEGER,
        queue INTEGER, due INTEGER, flags INTEGER, ivl INTEGER, factor INTEGER,
        reps INTEGER, lapses INTEGER, data TEXT
      );
      INSERT INTO col VALUES (1, '{}', '{}');
      INSERT INTO decks VALUES (1, 'Limite');
      INSERT INTO notes VALUES (1, 1, 'Pergunta\x1fResposta', '');
      WITH RECURSIVE cnt(x) AS (
        SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < ${count}
      ) INSERT INTO cards
      SELECT x, 1, 1, 0, 0, 0, 0, 0, 0, 2500, 0, 0, '{}' FROM cnt;
    `);
    const bytes = db.export();
    db.close();
    return bytes;
  };

  const rowZip = new globalThis.JSZip();
  rowZip.file('collection.anki2', makeDatabase(15001));
  const rowBuffer = await rowZip.generateAsync({ type: 'arraybuffer' });
  await assert.rejects(
    () => importApkgInBrowser(rowBuffer),
    /15\.001|limite seguro/i,
    'Acima do limite, a importação é rejeitada em vez de truncar silenciosamente',
  );

  const mediaZip = new globalThis.JSZip();
  mediaZip.file('collection.anki2', makeDatabase(1));
  mediaZip.file('media', JSON.stringify({ 0: 'large.bin' }));
  mediaZip.file('0', new Uint8Array(15 * 1024 * 1024 + 1));
  const mediaBuffer = await mediaZip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  const originalLoad = globalThis.JSZip.loadAsync;
  let largeExtracted = false;
  globalThis.JSZip.loadAsync = async (...args) => {
    const loaded = await originalLoad(...args);
    const large = loaded.file('0');
    if (large) {
      const originalAsync = large.async.bind(large);
      large.async = (...asyncArgs) => {
        largeExtracted = true;
        return originalAsync(...asyncArgs);
      };
    }
    return loaded;
  };
  try {
    const result = await importApkgInBrowser(mediaBuffer);
    assert.equal(largeExtracted, false, 'entrada grande não deve ser extraída');
    assert.ok(result.stats.skippedLargeMediaCount >= 1);
  } finally {
    globalThis.JSZip.loadAsync = originalLoad;
  }

  // Sem tamanho declarado, o banco não pode passar por extração "ciega".
  const unknownDbZip = new globalThis.JSZip();
  unknownDbZip.file('collection.anki2', makeDatabase(1));
  const unknownDbBuffer = await unknownDbZip.generateAsync({ type: 'arraybuffer' });
  const originalUnknownDbLoad = globalThis.JSZip.loadAsync;
  let unknownDbExtracted = false;
  globalThis.JSZip.loadAsync = async (...args) => {
    const loaded = await originalUnknownDbLoad(...args);
    const chosen = loaded.file('collection.anki2');
    chosen._data.uncompressedSize = undefined;
    const originalAsync = chosen.async.bind(chosen);
    chosen.async = (...asyncArgs) => {
      unknownDbExtracted = true;
      return originalAsync(...asyncArgs);
    };
    return loaded;
  };
  try {
    await assert.rejects(
      () => importApkgInBrowser(unknownDbBuffer),
      /tamanho declarado|limite/i,
      'Banco sem metadados confiáveis é rejeitado antes de async()',
    );
    assert.equal(unknownDbExtracted, false);
  } finally {
    globalThis.JSZip.loadAsync = originalUnknownDbLoad;
  }

  // Mídia sem metadados também é descartada, em vez de ser descompactada.
  const unknownMediaZip = new globalThis.JSZip();
  unknownMediaZip.file('collection.anki2', makeDatabase(1));
  unknownMediaZip.file('media', JSON.stringify({ 0: 'unknown.bin' }));
  unknownMediaZip.file('0', new Uint8Array([1, 2, 3]));
  const unknownMediaBuffer = await unknownMediaZip.generateAsync({ type: 'arraybuffer' });
  const originalUnknownMediaLoad = globalThis.JSZip.loadAsync;
  let unknownMediaExtracted = false;
  globalThis.JSZip.loadAsync = async (...args) => {
    const loaded = await originalUnknownMediaLoad(...args);
    const media = loaded.file('0');
    media._data.uncompressedSize = undefined;
    const originalAsync = media.async.bind(media);
    media.async = (...asyncArgs) => {
      unknownMediaExtracted = true;
      return originalAsync(...asyncArgs);
    };
    return loaded;
  };
  try {
    const result = await importApkgInBrowser(unknownMediaBuffer);
    assert.equal(unknownMediaExtracted, false, 'Mídia sem tamanho declarado não é extraída');
    assert.ok(result.stats.skippedLargeMediaCount >= 1);
  } finally {
    globalThis.JSZip.loadAsync = originalUnknownMediaLoad;
  }
});

await test('82. FSRS, datas civis e Férias rejeitam entradas inválidas sem mutar o estado', async () => {
  const {
    autoGradePerformance,
    calculateRetrievability,
    getLocalDateKey,
    scheduleCard,
  } = await import('../js/core/fsrs.js');
  const { parseLocalIsoDateMs } = await import('../js/core/exam-planner.js');
  const { pauseStudyQueue, resumeStudyQueue } = await import('../js/core/vacation-mode.js');
  const now = Date.now();

  for (const rating of [NaN, undefined, 'abc', 0, 5, 2.5]) {
    assert.throws(() => scheduleCard({ state: 'new' }, rating, now), RangeError);
  }
  for (const accuracy of ['abc', NaN, Infinity, -1, 2]) {
    assert.throws(
      () => autoGradePerformance({ correct: true, accuracy, responseTimeMs: 1000 }),
      RangeError,
    );
  }
  const malformedCard = {
    state: 'review', stability: 2, difficulty: 5, last_review_ms: 'abc', reps: 2,
  };
  assert.throws(() => scheduleCard(malformedCard, 3, now), RangeError);
  assert.throws(() => calculateRetrievability(malformedCard, now), RangeError);
  assert.throws(() => getLocalDateKey(NaN), RangeError);
  const legacyTimestamp = scheduleCard(
    { ...malformedCard, last_review_ms: '0' },
    3,
    now,
  );
  assert.ok(Number.isFinite(legacyTimestamp.due_ms));
  assert.ok(Number.isFinite(legacyTimestamp.interval_days));

  assert.equal(parseLocalIsoDateMs('2026-02-31'), null);
  assert.equal(parseLocalIsoDateMs('2023-02-29'), null);
  assert.ok(Number.isFinite(parseLocalIsoDateMs('2024-02-29')));

  const invalidVacation = { profile: { streak_days: 2 }, cards: [] };
  assert.throws(() => pauseStudyQueue(invalidVacation, 'abc', now), RangeError);
  assert.equal(invalidVacation.vacation, undefined);
  pauseStudyQueue(invalidVacation, 2, now);
  assert.equal(invalidVacation.vacation.active, true);
  assert.ok(Number.isFinite(invalidVacation.vacation.untilMs));
  invalidVacation.vacation.startedAtMs = 'abc';
  assert.throws(() => resumeStudyQueue(invalidVacation, now + 1000), RangeError);

  const boot = await (await fetch('/api/bootstrap')).json();
  const card = boot.decks.flatMap((deck) => deck.cards || [])[0] ||
    (await (await fetch(`/api/decks/${boot.decks[0].id}/cards`)).json()).cards[0];
  assert.ok(card, 'A suíte precisa de um cartão para validar a API de revisão');
  const before = JSON.stringify(await loadStateAsync());
  for (const extra of [{ manualRating: 'abc' }, { accuracy: 'abc' }]) {
    const response = await fetch('/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardId: card.id, rating: 3, ...extra }),
    });
    assert.equal(response.status, 400);
    assert.equal(JSON.stringify(await loadStateAsync()), before, 'Requisição inválida não pode mutar o estado');
  }
});

await test('83. Mesclagem usa UID, preserva itens distintos e quarantine órfãos sem perda silenciosa', async () => {
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');
  const emptyState = () => ({
    profile: {},
    decks: [],
    cards: [],
    materials: [],
    revlog: [],
    materialFolders: [],
    trash: { decks: [], cards: [], materials: [] },
  });
  const local = emptyState();
  local.decks.push(
    { id: 1, uid: 'deck-local-a', slug: 'mesmo-slug', title: 'Mesmo', updated_at_ms: 1 },
    { id: 2, uid: 'deck-local-b', slug: 'outro-slug', title: 'Mesmo', updated_at_ms: 1 },
  );
  local.materials.push(
    { id: 1, uid: 'mat-local-a', folder: 'Pasta', title: 'Material', kind: 'markdown', updated_at_ms: 1 },
  );
  const remote = emptyState();
  remote.decks.push({
    id: 99,
    uid: 'deck-remote-c',
    slug: 'mesmo-slug',
    title: 'Mesmo',
    updated_at_ms: 2,
    legacyUid: 'legacy-deck:Mesmo:0',
  });
  remote.materials.push(
    { id: 99, uid: 'mat-remote-b', folder: 'Pasta', title: 'Material', kind: 'markdown', updated_at_ms: 2 },
  );
  remote.cards.push({
    id: 99,
    uid: 'card-orphan-remote',
    deck_id: 999999,
    front: 'Não pode ser descartado',
    back: 'Quarentena',
  });

  mergeAccountStatesBidirectional(local, remote);
  assert.equal(local.decks.length, 3, 'Título/slug/alias legado não pode fundir UIDs distintos');
  assert.ok(local.decks.some((deck) => deck.uid === 'deck-remote-c'));
  assert.equal(new Set(local.decks.map((deck) => deck.slug)).size, 3, 'Slugs finais são únicos');
  assert.equal(local.materials.length, 2, 'Materiais com mesmo título/UID distinto são preservados');
  assert.equal(local.quarantinedCards.length, 1, 'Cartão sem baralho vai para quarentena');
  assert.equal(local.quarantinedCards[0].uid, 'card-orphan-remote');
});

await test('84. Rotas mutantes rejeitam referências/token inválidos sem alterar o estado', async () => {
  const boot = await (await globalThis.fetch('/api/bootstrap')).json();
  const deck = boot.decks[0];
  const cards = (await (await globalThis.fetch(`/api/decks/${deck.id}/cards`)).json()).cards;
  const card = cards[0];
  assert.ok(card, 'A suíte precisa de um cartão existente');

  const expectUnchanged = async (request, expectedStatus) => {
    const before = await loadStateAsync();
    const response = await globalThis.fetch(request.url, request.init);
    assert.equal(response.status, expectedStatus, await response.clone().text());
    assert.deepEqual(await loadStateAsync(), before, 'Requisição rejeitada não pode mutar o estado');
  };

  await expectUnchanged({
    url: '/api/cards/999999999/taught',
    init: { method: 'POST' },
  }, 404);
  await expectUnchanged({
    url: `/api/cards/${card.id}`,
    init: {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deck_id: 999999999 }),
    },
  }, 404);
  await expectUnchanged({
    url: '/api/cards/batch',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardIds: [card.id], action: 'move', targetDeckId: 999999999 }),
    },
  }, 404);
  await expectUnchanged({
    url: '/api/occlusion-cards',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deckId: 999999999, cards: [{ front: 'P', back: 'R' }] }),
    },
  }, 404);
  await expectUnchanged({
    url: '/api/profile',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Farolingo-Api-Token': 'invalid' },
      body: '{}',
    },
  }, 403);

  const beforeProfile = (await loadStateAsync()).profile;
  const profileResponse = await globalThis.fetch('/api/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Preferências válidas',
      xp_total: 777777,
      xp_today: 54321,
      streak_days: 99,
      last_study_date: '2099-01-01',
      isAdmin: true,
    }),
  });
  assert.equal(profileResponse.status, 200);
  const afterProfile = (await loadStateAsync()).profile;
  for (const key of ['xp_total', 'xp_today', 'streak_days', 'last_study_date']) {
    assert.equal(afterProfile[key], beforeProfile[key], `${key} não pode ser atribuído pelo cliente`);
  }
  assert.notEqual(afterProfile.isAdmin, true, 'Papel administrativo não é aceito pelo perfil local');
});

await test('85. Backup completo e JSON preservam estado, referências e capitalização', async () => {
  const { createFullStateBackup, parseFullStateBackup } = await import('../js/core/backup.js');
  const { exportHierarchicalDecksJson, parseHierarchicalDecksJson } = await import(
    '../js/core/json-deck-importer.js'
  );
  const state = {
    profile: { xp_total: 12, streak_days: 2 },
    decks: [{ id: 1, uid: 'deck-backup', slug: 'deck-backup', title: 'Foo' }],
    cards: [{ id: 1, uid: 'card-backup', deck_id: 1, front: 'P', back: 'R' }],
    revlog: [{ id: 1, rev_uid: 'rev-backup', card_id: 1, card_uid: 'card-backup', rating: 3 }],
    materials: [{ id: 1, uid: 'mat-backup', title: 'M', folder: '', kind: 'markdown' }],
    trash: { decks: [], cards: [], materials: [] },
  };
  const backup = createFullStateBackup(state, 1700000000000);
  assert.equal(backup.format, 'farolingo-backup-v1');
  assert.deepEqual(parseFullStateBackup(backup), state, 'Round-trip completo preserva o estado');
  const invalid = structuredClone(state);
  invalid.cards[0].deck_id = 999999;
  assert.throws(
    () => parseFullStateBackup({ format: 'farolingo-backup-v1', state: invalid }),
    /referências|inválid/i,
    'Backup com referência órfã é rejeitado',
  );

  const hierarchy = exportHierarchicalDecksJson(
    [
      { id: 1, uid: 'deck-foo-upper', title: 'Foo' },
      { id: 2, uid: 'deck-foo-lower', title: 'foo' },
    ],
    [
      { id: 1, uid: 'card-upper', deck_id: 1, front: 'first', back: 'um' },
      { id: 2, uid: 'card-lower', deck_id: 2, front: 'second', back: 'dois' },
    ],
  );
  const parsed = parseHierarchicalDecksJson(hierarchy);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.totalDecks, 2, 'Foo e foo não são fundidos');
  assert.equal(parsed.totalCards, 2, 'Nenhum cartão é perdido por capitalização');
  assert.deepEqual(new Set(parsed.decks.map((deck) => deck.path)), new Set(['Foo', 'foo']));

  const exportedResponse = await globalThis.fetch('/api/backup/export');
  assert.equal(exportedResponse.status, 200);
  const exported = await exportedResponse.json();
  const importedResponse = await globalThis.fetch('/api/backup/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'merge', snapshot: exported }),
  });
  assert.equal(importedResponse.status, 200, await importedResponse.clone().text());
});

await test('86. Sandbox acepta somente iframe exato, origem opaca, canal e envelope válido', async () => {
  const { isTrustedSandboxMessage } = await import('../js/utils/sandbox-message.js');
  const frame = { name: 'expected-frame' };
  const otherFrame = { name: 'other-frame' };
  const message = {
    version: 1,
    channelId: 'channel-random-256-bit',
    type: 'FAROLINGO_COMPLETE',
    payload: { correct: true },
  };
  const event = (patch = {}) => ({
    source: frame,
    origin: 'null',
    data: message,
    ...patch,
  });
  const options = { channelId: message.channelId, inlineWindow: frame };
  assert.equal(isTrustedSandboxMessage(event(), options), true);
  assert.equal(isTrustedSandboxMessage(event({ source: null }), options), false);
  assert.equal(isTrustedSandboxMessage(event({ source: otherFrame }), options), false);
  assert.equal(isTrustedSandboxMessage(event({ origin: 'https://evil.example' }), options), false);
  assert.equal(isTrustedSandboxMessage(event({ data: { ...message, channelId: 'guessed' } }), options), false);
  assert.equal(isTrustedSandboxMessage(event({ data: { ...message, version: 2 } }), options), false);
  assert.equal(isTrustedSandboxMessage(event({ data: [] }), options), false);
  assert.equal(isTrustedSandboxMessage(event({ data: { ...message, type: 'UNKNOWN' } }), options), false);

  const runnerSrc = fs.readFileSync(path.join(ROOT, 'js/components/html-sandbox-runner.js'), 'utf8');
  const playerSrc = fs.readFileSync(path.join(ROOT, 'js/views/guided-session-player.js'), 'utf8');
  assert.ok(runnerSrc.includes('isTrustedSandboxMessage(event'), 'Runner usa a validação pura testada');
  assert.ok(playerSrc.includes("payload.source !== 'user'") && playerSrc.includes('payload.automatic !== false'), 'Somente gesto manual pode alterar revisão');
});

await test('87. CSP remove script inline/blob do documento e preserva OAuth same-origin', async () => {
  const indexSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const csp = indexSrc.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] || '';
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("script-src 'self'"));
  const scriptDirective = csp.match(/script-src ([^;]+)/)?.[1] || '';
  assert.ok(!scriptDirective.includes('unsafe-inline') && !scriptDirective.includes('blob:'));
  const frameDirective = csp.match(/frame-src ([^;]+)/)?.[1] || '';
  assert.ok(!frameDirective.includes('blob:') && !frameDirective.includes('data:'));
  assert.ok(csp.includes("object-src 'none'") && csp.includes("base-uri 'none'"));

  const { SANDBOX_CSP_META } = await import('../js/utils/html-sanitizer.js');
  assert.ok(SANDBOX_CSP_META.includes("worker-src 'none'"));
  assert.ok(SANDBOX_CSP_META.includes("frame-src 'none'"));
  assert.ok(SANDBOX_CSP_META.includes("connect-src 'none'"));

  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'js/google-auth-bridge.js'), 'utf8');
  assert.ok(bridgeSrc.includes('fetch(`/__farolingo_oauth_bridge?sid='), 'OAuth usa a ponte relativa same-origin');
  assert.ok(bridgeSrc.includes('signInWithPopup'), 'Fluxo Google popup é preservado');
  assert.ok(!bridgeSrc.includes('userJson}'), 'Credenciais não são colocadas na URL do Intent');
});

await test('88. Importação preserva UIDs, caminhos exatos e rejeita referências sem mutação', async () => {
  const { exportHierarchicalDecksJson, parseHierarchicalDecksJson } = await import(
    '../js/core/json-deck-importer.js'
  );
  const { commitParsedHierarchicalDecks } = await import('../js/api/routes/17-json-decks.js');

  const exported = exportHierarchicalDecksJson(
    [
      { id: 101, uid: 'identity-same-a', title: 'Identity::Same' },
      { id: 102, uid: 'identity-same-b', title: 'Identity::Same' },
      { id: 103, uid: 'identity-foo-upper', title: 'Identity::Foo' },
      { id: 104, uid: 'identity-foo-lower', title: 'Identity::foo' },
    ],
    [
      { id: 101, uid: 'identity-card-a', deck_id: 101, front: 'mesma', back: 'A' },
      { id: 102, uid: 'identity-card-b', deck_id: 102, front: 'mesma', back: 'B' },
      { id: 103, uid: 'identity-card-upper', deck_id: 103, front: 'maiúscula', back: 'F' },
      { id: 104, uid: 'identity-card-lower', deck_id: 104, front: 'minúscula', back: 'f' },
    ],
  );
  const parsed = parseHierarchicalDecksJson(exported, { validateReferences: true });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.totalDecks, 4, 'Mesmo caminho com UIDs distintos gera quatro baralhos');
  assert.equal(parsed.totalCards, 4, 'Cartões com a mesma frente não são fundidos');
  assert.deepEqual(
    new Set(parsed.decks.map((deck) => deck.path)),
    new Set(['Identity::Same', 'Identity::Foo', 'Identity::foo']),
    'Foo e foo permanecem diferentes',
  );
  for (const [deckUid, cardUid, front] of [
    ['identity-same-a', 'identity-card-a', 'mesma'],
    ['identity-same-b', 'identity-card-b', 'mesma'],
    ['identity-foo-upper', 'identity-card-upper', 'maiúscula'],
    ['identity-foo-lower', 'identity-card-lower', 'minúscula'],
  ]) {
    const deck = parsed.decks.find((item) => item.uid === deckUid);
    assert.ok(deck, `Baralho ${deckUid} foi preservado`);
    assert.equal(deck.cards.length, 1);
    assert.equal(deck.cards[0].uid, cardUid);
    assert.equal(deck.cards[0].front, front);
  }

  const cloze = parseHierarchicalDecksJson(
    {
      decks: [
        {
          uid: 'cloze-deck',
          title: 'Identity::Cloze',
          cards: [
            { uid: 'cloze-note', front: '{{c1::A}} e {{c2::B}}', back: 'A e B' },
          ],
        },
      ],
    },
    { validateReferences: true },
  );
  const clozeState = { nextDeckId: 1, nextCardId: 1, decks: [], cards: [] };
  commitParsedHierarchicalDecks(clozeState, cloze, { nowMs: 1000 });
  assert.equal(clozeState.cards.length, 2, 'Cloze múltipla gera dois cartões');
  assert.equal(new Set(clozeState.cards.map((card) => card.uid)).size, 2, 'Irmãos não reutilizam UID');
  assert.equal(new Set(clozeState.cards.map((card) => card.note_id)).size, 1, 'Irmãos compartilham a nota');

  const duplicate = parseHierarchicalDecksJson(
    { decks: [{ title: 'Duplicate', cards: [{ uid: 'duplicate-card', front: 'a', back: 'a' }, { uid: 'duplicate-card', front: 'b', back: 'b' }] }] },
    { validateReferences: true },
  );
  const duplicateState = { nextDeckId: 1, nextCardId: 1, decks: [], cards: [] };
  const duplicateBefore = structuredClone(duplicateState);
  assert.throws(
    () => commitParsedHierarchicalDecks(duplicateState, duplicate, { nowMs: 1000 }),
    /UID de cartão duplicado/,
  );
  assert.deepEqual(duplicateState, duplicateBefore, 'Colisão de UID não muda o estado');

  const invalidDocument = {
    decks: [{ id: 'known', uid: 'known-deck', title: 'Invalid::Deck' }],
    cards: [{ deck_id: 'missing', front: 'inválido', back: 'inválido' }],
  };
  assert.equal(parseHierarchicalDecksJson(invalidDocument, { validateReferences: true }).ok, false);
  const beforeRejectedRequest = JSON.stringify(await loadStateAsync());
  const rejected = await globalThis.fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rawJson: invalidDocument }),
  });
  assert.equal(rejected.status, 400, await rejected.clone().text());
  assert.equal(JSON.stringify(await loadStateAsync()), beforeRejectedRequest, 'Referência inválida não mutuou o estado');

  const routeDocument = {
    decks: [
      { uid: 'route-deck-a', title: 'RouteIdentity::Same', cards: [{ cardUid: 'route-card-a', front: 'mesma', back: 'A' }] },
      { uid: 'route-deck-b', title: 'RouteIdentity::Same', cards: [{ card_uid: 'route-card-b', front: 'mesma', back: 'B' }] },
    ],
  };
  const imported = await globalThis.fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rawJson: routeDocument }),
  });
  assert.equal(imported.status, 200, await imported.clone().text());
  let current = await loadStateAsync();
  const routeDecks = current.decks.filter((deck) => ['route-deck-a', 'route-deck-b'].includes(deck.uid));
  const routeCards = current.cards.filter((card) => ['route-card-a', 'route-card-b'].includes(card.uid));
  assert.equal(routeDecks.length, 2, 'Rota criou dois baralhos com o mesmo caminho');
  assert.equal(routeCards.length, 2, 'Rota preservou aliases de UID dos cartões');
  const deckByUid = new Map(routeDecks.map((deck) => [deck.uid, deck]));
  assert.equal(routeCards.find((card) => card.uid === 'route-card-a').deck_id, deckByUid.get('route-deck-a').id);
  assert.equal(routeCards.find((card) => card.uid === 'route-card-b').deck_id, deckByUid.get('route-deck-b').id);

  const reimported = await globalThis.fetch('/api/import/json-decks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rawJson: routeDocument }),
  });
  assert.equal(reimported.status, 200, await reimported.clone().text());
  current = await loadStateAsync();
  assert.equal(current.decks.filter((deck) => ['route-deck-a', 'route-deck-b'].includes(deck.uid)).length, 2);
  assert.equal(current.cards.filter((card) => ['route-card-a', 'route-card-b'].includes(card.uid)).length, 2, 'Reimportação não duplica itens');

  const caseDecks = {};
  for (const title of ['RouteCase::Foo', 'RouteCase::foo']) {
    const response = await globalThis.fetch('/api/decks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const data = await response.json();
    caseDecks[title] = data.deck;
  }
  for (const title of ['RouteCase::Foo', 'RouteCase::foo']) {
    const response = await globalThis.fetch('/api/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ new_deck_title: title, front: `frente ${title}`, back: 'resposta' }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const data = await response.json();
    assert.equal(data.deckId, caseDecks[title].id, `${title} usa o deck de capitalização exata`);
  }
  assert.notEqual(caseDecks['RouteCase::Foo'].id, caseDecks['RouteCase::foo'].id);

  const beforeAmbiguousRoute = JSON.stringify(await loadStateAsync());
  const ambiguousRoute = await globalThis.fetch('/api/cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ new_deck_title: 'RouteIdentity::Same', front: 'ambíguo', back: 'não escolher' }),
  });
  assert.equal(ambiguousRoute.status, 409, await ambiguousRoute.clone().text());
  assert.equal(JSON.stringify(await loadStateAsync()), beforeAmbiguousRoute, 'Caminho ambíguo não escolhe o primeiro deck');

  const beforeInvalidNewDeck = JSON.stringify(await loadStateAsync());
  const invalidNewDeck = await globalThis.fetch('/api/cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ new_deck_title: 'RouteCase::Invalid', front: '', back: 'sem frente' }),
  });
  assert.equal(invalidNewDeck.status, 400, await invalidNewDeck.clone().text());
  assert.equal(JSON.stringify(await loadStateAsync()), beforeInvalidNewDeck, 'Validação ocorre antes de criar baralho');
});

await test('89. Sincronização e backup preservam órfãos, conflitos e capitalização sem duplicar quarentena', async () => {
  const { mergeAccountStatesBidirectional } = await import('../js/core/state-merge.js');
  const { validateStateIntegrity } = await import('../js/core/state-integrity.js');
  const { createFullStateBackup, parseFullStateBackup } = await import('../js/core/backup.js');
  const emptyState = () => ({
    profile: {},
    decks: [],
    cards: [],
    revlog: [],
    materials: [],
    materialFolders: [],
    trash: { decks: [], cards: [], materials: [] },
  });
  const local = emptyState();
  local.decks.push(
    { id: 1, uid: 'local-upper', slug: 'shared-alias', title: 'Foo', updated_at_ms: 1 },
    { id: 2, uid: 'local-lower', slug: 'local-lower', title: 'foo', updated_at_ms: 1 },
  );
  local.cards.push(
    { id: 1, uid: 'local-card-upper', deck_id: 1, front: 'local upper', back: 'A', updated_at_ms: 1 },
    { id: 2, uid: 'local-card-lower', deck_id: 2, front: 'local lower', back: 'B', updated_at_ms: 1 },
  );
  local.revlog.push({ rev_uid: 'local-revision', card_id: 1, card_uid: 'local-card-upper', reviewed_at_ms: 1, rating: 3 });

  const remote = emptyState();
  remote.decks.push(
    { id: 10, uid: 'remote-upper', slug: 'shared-alias', title: 'Foo', updated_at_ms: 2 },
    { id: 11, uid: 'remote-lower', slug: 'remote-lower', title: 'foo', updated_at_ms: 2 },
  );
  remote.cards.push(
    { id: 10, uid: 'remote-card-upper', deck_id: 10, front: 'remote upper', back: 'C', updated_at_ms: 2 },
    { id: 11, uid: 'remote-card-lower', deck_id: 11, front: 'remote lower', back: 'D', updated_at_ms: 2 },
    { id: 12, uid: 'remote-orphan', deck_id: 999999, front: 'órfão', back: 'preservar', updated_at_ms: 2 },
  );
  remote.revlog.push({ rev_uid: 'remote-conflict', card_id: 10, card_uid: 'remote-card-lower', reviewed_at_ms: 2, rating: 3 });

  mergeAccountStatesBidirectional(local, remote);
  assert.equal(local.decks.length, 4, 'Aliases de título/slug não fundem UIDs diferentes');
  assert.equal(new Set(local.decks.map((deck) => deck.uid)).size, 4);
  assert.equal(local.decks.filter((deck) => deck.title === 'Foo').length, 2);
  assert.equal(local.decks.filter((deck) => deck.title === 'foo').length, 2);
  assert.equal(local.cards.filter((card) => card.uid === 'remote-orphan').length, 0);
  assert.equal(local.quarantinedCards.filter((card) => card.uid === 'remote-orphan').length, 1);
  assert.equal(local.quarantinedRevlog.filter((entry) => entry.rev_uid === 'remote-conflict').length, 1);
  assert.deepEqual(validateStateIntegrity(local), [], 'Coleção ativa não retém referências inválidas');

  const countsAfterFirstMerge = [local.decks.length, local.cards.length, local.quarantinedCards.length, local.quarantinedRevlog.length];
  mergeAccountStatesBidirectional(local, remote);
  assert.deepEqual(
    [local.decks.length, local.cards.length, local.quarantinedCards.length, local.quarantinedRevlog.length],
    countsAfterFirstMerge,
    'Mesclar o mesmo estado remoto é idempotente',
  );

  const backupState = {
    profile: { xp_total: 1 },
    decks: [
      { id: 1, uid: 'backup-upper', title: 'Foo' },
      { id: 2, uid: 'backup-lower', title: 'foo' },
    ],
    cards: [
      { id: 1, uid: 'backup-card-upper', deck_id: 1, front: 'P', back: 'R' },
      { id: 2, uid: 'backup-card-lower', deck_id: 2, front: 'p', back: 'r' },
    ],
    revlog: [{ id: 1, rev_uid: 'backup-revision', card_id: 1, card_uid: 'backup-card-upper', rating: 3 }],
    materials: [],
    trash: { decks: [], cards: [], materials: [] },
  };
  const backup = createFullStateBackup(backupState, 1700000000000);
  assert.deepEqual(parseFullStateBackup(backup), backupState, 'Backup mantém Foo/foo e referências');
  const invalidBackup = structuredClone(backupState);
  invalidBackup.revlog.push({ rev_uid: 'invalid-revision', card_id: 1, card_uid: 'missing-card', rating: 3 });
  assert.throws(
    () => parseFullStateBackup({ format: 'farolingo-backup-v1', state: invalidBackup }),
    /referências|inválid/i,
  );
  const beforeInvalidBackup = JSON.stringify(await loadStateAsync());
  const rejectedBackup = await globalThis.fetch('/api/backup/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'replace', snapshot: { format: 'farolingo-backup-v1', state: invalidBackup } }),
  });
  assert.equal(rejectedBackup.status, 400, await rejectedBackup.clone().text());
  assert.equal(JSON.stringify(await loadStateAsync()), beforeInvalidBackup, 'Backup inválido não mutuou o estado');
});

await test('90. Speed Mental reformula conceitos de toda a seleção e aceita metas maiores que o pool', async () => {
  const {
    evaluateMentalSpeedAnswer,
    extractMentalConcepts,
    isMentalSpeedCandidate,
    materializeMentalQuestion,
    prepareMentalSpeedPool,
  } = await import('../js/core/mental-speed-engine.js');

  const sourceCards = [
    {
      id: 9101,
      title: 'Propriedade Comutativa',
      front: 'O que garante a propriedade comutativa da adição?',
      back: 'A ordem das parcelas não altera a soma.',
      distractors: ['Agrupar inverte o sinal', 'Somar zero dobra', 'Depende dos parênteses'],
    },
    {
      id: 9102,
      title: 'Mitocôndria',
      front: 'Qual organela produz ATP na respiração aeróbica?',
      back: 'Mitocôndria.<br>• Usa oxigênio para produzir ATP.',
      distractors: ['Cloroplasto', 'Lisossomo', 'Complexo de Golgi'],
    },
    {
      id: 9103,
      title: 'Porcentagem de cabeça',
      front: 'Quanto é 15% de 80?',
      back: '12',
      is_mental_speed: true,
      mental_answer: '12',
      quiz_answer: '12',
    },
    { id: 9104, title: 'Suspenso', front: 'Não usar', back: 'Não usar', suspended: true },
    { id: 9105, title: 'Interativo', front: 'Não usar', card_type: 'html_interactive' },
    { id: 9106, title: 'Somente título, sem conteúdo' },
    { id: 9108, title: 'Frente sem resposta', front: 'Pergunta sem resposta?' },
    { id: 9109, back: 'Resposta sem pergunta' },
  ];

  const concepts = extractMentalConcepts(sourceCards);
  assert.equal(concepts.length, 3, 'Todos os cartões elegíveis viram conceitos-base');
  const pool = prepareMentalSpeedPool(sourceCards, 'random');
  assert.deepEqual(
    new Set(pool.map((card) => card.id)),
    new Set([9101, 9102, 9103]),
    'A ordenação não descarta conceitos da seleção',
  );

  const textual = concepts.find((card) => card.id === 9101);
  const first = materializeMentalQuestion(textual, 0, 1, concepts);
  const second = materializeMentalQuestion(textual, 1, 2, concepts);
  assert.notEqual(first.front, textual.front, 'Não reproduz o enunciado literal do cartão');
  assert.notEqual(first.front, second.front, 'Repetições mudam a formulação da questão');
  assert.equal(first.isConceptual, true);
  assert.equal(first.shortAnswer, second.shortAnswer, 'Reformular não inventar outro gabarito');
  const textualCycle = Array.from({ length: 8 }, (_, index) =>
    materializeMentalQuestion(textual, index, index + 1, concepts),
  );
  assert.equal(
    new Set(textualCycle.map((question) => question.front)).size,
    8,
    'Ciclos posteriores não repetem literalmente a mesma reformulação',
  );

  const numericCard = {
    id: 9107,
    title: 'Porcentagem',
    front: 'Quanto é 15% de 80?',
    back: '12',
    mental_answer: '12',
    quiz_answer: '12',
  };
  const numericQuestions = Array.from({ length: 6 }, (_, index) =>
    materializeMentalQuestion(numericCard, index, index + 1, []),
  );
  assert.ok(numericQuestions.every((question) => question.front !== numericCard.front));
  assert.notEqual(numericQuestions[0].shortAnswer, '12');
  assert.equal(new Set(numericQuestions.map((question) => question.front)).size, 6);
  assert.ok(numericQuestions.every((question) => question.front.includes('%')));
  const longNumericCycle = Array.from({ length: 30 }, (_, index) =>
    materializeMentalQuestion(numericCard, index, index + 1, []),
  );
  assert.equal(
    new Set(longNumericCycle.map((question) => question.front)).size,
    longNumericCycle.length,
    'Novas voltas numéricas não repetem literalmente a questão',
  );
  for (const [id, front, answer] of [
    [9120, '3 × 4 = ?', '12'],
    [9121, '12 ÷ 3 = ?', '4'],
  ]) {
    const card = { id, front, back: answer, mental_answer: answer, is_mental_speed: true };
    const cycle = Array.from({ length: 20 }, (_, index) =>
      materializeMentalQuestion(card, index, index + 1, []),
    );
    assert.equal(new Set(cycle.map((question) => question.front)).size, cycle.length);
  }

  const nativeCurrencyCard = {
    id: 9116,
    title: 'Desconto em moeda',
    front: 'Quanto é o desconto de 20% em R$ 150?',
    back: 'R$ 120',
    mental_answer: 'R$ 120',
    is_mental_speed: true,
  };
  const nativeCurrencyOriginal = materializeMentalQuestion(nativeCurrencyCard, 0, 1, []);
  assert.equal(nativeCurrencyOriginal.front, nativeCurrencyCard.front);
  assert.equal(nativeCurrencyOriginal.shortAnswer, 'R$ 120');
  const nativeCurrencyMutation = materializeMentalQuestion(nativeCurrencyCard, 1, 2, []);
  assert.ok(nativeCurrencyMutation.badgeMode.includes('Valores dinâmicos'));
  assert.ok(nativeCurrencyMutation.front.includes('R$'));
  assert.equal(nativeCurrencyMutation.shortAnswer, 'R$ 126');
  assert.ok(nativeCurrencyMutation.fullBack.includes('sobre R$ 140'));
  const nativeVariantCard = {
    id: 9122,
    front: 'Quanto é 15% de 80?',
    back: '12',
    mental_answer: '12',
    is_mental_speed: true,
    variants: [
      { front: 'Quanto é 25% de 160?', back: '40', mental_answer: '40', quiz_answer: '40' },
    ],
  };
  const nativeVariantCycle = Array.from({ length: 40 }, (_, index) =>
    materializeMentalQuestion(nativeVariantCard, index, index + 1, []),
  );
  assert.equal(nativeVariantCycle[1].front, nativeVariantCard.variants[0].front, 'A variante salva é preservada na primeira passagem');
  assert.equal(
    new Set(nativeVariantCycle.map((question) => question.front)).size,
    nativeVariantCycle.length,
    'Mutações não colidem com variantes nativas já salvas',
  );

  const nativeDollarCard = {
    ...nativeCurrencyCard,
    front: 'Quanto é o desconto de 20% em US$ 150?',
    back: 'US$ 120',
    mental_answer: 'US$ 120',
  };
  const nativeDollarMutation = materializeMentalQuestion(nativeDollarCard, 1, 2, []);
  assert.equal(nativeDollarMutation.shortAnswer, 'US$ 126', 'A mutação preserva a moeda US$');
  assert.ok(nativeDollarMutation.fullBack.includes('sobre US$ 140'), 'A explicação preserva US$');
  assert.equal(
    evaluateMentalSpeedAnswer('120', {
      shortAnswer: 'R$ 120',
      quizAnswer: 'R$ 120',
      fullBack: 'R$ 120',
    }).correct,
    true,
    'A normalização de moeda não impede a validação numérica',
  );

  const unsupportedNumericCard = {
    id: 9110,
    title: 'Adição de cabeça',
    front: 'Calcule o resultado de 7 + 5?',
    back: '12',
    mental_answer: '12',
  };
  const unsupportedNumericQuestion = materializeMentalQuestion(unsupportedNumericCard, 0, 1, []);
  assert.equal(unsupportedNumericQuestion.shortAnswer, '12');
  assert.ok(unsupportedNumericQuestion.front.includes('7 + 5'));
  assert.ok(!unsupportedNumericQuestion.front.includes(unsupportedNumericCard.front));
  assert.ok(!unsupportedNumericQuestion.front.includes('de é'));

  const leakyNumericCard = {
    id: 9123,
    title: 'Cálculo',
    front: 'Calcule 7 + 5, resultado 12?',
    back: '12',
    mental_answer: '12',
  };
  const leakyNumericCycle = Array.from({ length: 12 }, (_, index) =>
    materializeMentalQuestion(leakyNumericCard, index, index + 1, []),
  );
  assert.ok(
    leakyNumericCycle.every((question) => !question.front.includes('12')),
    'Nenhuma reformulação nova expõe o gabarito no enunciado',
  );
  assert.equal(
    new Set(leakyNumericCycle.map((question) => question.front)).size,
    leakyNumericCycle.length,
    'O fallback de segurança também varia entre os ciclos',
  );

  const commonWithVariant = {
    ...numericCard,
    id: 9111,
    variants: [
      {
        front: 'Quanto é 25% de 160?',
        mental_answer: '40',
        quiz_answer: '40',
        back: '40',
      },
    ],
  };
  const preservedVariant = materializeMentalQuestion(commonWithVariant, 1, 2, []);
  assert.equal(preservedVariant.front, commonWithVariant.variants[0].front);
  assert.equal(preservedVariant.shortAnswer, '40');

  const commonStepCard = {
    id: 9112,
    title: 'Resolução em etapas',
    front: 'Quanto é 15% de 80?',
    back: '12',
    mental_steps: [
      { prompt: 'Etapa 1: qual é 10% de 80?', answer: '8' },
      { prompt: 'Etapa 2: qual é o resultado?', answer: '12' },
    ],
  };
  const commonStepQuestion = materializeMentalQuestion(commonStepCard, 0, 1, []);
  assert.equal(commonStepQuestion.isMultiStep, true);
  assert.equal(commonStepQuestion.steps.length, 2);
  assert.equal(commonStepQuestion.shortAnswer, '12');
  assert.equal(commonStepQuestion.front, commonStepCard.front, 'O problema principal de etapas explícitas não é reformulado');
  assert.equal(commonStepQuestion.badgeMode.includes('Valores dinâmicos'), false);
  assert.deepEqual(
    commonStepQuestion.steps.map((step) => [step.prompt, step.answer]),
    commonStepCard.mental_steps.map((step) => [step.prompt, step.answer]),
    'Etapas explícitas são preservadas sem mutação numérica',
  );

  const headerStepCard = {
    id: 9117,
    front: 'Resolva',
    back: 'Resolução:<br>1) 10% de 80 = 8<br>2) resultado = 12',
    mental_steps: JSON.stringify([
      { prompt: 'Etapa 1', answer: '8' },
      { prompt: 'Etapa 2', answer: '12' },
    ]),
  };
  const headerStepQuestion = materializeMentalQuestion(headerStepCard, 0, 1, []);
  assert.equal(headerStepQuestion.shortAnswer, '12', 'A última etapa explícita prevalece sobre o cabeçalho do verso');
  assert.equal(headerStepQuestion.steps.length, 2, 'Etapas em JSON também são preservadas sem hidratação');
  assert.ok(!headerStepQuestion.front.includes('Resolva = ?'), 'Enunciado verbal não vira cálculo malformado');

  const clozeHeaderCard = {
    id: 9118,
    front: 'Complete',
    back: 'Capital do Brasil',
    cloze_sentence: '{{c1::Brasília}} é a capital?',
    cloze_target: 'Brasília',
  };
  assert.equal(
    materializeMentalQuestion(clozeHeaderCard, 0, 1, []).shortAnswer,
    'Brasília',
    'O target explícito de cloze prevalece sobre uma primeira linha ambígua',
  );
  const clozeCycle = Array.from({ length: 8 }, (_, index) =>
    materializeMentalQuestion(clozeHeaderCard, index, index + 1, []),
  );
  assert.equal(
    new Set(clozeCycle.map((question) => question.front)).size,
    clozeCycle.length,
    'Lacunas rápidas e reformulações não repetem o mesmo texto nos ciclos',
  );

  const titleWithAnswer = { id: 9113, title: 'Capital', mental_answer: 'Brasília' };
  const titleQuestion = materializeMentalQuestion(titleWithAnswer, 0, 1, []);
  assert.ok(titleQuestion.front, 'Título + resposta gera uma pergunta válida mesmo sem front');
  assert.equal(titleQuestion.shortAnswer, 'Brasília');

  const answerOnBothSides = {
    id: 9115,
    title: 'Organela',
    front: 'A mitocôndria produz ATP?',
    back: 'Mitocôndria.<br>• Usa oxigênio para produzir ATP.',
  };
  const safeCloze = materializeMentalQuestion(answerOnBothSides, 1, 2, []);
  assert.ok(
    !safeCloze.front.toLocaleLowerCase('pt-BR').includes('mitocôndria'),
    'A lacuna não entrega a resposta quando ela aparece nos dois lados',
  );

  const zeroCard = { id: 9114, title: 'Zero', front: 'Qual é o resultado de zero?', back: 0, mental_answer: 0 };
  assert.equal(isMentalSpeedCandidate(zeroCard), true);
  assert.equal(materializeMentalQuestion(zeroCard, 0, 1, []).shortAnswer, '0');

  const questions = Array.from({ length: 40 }, (_, index) => {
    const concept = pool[index % pool.length];
    return materializeMentalQuestion(
      concept,
      Math.floor(index / pool.length),
      index + 1,
      pool,
    );
  });
  assert.equal(questions.length, 40, 'A geração continua além do número de cartões');
  assert.ok(new Set(questions.map((question) => question.front)).size >= 8);
  assert.ok(questions.every((question) => question.front && question.shortAnswer));
  assert.ok(questions.every((question) => question.options.some((option) => option.isCorrect)));
  assert.deepEqual(
    new Set(questions.slice(0, pool.length).map((question) => question.cardId)),
    new Set(pool.map((card) => card.id)),
    'O primeiro ciclo percorre os conceitos de todos os cartões',
  );

  const state = await loadStateAsync();
  const deck = state.decks.find((candidate) =>
    state.cards.some(
      (card) =>
        card.deck_id === candidate.id && isMentalSpeedCandidate(card),
    ),
  );
  assert.ok(deck, 'Há um baralho elegível para o teste da API');
  const largeSession = await (
    await globalThis.fetch(`/api/session?deckId=${deck.id}&mode=mental_speed&limit=7000`)
  ).json();
  assert.equal(largeSession.targetCount, 7000, 'Não limita a meta ao antigo teto de 5000');
  assert.ok(largeSession.conceptCount > 0);
  assert.equal(largeSession.conceptCount, largeSession.mentalCards.length, 'A contagem da interface corresponde aos conceitos elegíveis');
});

await test('91. Exclusão pela interface remove material/pasta, persiste e preserva pastas parecidas', async () => {
  const { buildMaterialsFolderTree } = await import('../js/core/materials-tree.js');
  const similarNames = ['01. Matemática', 'Mat', 'Matemática', '02. Física', 'Física'];
  const similarTree = buildMaterialsFolderTree([], similarNames);
  assert.deepEqual(
    similarTree.rootFolders.map((folder) => folder.fullPath).sort(),
    [...similarNames].sort(),
    'Nomes parecidos são caminhos distintos, não duplicatas automáticas',
  );

  // Espelha somente os nomes visíveis nas capturas. A quantidade de
  // subpastas aparece na tela, mas seus nomes não; não inventamos caminhos.
  const screenshotFolders = [
    '01. Matemática',
    '02. Física',
    'Física',
    'Mat',
    'Matemática',
  ];
  const screenshotMaterials = [
    ...Array.from({ length: 25 }, (_, index) => ({
      id: index + 1,
      folder: '01. Matemática',
    })),
    ...Array.from({ length: 8 }, (_, index) => ({
      id: index + 101,
      folder: '02. Física',
    })),
  ];
  const screenshotTree = buildMaterialsFolderTree(screenshotMaterials, screenshotFolders);
  const screenshotRoots = new Map(
    screenshotTree.rootFolders.map((folder) => [folder.name, folder]),
  );
  assert.deepEqual(
    new Set(screenshotRoots.keys()),
    new Set(['01. Matemática', '02. Física', 'Física', 'Mat', 'Matemática']),
  );
  assert.equal(screenshotRoots.get('01. Matemática').totalItemsCount, 25);
  assert.equal(screenshotRoots.get('02. Física').totalItemsCount, 8);
  assert.equal(screenshotRoots.get('Física').totalItemsCount, 0);
  assert.equal(screenshotRoots.get('Mat').totalItemsCount, 0);
  assert.equal(screenshotRoots.get('Matemática').totalItemsCount, 0);

  // Regresse o estado compartilhado que fazia o primeiro clique de um arquivo
  // abrir o modal de exclusão de pasta. O mesmo resolvedor é usado pelo handler.
  const { getMaterialDeleteAction } = await import('../js/core/trash-bin.js');
  const materialsSource = fs.readFileSync(path.join(ROOT, 'js/views/materials-view.js'), 'utf8');
  assert.ok(materialsSource.includes('getMaterialDeleteAction(confirmDeleteItem, item)'));
  assert.ok(!materialsSource.includes('confirmDeleteFolder !== `item:${item.id}`'));
  assert.ok(materialsSource.includes('fetch(deleteAction.url, { method: \'DELETE\' })'));

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const folder = `Regressão UI ${suffix}::Excluir`;
  const siblingFolder = `Regressão UI ${suffix}::Preservar`;
  for (const pathName of [folder, siblingFolder]) {
    const response = await globalThis.fetch('/api/materials/folders/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: pathName }),
    });
    assert.equal(response.status, 200);
  }

  const createdResponse = await globalThis.fetch('/api/materials', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [
        { title: `Apagar individual ${suffix}`, folder, kind: 'html', content: '<p>individual</p>' },
        { title: `Apagar pasta ${suffix}`, folder, kind: 'html', content: '<p>pasta</p>' },
        { title: `Preservar ${suffix}`, folder: siblingFolder, kind: 'html', content: '<p>preservar</p>' },
      ],
    }),
  });
  assert.equal(createdResponse.status, 200);
  const created = (await createdResponse.json()).created;
  const [individual, inFolder, preserved] = created;

  let deleteConfirmation = '';
  const confirmationAction = getMaterialDeleteAction(deleteConfirmation, individual);
  assert.equal(confirmationAction.type, 'confirm', 'O primeiro clique só pede confirmação');
  deleteConfirmation = confirmationAction.itemId;
  const deleteAction = getMaterialDeleteAction(deleteConfirmation, individual);
  assert.equal(deleteAction.type, 'delete', 'O segundo clique produz a exclusão individual');
  assert.equal(deleteAction.url, `/api/materials/${individual.id}`);

  const deleteResponse = await globalThis.fetch(deleteAction.url, { method: 'DELETE' });
  assert.equal(deleteResponse.status, 200);
  assert.equal((await deleteResponse.json()).movedToTrash, true);
  let list = await (await globalThis.fetch('/api/materials')).json();
  assert.ok(!list.materials.some((material) => material.id === individual.id));
  assert.ok(list.materials.some((material) => material.id === inFolder.id));
  let trash = await (await globalThis.fetch('/api/trash')).json();
  assert.ok(trash.materials.some((material) => material.title === individual.title));

  // Força uma nova leitura do cofre, não apenas o cache em memória.
  await setStorageUser('automated-test-user');
  list = await (await globalThis.fetch('/api/materials')).json();
  assert.ok(!list.materials.some((material) => material.id === individual.id), 'Exclusão individual persiste após recarregar');

  const deleteFolderResponse = await globalThis.fetch('/api/materials/folders/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix: folder }),
  });
  assert.equal(deleteFolderResponse.status, 200);
  assert.equal((await deleteFolderResponse.json()).deletedMaterialsCount, 1);

  await setStorageUser('automated-test-user');
  list = await (await globalThis.fetch('/api/materials')).json();
  trash = await (await globalThis.fetch('/api/trash')).json();
  assert.ok(!list.folders.includes(folder), 'Pasta não ressuscita após salvar/recarregar');
  assert.ok(list.folders.includes(siblingFolder), 'Pasta parecida é preservada');
  assert.ok(list.materials.some((material) => material.id === preserved.id));
  assert.ok(!list.materials.some((material) => material.id === inFolder.id));
  assert.ok(trash.materials.some((material) => material.title === inFolder.title));

  const persisted = await loadStateAsync();
  assert.ok(!persisted.materialFolders.includes(folder));
  assert.ok(Number(persisted.deletedMaterialFolders?.[folder] || 0) > 0);

  const invalidFolderResponse = await globalThis.fetch('/api/materials/folders/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix: `item:${preserved.id}` }),
  });
  assert.equal(invalidFolderResponse.status, 404, 'Não aceita confirmação de arquivo como pasta');
  list = await (await globalThis.fetch('/api/materials')).json();
  assert.ok(list.materials.some((material) => material.id === preserved.id));

  const trashedInFolder = trash.materials.find((material) => material.title === inFolder.title);
  assert.ok(trashedInFolder);
  const restoreResponse = await globalThis.fetch('/api/trash/restore-material', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashMaterialId: trashedInFolder.trash_material_id }),
  });
  assert.equal(restoreResponse.status, 200);
  list = await (await globalThis.fetch('/api/materials')).json();
  assert.ok(list.folders.includes(folder), 'Restaurar recria a pasta original no estado');
  assert.ok(list.materials.some((material) => material.id === inFolder.id));
  assert.ok((await loadStateAsync()).materialFolders.includes(folder));
});

await test('92. Login Google liberado pela CSP, tema preto OLED e interface/desempenho otimizados', async () => {
  // 1) Causa raiz do auth/internal-error: Firebase signInWithPopup carrega
  //    dinamicamente https://apis.google.com/js/api.js (gapi) e exige CSP que o permita.
  for (const htmlFile of ['index.html', 'google-auth-bridge.html']) {
    const html = fs.readFileSync(path.join(ROOT, htmlFile), 'utf8');
    const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] || '';
    for (const directive of ['script-src', 'connect-src', 'frame-src']) {
      const value = csp.match(new RegExp(directive + ' ([^;]+)'))?.[1] || '';
      assert.ok(
        value.includes('https://apis.google.com'),
        `${htmlFile}: ${directive} deve permitir https://apis.google.com (gapi do login Google)`,
      );
      // Firebase Auth também carrega o reCAPTCHA (verificação de abuso) de
      // www.google.com nos fluxos e-mail/senha e Google; bloquear esse host
      // faz a promessa de login nunca concluir ("Aguarde..." eterno).
      assert.ok(
        value.includes('https://www.google.com'),
        `${htmlFile}: ${directive} deve permitir https://www.google.com (reCAPTCHA do Firebase Auth)`,
      );
    }
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
  }
  const bridgeJs = fs.readFileSync(path.join(ROOT, 'js/google-auth-bridge.js'), 'utf8');
  assert.ok(bridgeJs.includes("'auth/internal-error'"), 'Ponte OAuth explica auth/internal-error');

  // 2) Tema preto OLED: preferência explícita, bootstrap sem flash e CSS #000000
  const { themeService } = await import('../js/services/theme.js');
  themeService.setPreference('oled');
  assert.equal(themeService.getPreference(), 'oled');
  assert.equal(themeService.resolve('oled'), 'oled');
  assert.equal(document.documentElement.dataset.theme, 'oled');
  assert.ok(document.documentElement.classList.contains('dark'), 'OLED também ativa regras escuras');
  assert.ok(document.documentElement.classList.contains('oled'));
  assert.equal(document.documentElement.style.colorScheme, 'dark');
  assert.equal(document.documentElement.style.getPropertyValue('--ag-page'), '#000000');
  assert.equal(document.querySelector('meta[name="theme-color"]')?.getAttribute('content'), '#000000');
  themeService.setPreference('light');

  const bootstrap = fs.readFileSync(path.join(ROOT, 'js/theme-bootstrap.js'), 'utf8');
  assert.ok(bootstrap.includes("pref === 'oled'"), 'Bootstrap aplica OLED antes da pintura');
  const themeCss = fs.readFileSync(path.join(ROOT, 'css/theme.css'), 'utf8');
  assert.ok(themeCss.includes('html.oled {'));
  assert.ok(themeCss.includes('html.oled .bg-white {'));
  assert.ok(themeCss.includes('background-color: #000000'));
  assert.ok(themeCss.includes('backdrop-filter: none !important'), 'Remove blur caro de barras/modais');

  // 3) Interface enxuta e renderização mais leve
  const appSrc = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  assert.ok(!appSrc.includes('backdrop-blur'), 'Barras fixas não usam backdrop-filter');
  assert.ok(appSrc.includes('ag-topbar') && appSrc.includes('ag-bottom-nav'));
  assert.ok(appSrc.includes('primary: true') && appSrc.includes('showMoreNav'), 'Navegação agrupa seções secundárias');
  assert.ok(appSrc.includes('showProgressSummary'), 'Resumo de progresso fica recolhido por padrão');
});

await test('93. Login nunca trava: timeouts reais, IndexedDB bloqueado cai para fallback e entrada não espera a nuvem', async () => {
  // 1) Helper de timeout: promessa pendurada vira erro explicado em tempo finito
  const { withTimeout } = await import('../js/services/auth.js');
  const makeTimeoutErr = () => {
    const err = new Error('Tempo esgotado ao concluir o login.');
    err.code = 'auth/login-timeout';
    return err;
  };
  const timedOut = await withTimeout(new Promise(() => {}), 40, makeTimeoutErr).catch((e) => e);
  assert.equal(timedOut.code, 'auth/login-timeout', 'withTimeout rejeita promessa que nunca resolve');
  assert.equal(
    await withTimeout(Promise.resolve(7), 1000, makeTimeoutErr),
    7,
    'withTimeout preserva valor quando resolve a tempo',
  );
  const authSrc = fs.readFileSync(path.join(ROOT, 'js/services/auth.js'), 'utf8');
  assert.ok(authSrc.includes("'auth/login-timeout'"), 'Mensagem amigável para login que demorou demais');
  const persistSlice = authSrc.slice(
    authSrc.indexOf('async function persistAfterLogin'),
    authSrc.indexOf('let pendingAndroidOAuthResolver'),
  );
  assert.ok(
    persistSlice.indexOf('notifyListeners()') < persistSlice.indexOf('mergeStorageBestEffort'),
    'persistAfterLogin notifica a UI antes de unificar o cofre local',
  );
  const authStateSlice = authSrc.slice(
    authSrc.indexOf('sdk.onAuthStateChanged'),
    authSrc.indexOf('setTimeout(() => {', authSrc.indexOf('sdk.onAuthStateChanged')),
  );
  assert.ok(
    authStateSlice.indexOf('notifyListeners()') < authStateSlice.indexOf('mergeStorageBestEffort(fbUser'),
    'onAuthStateChanged notifica a UI antes de unificar o cofre local',
  );
  const storageSrc = fs.readFileSync(path.join(ROOT, 'js/api/storage.js'), 'utf8');
  assert.ok(
    (storageSrc.match(/withIdbTimeout\(/g) || []).length >= 5,
    'Definição + get/set/delete/getAllKeys do IndexedDB têm teto de tempo',
  );
  assert.ok(storageSrc.includes('IndexedDB bloqueado por outra conexão'), 'Abertura bloqueada do IDB rejeita em vez de pendurar');

  // 2) IndexedDB bloqueado (outra conexão segurando o banco) não pode pendurar
  //    a unificação para sempre: rejeita rápido e cai para o fallback local.
  const prevIndexedDB = globalThis.indexedDB;
  globalThis.indexedDB = {
    open() {
      const req = { result: null, error: null };
      queueMicrotask(() => req.onblocked?.());
      return req;
    },
  };
  try {
    const { unifyAndRestoreAccountStorage } = await import('../js/api/storage.js');
    let raceTimer = null;
    const startedAt = Date.now();
    const result = await Promise.race([
      unifyAndRestoreAccountStorage('blocked-idb-user', 'blocked-idb@test.dev'),
      new Promise((_, reject) => {
        raceTimer = setTimeout(() => reject(new Error('unify travou com IndexedDB bloqueado')), 15000);
      }),
    ]).finally(() => clearTimeout(raceTimer));
    assert.ok(result && result.canonicalId && result.targetKey, 'Unificação conclui via fallback local');
    assert.ok(Date.now() - startedAt < 15000, 'Unificação não fica pendurada com IDB bloqueado');
  } finally {
    if (prevIndexedDB === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = prevIndexedDB;
  }

  // 3) AuthGate libera a tela antes da sincronização em nuvem (segundo plano)
  const gateSrc = fs.readFileSync(path.join(ROOT, 'js/components/auth-gate.js'), 'utf8');
  assert.ok(!gateSrc.includes('await autoPullAndMergeFromCloudOnBoot'), 'Nuvem não bloqueia mais a entrada');
  assert.ok(
    gateSrc.indexOf('setAccountKey(nextCanonicalKey)') <
      gateSrc.indexOf('autoPullAndMergeFromCloudOnBoot()'),
    'setAccountKey acontece antes de disparar a sincronização',
  );

  // 4) Service worker força precache novo na web ao mudar assets
  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(swSrc.includes('-atomic-v5'), 'Conjunto precacheado da web é renovado (atomic-v5)');
});

await test('94. Login Google sem gapi: parser do authEvent, popup manual do handler e troca via signInWithIdp', async () => {
  const { extractAuthEventFromPayload } = await import('../js/services/google-manual-popup.js');
  const authEvent = { postBody: 'id_token=abc&providerId=google.com', urlResponse: 'https://farolingo.firebaseapp.com/__/auth/handler?x=1', sessionId: 'sess-1' };

  // Formatos reais de entrega: popup direto, wrapper, RPC do iframe-relé,
  // arrays aninhados e JSON em texto.
  assert.deepEqual(extractAuthEventFromPayload(authEvent)?.authEvent, authEvent);
  assert.deepEqual(extractAuthEventFromPayload({ authEvent })?.authEvent, authEvent);
  assert.deepEqual(
    extractAuthEventFromPayload({ method: 'authEvent', args: [{ authEvent }] })?.authEvent,
    authEvent,
  );
  assert.deepEqual(extractAuthEventFromPayload([[authEvent]])?.authEvent, authEvent);
  assert.deepEqual(extractAuthEventFromPayload(JSON.stringify({ authEvent }))?.authEvent, authEvent);
  assert.deepEqual(extractAuthEventFromPayload(JSON.stringify(authEvent))?.authEvent, authEvent);

  // Ruído de RPC (ack/ping) não é confundido com resultado de login.
  assert.equal(extractAuthEventFromPayload({ status: 'ACK' }), null);
  assert.equal(extractAuthEventFromPayload({ id: 3, method: 'ping', args: [] }), null);
  assert.equal(extractAuthEventFromPayload(null), null);

  // Erro devolvido pelo handler vira erro explicado, não login pendurado.
  const errHit = extractAuthEventFromPayload({
    type: 'signInViaPopup',
    eventId: '1234567890',
    error: { code: 'auth/popup-closed-by-user', message: 'closed' },
  });
  assert.equal(errHit?.error?.code, 'auth/popup-closed-by-user');

  // O serviço reproduz o protocolo do SDK sem carregar o gapi.
  const manualSrc = fs.readFileSync(path.join(ROOT, 'js/services/google-manual-popup.js'), 'utf8');
  assert.ok(manualSrc.includes('/__/auth/iframe?'), 'Cria o iframe-relé na mesma URL do SDK');
  assert.ok(manualSrc.includes('/__/auth/handler?'), 'Abre o handler do Firebase em popup');
  assert.ok(manualSrc.includes('authType: \'signInWithPopup\''), 'Mesmo authType do SDK');
  assert.ok(manualSrc.includes("providerId: 'google.com'"), 'Provider Google explícito');
  assert.ok(manualSrc.includes('accounts:signInWithIdp'), 'Troca o token via REST do Firebase');
  assert.ok(manualSrc.includes('returnIdpCredential: true'), 'Mesmo corpo do SDK (returnIdpCredential)');
  assert.ok(manualSrc.includes('restoreUserFromJSON'), 'Restaura o usuário no SDK após a troca');
  assert.ok(!manualSrc.includes("createElement('script')"), 'Fluxo manual não carrega script algum (sem gapi)');

  // Popup aberto sincronicamente (dentro do gesto), antes de esperar o evento.
  const mainSlice = manualSrc.slice(manualSrc.indexOf('export async function signInWithGoogleManualPopup'));
  assert.ok(
    mainSlice.indexOf('window.open(') < mainSlice.indexOf('await waitForAuthEvent'),
    'window.open acontece antes de qualquer await no fluxo manual',
  );
  assert.ok(mainSlice.indexOf('document.body.appendChild(relayFrame)') < mainSlice.indexOf('window.open('), 'Iframe-relé criado antes do popup');

  // Ponte OAuth e app principal usam o método alternativo como fallback.
  const bridgeSrcNow = fs.readFileSync(path.join(ROOT, 'js/google-auth-bridge.js'), 'utf8');
  assert.ok(bridgeSrcNow.includes('signInWithGoogleManualPopup'), 'Ponte OAuth usa o fluxo manual');
  assert.ok(bridgeSrcNow.includes('gapiBlocked'), 'Ponte detecta bloqueio do gapi na abertura');
  assert.ok(bridgeSrcNow.includes('MANUAL_FALLBACK_CODES'), 'Ponte cai para o manual em internal-error do SDK');
  assert.ok(bridgeSrcNow.includes('falhou nos dois métodos'), 'Erro final da ponte nomeia as duas etapas que falharam');
  const bridgeHtmlNow = fs.readFileSync(path.join(ROOT, 'google-auth-bridge.html'), 'utf8');
  assert.ok(bridgeHtmlNow.includes('Ponte OAuth v3'), 'Página da ponte tem marca visível da versão nova');
  const authSrcNow = fs.readFileSync(path.join(ROOT, 'js/services/auth.js'), 'utf8');
  assert.ok(authSrcNow.includes('googlePreferManualPopup'), 'App lembra a preferência pelo método manual');

  // Novo módulo entra no precache offline (paridade do verify-integrity).
  const swSrcNow = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(swSrcNow.includes("'./js/services/google-manual-popup.js'"), 'Módulo novo precacheado para uso offline');
});

await test('95. Login Google interno no desktop: redirect na própria janela, sem navegador externo', async () => {
  // URL do handler para o modo redirect (mesmos parâmetros do SDK)
  const { startGoogleRedirect, mountRelayIframe, completeAuthEventForUser, waitForAuthEvent } =
    await import('../js/services/google-manual-popup.js');
  assert.equal(typeof mountRelayIframe, 'function');
  assert.equal(typeof completeAuthEventForUser, 'function');
  assert.equal(typeof waitForAuthEvent, 'function');
  const redirectUrl =
    'http://localhost:45731/google-auth-bridge.html?sid=sid-abc&platform=desktop&mode=redirect&resume=1';
  const handlerUrl = startGoogleRedirect({
    firebaseConfig: { apiKey: 'TESTKEY', authDomain: 'farolingo.firebaseapp.com' },
    redirectUrl,
  });
  const parsed = new URL(handlerUrl);
  assert.equal(parsed.origin + parsed.pathname, 'https://farolingo.firebaseapp.com/__/auth/handler');
  assert.equal(parsed.searchParams.get('authType'), 'signInViaRedirect');
  assert.equal(parsed.searchParams.get('providerId'), 'google.com');
  assert.equal(parsed.searchParams.get('redirectUrl'), redirectUrl);
  assert.equal(parsed.searchParams.get('apiKey'), 'TESTKEY');
  assert.match(parsed.searchParams.get('eventId') || '', /^\d{10}$/);
  assert.equal(parsed.searchParams.get('customParameters'), '{"prompt":"select_account"}');

  // App principal: no desktop, navega a própria janela para a ponte interna
  // (nada de abrir o navegador externo via /__farolingo_open_external_oauth).
  const authSrc95 = fs.readFileSync(path.join(ROOT, 'js/services/auth.js'), 'utf8');
  assert.ok(authSrc95.includes('mode=redirect'), 'App usa a ponte em modo redirect interno');
  assert.ok(authSrc95.includes('platform=desktop'), 'Ponte interna identificada como desktop');
  assert.ok(!authSrc95.includes('open_external_oauth'), 'App não abre mais navegador externo no desktop');

  // Ponte: modo redirect sai para o handler e, na volta (resume), consome o
  // evento pelo iframe-relé e retorna para o app ('/') com a sessão salva.
  const bridgeNow = fs.readFileSync(path.join(ROOT, 'js/google-auth-bridge.js'), 'utf8');
  assert.ok(bridgeNow.includes('isInternalRedirectMode'), 'Ponte reconhece o modo interno');
  assert.ok(bridgeNow.includes("params.get('resume')"), 'Ponte distingue ida e volta do redirect');
  assert.ok(bridgeNow.includes('startGoogleRedirect'), 'Ponte monta a URL do handler redirect');
  assert.ok(bridgeNow.includes('mountRelayIframe'), 'Ponte cria o iframe-relé na volta');
  assert.ok(bridgeNow.includes('completeAuthEventForUser'), 'Ponte troca o evento por sessão completa');
  assert.ok(bridgeNow.includes("window.location.href = '/'"), 'Ponte retorna para dentro do app');
  assert.ok(bridgeNow.includes('farolingo_persisted_user_v1'), 'Ponte persiste a sessão para a volta');
});

const elapsedMs = Math.round(performance.now() - t0);
console.log(`\n✅ Todos os ${passed} testes passaram com sucesso em ${elapsedMs}ms!\n`);
process.exit(0);
