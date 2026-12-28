# Cobalt

A coding agent that works in your project folder: it reads the code, makes changes, runs the tests, fixes what breaks, and keeps going. It runs on free open models (NVIDIA's catalog by default).

## Use it

```sh
cobalt                      # chat about the current folder
cobalt "add a login page"   # do one task, then exit
cobalt loop "a blog with comments and tests"   # keep working on its own until the goal is met
cobalt loop                 # pick up where the last loop stopped
```

Options: `--dir <folder>`, `--model <id>`, `--yes` (chat: allow commands outside the safe list), `--max-tasks <n>`, `--hours <n>`.

Ctrl-C once stops after the current step; twice quits.

## Continuous mode

`cobalt loop "goal"` plans small tasks, does one, checks it works, commits it to git, and moves on. When the queue empties it plans more, until it decides the goal is met or hits your limits. Progress lives in `.cobalt/tasks.md`, the full story in `.cobalt/log.md`, and every finished task is its own commit, so you can review or undo any step with git.

With nobody watching, it is strict: it stays inside the folder, only runs ordinary dev commands (tests, builds, installs, local git), never reads secrets, and never pushes, publishes or deploys.

## Setup

Needs Node 23.6 or newer (it runs the TypeScript directly, no build step).

1. Get a free key at build.nvidia.com and put `NVIDIA_API_KEY=...` in `~/.ai-keys/nvidia.env` (or set the variable).
2. `npm link` in this folder to get the `cobalt` command, or run `./bin/cobalt.js`.

Models are tried in order and it switches when one is busy. Set your own with `--model` or `COBALT_MODEL`; any OpenAI-compatible endpoint works via `COBALT_BASE_URL`.

## How it's built

- `src/prompt.ts`: its working habits (understand first, follow the project, small complete steps, prove it works, be honest).
- `src/agent.ts`: the loop: ask the model, run its tools, feed back results.
- `src/tools.ts`: list, read, search, write, edit, delete, run. Every path is held to the project folder.
- `src/safety.ts`: which commands run freely, which need a yes, which never run.
- `src/loop.ts`: continuous mode.
- `src/cli.ts`: the terminal interface.

Tests: `npm test`.

Coming next: a local website version, then a Chrome extension, both on the same engine.
