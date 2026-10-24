import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require(
  fs.realpathSync(path.join(import.meta.dirname, '../node_modules/typescript/lib/typescript.js')),
);

function tsUrl(parentURL, specifier) {
  if (!parentURL || !specifier.startsWith('.')) return null;
  if (!specifier.endsWith('.js') && !specifier.endsWith('.ts')) return null;
  const candidate = fileURLToPath(new URL(specifier.replace(/\.js$/, '.ts'), parentURL));
  return fs.existsSync(candidate) ? pathToFileURL(candidate).href : null;
}

export async function resolve(specifier, context, nextResolve) {
  const hit = tsUrl(context.parentURL, specifier);
  if (hit) return { url: hit, shortCircuit: true };
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (!url.endsWith('.ts')) return nextLoad(url, context);
  const filename = fileURLToPath(url);
  const source = fs.readFileSync(filename, 'utf8');
  const out = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  });
  return { format: 'module', source: out.outputText, shortCircuit: true };
}
