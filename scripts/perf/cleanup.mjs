#!/usr/bin/env node
import { cleanupCli } from './perf.mjs'; cleanupCli(process.argv.slice(2), process.env);
