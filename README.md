# Cobalt

A coding agent that works in your project folder: it reads the code, makes changes, runs the tests, fixes what breaks, and keeps going. It runs on free open models (NVIDIA's catalog by default).

## Use it

```sh
cobalt                      # chat about the current folder
cobalt "add a login page"   # do one task, then exit
cobalt loop "a blog with comments and tests"   # keep working on its own until the goal is met
cobalt loop                 # pick up where the last loop stopped
cobalt web                  # the same thing in your browser
```

Options: `--dir <folder>`, `--model <id>`, `--yes` (chat: allow commands outside the safe list), `--max-tasks <n>`, `--hours <n>`.

Ctrl-C once stops after the current step; twice quits.

## Website

`cobalt web` opens Cobalt in your browser: chat or continuous mode, every step it takes (click one to see its output), Allow / Don't allow buttons when it wants to run something unusual, and a side panel with the goal's task list and the files it changed.

It runs only on your computer (bound to 127.0.0.1) and the address includes a secret code, so other websites you visit can't reach it or drive it. Options: `--port <n>` (default 4100), `--no-open`.

## Chrome extension

The `extension` folder is Cobalt for Chrome: a side panel that gives Cobalt a real tab, so it can open the site it's building, click through it, see JavaScript errors, fix the code and check again. Install steps are in `extension/README.md`.

## Continuous mode

`cobalt loop "goal"` plans small tasks, does one, checks it works, commits it to git, and moves on. When the queue empties it plans more, until it decides the goal is met or hits your limits. Progress lives in `.cobalt/tasks.md`, the full story in `.cobalt/log.md`, and every finished task is its own commit, so you can review or undo any step with git.

It doesn't take "done" on trust: after each task it runs the project's own tests, and if they fail it sends the work back to be fixed (twice at most) before saving it.

Dev servers and other programs that keep running are started in the background (start_process), their output can be checked, and they're stopped when the task ends.

With nobody watching, it is strict: it stays inside the folder, only runs ordinary dev commands (tests, builds, installs, local git), never reads secrets, and never pushes, publishes or deploys.

## Code review

`cobalt review` looks at your unsaved changes (or this branch, or the last commit) for real bugs: wrong results, crashes, security holes. It reads code only. `cobalt review 42` reviews GitHub pull request #42 (needs the `gh` tool); add `--comment` to post the findings on it. Every finding must quote the exact line it's about, and findings whose quote isn't in the code are dropped.

## Speed and accuracy

- Models race: if the first hasn't answered in 15 seconds, the next one is asked too, and the first answer wins.
- A project map (files and their main functions) and Cobalt's own notes (`.cobalt/memory.md`) are in its instructions, so it doesn't spend steps exploring.
- Files are read at the same time when it asks for several.
- Every file it writes is syntax-checked at once (JS, TS, JSON, Python, scripts in HTML).
- New goals start with a few questions, if anything is unclear, and a spec (`.cobalt/spec.md`) with a "done means" checklist.
- In the website, click any changed file or finished task to see the diff and undo it.

## Sandbox

On macOS every command Cobalt runs (including scripts it writes) goes through the system sandbox. It can write only inside the project plus temp and package-cache folders, it can't read SSH keys, cloud credentials, API keys, browser data or mail, and it can't stop programs it didn't start. Commands also don't inherit Cobalt's own API keys. `COBALT_SANDBOX=0` turns the sandbox off.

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
- `src/sandbox.ts`: the macOS sandbox every command runs in.
- `src/processes.ts`: background programs like dev servers.
- `src/loop.ts`: continuous mode.
- `src/verify.ts`: finds and runs the project's tests to check "done".
- `src/web.ts`, `src/web/page.html`: the website version.
- `src/browser.ts`, `extension/`: the Chrome bridge and extension.
- `src/cli.ts`: the terminal interface.

Tests: `npm test`.

`scripts/chrome-with-extension.mjs` starts a separate test Chrome with the extension loaded, for end-to-end checks.
