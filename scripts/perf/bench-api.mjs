#!/usr/bin/env node
import { benchCli } from './perf.mjs'; benchCli(process.argv.slice(2), process.env);
