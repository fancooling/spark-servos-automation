import { build } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';

const GAS_ENTRYPOINTS = [
  'syncGoBildaOrders',
  'forceRefreshAllOrders',
];

const footer =
  '\n// Top-level Google Apps Script entry points\n' +
  GAS_ENTRYPOINTS.map(
    (fn) => `function ${fn}() { return __gobildaTracker.${fn}(); }`
  ).join('\n') +
  '\n';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  outfile: 'dist/gobilda_order_tracker.js',
  format: 'iife',
  globalName: '__gobildaTracker',
  target: 'es2020',
  minify: false,
  footer: { js: footer },
});

copyFileSync('appsscript.json', 'dist/appsscript.json');
console.log('Built dist/gobilda_order_tracker.js and copied dist/appsscript.json');
