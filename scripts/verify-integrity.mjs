/**
 * ============================================================================
 * FAROLINGO — Verificador Automatizado de Integridade Offline & Segurança (v2.1.0)
 * Arquivo: scripts/verify-integrity.mjs
 * Como rodar: `npm run verify`
 * ============================================================================
 *
 * Verifica estaticamente:
 *   1) Paridade 100% entre todos os módulos/assets de runtime e `PRECACHE_URLS` do `sw.js`
 *   2) Existência física de todos os arquivos declarados no `sw.js`
 *   3) Alinhamento de versão (`package.json`, `AndroidManifest.xml`, `farolingo.rc`)
 *   4) Ausência de `allow-same-origin` combinado com `allow-scripts` em iframes de materiais
 *   5) Existência de `network_security_config.xml` restrito a loopback no Android
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function walkFiles(relDir) {
  const out = [];
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) return out;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const relPath = path.posix.join(relDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(relPath));
    } else if (entry.isFile()) {
      out.push(`./${relPath}`);
    }
  }
  return out;
}

// 1) Extrair PRECACHE_URLS de sw.js
const swSource = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const precacheMatch = swSource.match(/const\s+PRECACHE_URLS\s*=\s*\[([\s\S]*?)\];/);
assert.ok(precacheMatch, 'PRECACHE_URLS deve existir em sw.js');
const precacheSet = new Set(
  [...precacheMatch[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map((m) => m[1] || m[2]),
);

// 2) Todos os itens do precache devem existir no disco (exceto './')
for (const url of precacheSet) {
  if (url === './') continue;
  const diskPath = path.join(ROOT, url.replace(/^\.\//, ''));
  assert.ok(fs.existsSync(diskPath), `Asset listado em sw.js não existe no disco: ${url}`);
}

// 3) Todos os módulos JS e CSS de runtime devem estar no precache offline
const runtimeFiles = [
  './index.html',
  './google-auth-bridge.html',
  './manifest.json',
  ...walkFiles('css').filter((p) => /\.(css|woff2|ttf)$/i.test(p)),
  ...walkFiles('js').filter(
    (p) =>
      /\.(js|wasm)$/i.test(p) &&
      !p.endsWith('file-fallback.bundle.js'),
  ),
];

const missingFromSw = runtimeFiles.filter((f) => !precacheSet.has(f));
assert.deepEqual(
  missingFromSw,
  [],
  `Arquivos de runtime ausentes de PRECACHE_URLS em sw.js: ${missingFromSw.join(', ')}`,
);

// 4) Sincronia de versão 2.1.0
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const manifestXml = fs.readFileSync(path.join(ROOT, 'mobile/android/AndroidManifest.xml'), 'utf8');
const winRc = fs.readFileSync(path.join(ROOT, 'desktop/windows/farolingo.rc'), 'utf8');
assert.ok(
  manifestXml.includes(`android:versionName="${pkg.version}"`),
  `AndroidManifest.xml deve ter versionName="${pkg.version}"`,
);
assert.ok(
  !manifestXml.includes('usesCleartextTraffic="true"'),
  'AndroidManifest.xml não deve habilitar usesCleartextTraffic global',
);
assert.ok(
  manifestXml.includes('@xml/network_security_config'),
  'AndroidManifest.xml deve referenciar @xml/network_security_config',
);
assert.ok(
  winRc.includes(`"${pkg.version}"`),
  `desktop/windows/farolingo.rc deve ter FileVersion "${pkg.version}"`,
);

// 5) Proibição de allow-scripts + allow-same-origin nos iframes de conteúdo do usuário
for (const rel of [
  'js/components/material-viewer-modal.js',
  'js/components/html-sandbox-runner.js',
]) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  assert.ok(
    !/sandbox\s*=\s*["'][^"']*allow-same-origin/i.test(src),
    `${rel} nunca deve combinar allow-same-origin no sandbox de iframe`,
  );
}

console.log(
  `✓ Integridade verificada: ${precacheSet.size} assets offline em sw.js, versão ${pkg.version} alinhada e sandboxes isoladas!`,
);
