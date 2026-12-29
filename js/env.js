/**
 * ============================================================================
 * FAROLINGO — Ponte de Ambiente e Bibliotecas Globais (ES Modules)
 * Arquivo: js/env.js
 * ============================================================================
 *
 * Centraliza o acesso às bibliotecas externas carregadas em `js/vendor/*`
 * (React, ReactDOM, htm, Icons, JSZip, KaTeX, SQL.js, Firebase e Confetti).
 *
 * Por que este arquivo existe?
 *   - Permite que todos os módulos do projeto usem `import` / `export` nativos
 *     do navegador sem precisar de Webpack, Vite ou Node para rodar.
 *   - Permite executar os mesmos módulos diretamente nos testes automatizados
 *     em Node.js (`node tests/run-tests.mjs`).
 */

const rootScope = typeof window !== 'undefined' ? window : globalThis;

export const AG = (rootScope.AG = rootScope.AG || {});
export const React = rootScope.React;
export const ReactDOM = rootScope.ReactDOM;
export const htm = rootScope.htm;
export const jsx = rootScope.htm && rootScope.React ? rootScope.htm.bind(rootScope.React.createElement) : () => null;
export const Icons = rootScope.Icons || {};

export function getJSZip() {
  return rootScope.JSZip || globalThis.JSZip;
}

export function triggerConfetti(opts) {
  if (typeof rootScope.confetti === 'function') {
    rootScope.confetti(opts);
  }
}

export function registerOnAG(exportsObj) {
  if (exportsObj && typeof exportsObj === 'object') {
    Object.assign(AG, exportsObj);
  }
  return exportsObj;
}
