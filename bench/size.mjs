// Minified + gzipped size of each entry, with budgets. Fails when over budget.
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const budgets = { 'src/index.js': 2048, 'src/webext.js': 2048, 'src/testing.js': 3072 };
let over = false;
for (const [entry, budget] of Object.entries(budgets)) {
  const result = await build({ entryPoints: [entry], bundle: true, minify: true, format: 'esm', write: false, platform: 'neutral' });
  const code = result.outputFiles[0].contents;
  const gz = gzipSync(code).length;
  const flag = gz > budget ? 'OVER' : 'ok';
  if (gz > budget) over = true;
  console.log(`${flag.padEnd(4)} ${entry.padEnd(16)} ${String(code.length).padStart(6)} B min  ${String(gz).padStart(5)} B gzip  (budget ${budget})`);
}
if (over) process.exit(1);
