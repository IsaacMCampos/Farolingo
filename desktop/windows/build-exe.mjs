/**
 * ============================================================================
 * FAROLINGO DESKTOP — Compilador do Aplicativo Nativo Windows (`.exe`)
 * Arquivo: desktop/windows/build-exe.mjs
 * Como rodar: `npm run build:exe`
 * ============================================================================
 *
 * Empacota:
 *   1) Todos os módulos e arquivos do Farolingo em `embedded_assets.h`
 *   2) A biblioteca oficial assinada `WebView2Loader.dll` (x64) em `embedded_wv2.h`
 *   3) O ícone e manifesto DPI-aware em `farolingo.rc`
 *
 * Gera um arquivo `Farolingo-Desktop.exe` único, 100% portátil e nativo:
 * abre em sua própria janela Win32 dedicada (sem abrir abas no navegador!).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const HEADER_ASSETS = path.join(__dirname, 'embedded_assets.h');
const HEADER_WV2 = path.join(__dirname, 'embedded_wv2.h');
const WV2_DLL_PATH = path.join(__dirname, 'webview2', 'WebView2Loader.dll');
const RES_OBJ = path.join('/tmp', 'farolingo_res.o');
const OUT_EXE = path.join(ROOT, 'Farolingo-Desktop.exe');

function formatByteArray(buf, symbolName) {
  const chunks = [];
  for (let i = 0; i < buf.length; i += 24) {
    const slice = buf.subarray(i, Math.min(i + 24, buf.length));
    chunks.push('  ' + Array.from(slice, (b) => b.toString()).join(','));
  }
  return [
    `static const unsigned char ${symbolName}[] = {`,
    chunks.join(',\n') || '  0',
    '};',
    `static const size_t ${symbolName}_SIZE = ${buf.length}u;`,
  ].join('\n');
}

function collectWebFiles() {
  const files = [];

  function addFile(relPosix) {
    const full = path.join(ROOT, relPosix);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      files.push({ urlPath: '/' + relPosix, fullPath: full });
    }
  }

  function walkDir(relDir) {
    const absDir = path.join(ROOT, relDir);
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const nextRel = path.posix.join(relDir, entry.name);
      if (entry.isDirectory()) {
        walkDir(nextRel);
      } else if (entry.isFile()) {
        if (entry.name === 'file-fallback.bundle.js') continue;
        addFile(nextRel);
      }
    }
  }

  addFile('index.html');
  addFile('google-auth-bridge.html');
  addFile('manifest.json');
  addFile('sw.js');
  walkDir('icons');
  walkDir('css');
  walkDir('js');

  return files;
}

const assets = collectWebFiles();
const assetHeaderLines = [
  '/* Arquivo gerado automaticamente por desktop/windows/build-exe.mjs */',
  '#ifndef FAROLINGO_EMBEDDED_ASSETS_H',
  '#define FAROLINGO_EMBEDDED_ASSETS_H',
  '#include <stddef.h>',
  '',
  'typedef struct {',
  '  const char *path;',
  '  const unsigned char *data;',
  '  size_t size;',
  '} EmbeddedAsset;',
  '',
];

assets.forEach((asset, idx) => {
  const buf = fs.readFileSync(asset.fullPath);
  assetHeaderLines.push(formatByteArray(buf, `ASSET_DATA_${idx}`));
});

assetHeaderLines.push('');
assetHeaderLines.push('static const EmbeddedAsset EMBEDDED_ASSETS[] = {');
assets.forEach((asset, idx) => {
  const size = fs.statSync(asset.fullPath).size;
  assetHeaderLines.push(`  { ${JSON.stringify(asset.urlPath)}, ASSET_DATA_${idx}, ${size}u },`);
});
assetHeaderLines.push('};');
assetHeaderLines.push(`static const size_t EMBEDDED_ASSETS_COUNT = ${assets.length}u;`);
assetHeaderLines.push('#endif');

fs.writeFileSync(HEADER_ASSETS, assetHeaderLines.join('\n'), 'utf8');

const wv2Buf = fs.readFileSync(WV2_DLL_PATH);
fs.writeFileSync(
  HEADER_WV2,
  [
    '/* WebView2Loader.dll oficial embutida por desktop/windows/build-exe.mjs */',
    '#ifndef FAROLINGO_EMBEDDED_WV2_H',
    '#define FAROLINGO_EMBEDDED_WV2_H',
    '#include <stddef.h>',
    formatByteArray(wv2Buf, 'EMBEDDED_WV2_LOADER_DLL'),
    '#endif',
  ].join('\n'),
  'utf8',
);

execFileSync('x86_64-w64-mingw32-windres', ['farolingo.rc', '-O', 'coff', '-o', RES_OBJ], {
  cwd: __dirname,
  stdio: 'inherit',
});

execFileSync(
  'x86_64-w64-mingw32-gcc',
  [
    '-O2',
    '-Wall',
    '-Wextra',
    '-mwindows',
    '-static',
    '-isystem',
    path.join(__dirname, 'webview2'),
    'farolingo_desktop.c',
    RES_OBJ,
    '-lole32',
    '-luuid',
    '-lws2_32',
    '-lshell32',
    '-lshlwapi',
    '-ladvapi32',
    '-luser32',
    '-lgdi32',
    '-o',
    OUT_EXE,
  ],
  { cwd: __dirname, stdio: 'inherit' },
);

fs.unlinkSync(HEADER_ASSETS);
fs.unlinkSync(HEADER_WV2);

const parentWorkspace = path.resolve(ROOT, '..');
if (fs.existsSync(parentWorkspace) && parentWorkspace !== ROOT) {
  try {
    fs.copyFileSync(OUT_EXE, path.join(parentWorkspace, 'Farolingo-Desktop.exe'));
  } catch {}
}

const sizeMb = (fs.statSync(OUT_EXE).size / (1024 * 1024)).toFixed(2);
console.log(
  `✓ Aplicativo Nativo Windows gerado: Farolingo-Desktop.exe (${sizeMb} MB, janela Win32 + WebView2 embutido, ${assets.length} arquivos)!`,
);
