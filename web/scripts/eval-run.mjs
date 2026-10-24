// MOCK_LLM only. No real provider, no API key, no network.
import { register } from 'node:module';

await register(new URL('./eval-ts-hook.mjs', import.meta.url), { parentURL: import.meta.url });
await import(new URL('../src/server/eval/cli.ts', import.meta.url).href);
