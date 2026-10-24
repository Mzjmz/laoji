import { runEval } from './run.js';

try {
  const result = await runEval({
    env: process.env,
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  });
  process.exit(result.code);
} catch (err) {
  process.stderr.write(`eval runner failed: ${err instanceof Error ? err.message : 'unknown'}\n`);
  process.exit(1);
}
