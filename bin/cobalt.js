#!/usr/bin/env -S node --use-system-ca
// --use-system-ca: trust the computer's own certificates (some networks need it to reach the model).
// Node 23.6+ runs TypeScript directly (types are stripped), so there is no build step.
import "../src/cli.ts";
