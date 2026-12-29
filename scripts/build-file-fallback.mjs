/**
 * ============================================================================
 * FAROLINGO — Gerador do Pacote Local de Contingência (`file://`)
 * Arquivo: scripts/build-file-fallback.mjs
 * Como rodar: `npm run build:fallback`
 * ============================================================================
 *
 * Mantém todos os módulos em `js/` 100% organizados em ES Modules nativos,
 * e gera `js/file-fallback.bundle.js` apenas para quando a pessoa abrir
 * `index.html` diretamente com duplo clique no explorador (`file:///...`),
 * onde navegadores bloqueiam `<script type="module">` por CORS.
 */

import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

await esbuild.build({
  entryPoints: [path.join(ROOT, 'js/main.js')],
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  charset: 'utf8',
  outfile: path.join(ROOT, 'js/file-fallback.bundle.js'),
  banner: {
    js: '/* Gerado automaticamente a partir de js/main.js para abertura direta via file:// (`npm run build:fallback`). Edite os módulos originais em js/. */',
  },
});

console.log('✓ js/file-fallback.bundle.js atualizado com sucesso!');
