# Omega AI

**Use it online, free, no key needed:** https://omega-ai-1gc.pages.dev

Works on any device (Windows, Mac, Linux, Android, iPhone). Online, Omega:

- builds websites and web apps with a live preview, checks them for errors and measures their layout on desktop and phone sizes
- researches on the internet (Wikipedia, DuckDuckGo, Stack Overflow, GitHub, npm) and cites its sources
- makes artifacts in the chat: reports, diagrams, charts, mini-apps, images
- runs JavaScript and real Python, and adds npm packages
- remembers things about you across projects (see and delete them in Settings)
- keeps version history you can restore, and downloads projects as .zip
- lets you sign in to sync projects and memory across your devices

Describe it, and Omega builds it. A free AI that builds websites and apps, tests them in a real browser, and automates tasks, running on your own computer on free AI models.

**Website:** https://johnelliotpaul2010-stack.github.io/revitalize/

## Install the full version (Mac and Linux)

```sh
curl -fsSL https://johnelliotpaul2010-stack.github.io/revitalize/install.sh | sh
```

Windows (PowerShell):

```
irm https://johnelliotpaul2010-stack.github.io/revitalize/install.ps1 | iex
omega keys add nvidia     # free key from https://build.nvidia.com
omega                     # opens the app; click "Install Omega app" for a Dock icon
omega autostart on        # optional: start Omega when you log in
```

Needs Node.js 24+ and git.


A coding agent that works in your project folder: it reads the code, makes changes, runs the tests, fixes what breaks, and keeps going. It runs on free open models (NVIDIA's catalog by default).

## Use it

```sh
omega                      # chat about the current folder
omega "add a login page"   # do one task, then exit
omega loop "a blog with comments and tests"   # keep working on its own until the goal is met
omega loop                 # pick up where the last loop stopped
omega web                  # the same thing in your browser
```

Options: `--dir <folder>`, `--model <id>`, `--yes` (chat: allow commands outside the safe list), `--max-tasks <n>`, `--hours <n>`.

Ctrl-C once stops after the current step; twice quits.

## Website

`omega web` opens Omega in your browser: chat or continuous mode, every step it takes (click one to see its output), Allow / Don't allow buttons when it wants to run something unusual, and a side panel with the goal's task list and the files it changed.

It runs only on your computer (bound to 127.0.0.1) and the address includes a secret code, so other websites you visit can't reach it or drive it. Options: `--port <n>` (default 4100), `--no-open`.

## Chrome extension

The `extension` folder is Omega for Chrome: a side panel that gives Omega a real tab, so it can open the site it's building, click through it, see JavaScript errors, fix the code and check again. Install steps are in `extension/README.md`.

## Continuous mode

`omega loop "goal"` plans small tasks, does one, checks it works, commits it to git, and moves on. When the queue empties it plans more, until it decides the goal is met or hits your limits. Progress lives in `.omega/tasks.md`, the full story in `.omega/log.md`, and every finished task is its own commit, so you can review or undo any step with git.

It doesn't take "done" on trust: after each task it runs the project's own tests, and if they fail it sends the work back to be fixed (twice at most) before saving it.

Dev servers and other programs that keep running are started in the background (start_process), their output can be checked, and they're stopped when the task ends.

With nobody watching, it is strict: it stays inside the folder, only runs ordinary dev commands (tests, builds, installs, local git), never reads secrets, and never pushes, publishes or deploys.

## Code review

`omega review` looks at your unsaved changes (or this branch, or the last commit) for real bugs: wrong results, crashes, security holes. It reads code only. `omega review 42` reviews GitHub pull request #42 (needs the `gh` tool); add `--comment` to post the findings on it. Every finding must quote the exact line it's about, and findings whose quote isn't in the code are dropped.

## Speed and accuracy

- Models race: if the first hasn't answered in 15 seconds, the next one is asked too, and the first answer wins.
- A project map (files and their main functions) and Omega's own notes (`.omega/memory.md`) are in its instructions, so it doesn't spend steps exploring.
- Files are read at the same time when it asks for several.
- Every file it writes is syntax-checked at once (JS, TS, JSON, Python, scripts in HTML).
- New goals start with a few questions, if anything is unclear, and a spec (`.omega/spec.md`) with a "done means" checklist.
- In the website, click any changed file or finished task to see the diff and undo it.

## Sandbox

Omega runs on macOS, Linux and Windows. On macOS (system sandbox) and Linux (bubblewrap, if installed: `sudo apt install bubblewrap`) every command Omega runs, including scripts it writes, goes through a sandbox. It can write only inside the project plus temp and package-cache folders, it can't read SSH keys, cloud credentials, API keys, browser data or mail, and it can't stop programs it didn't start. Commands also don't inherit Omega's own API keys. `OMEGA_SANDBOX=0` turns the sandbox off. On Windows commands run in cmd.exe without a sandbox, so Omega asks before anything unusual.

## Setup

Needs Node 23.6 or newer (it runs the TypeScript directly, no build step).

1. Get a free key at build.nvidia.com and put `NVIDIA_API_KEY=...` in `~/.ai-keys/nvidia.env` (or set the variable).
2. `npm link` in this folder to get the `omega` command, or run `./bin/omega.js`.

Models are tried in order and it switches when one is busy. Set your own with `--model` or `OMEGA_MODEL`; any OpenAI-compatible endpoint works via `OMEGA_BASE_URL`.

## How it's built

- `src/prompt.ts`: its working habits (understand first, follow the project, small complete steps, prove it works, be honest).
- `src/agent.ts`: the loop: ask the model, run its tools, feed back results.
- `src/tools.ts`: list, read, search, write, edit, delete, run. Every path is held to the project folder.
- `src/safety.ts`: which commands run freely, which need a yes, which never run.
- `src/sandbox.ts`: the sandbox every command runs in (macOS sandbox-exec, Linux bubblewrap) and the Windows command runner.
- `src/processes.ts`: background programs like dev servers.
- `src/loop.ts`: continuous mode.
- `src/verify.ts`: finds and runs the project's tests to check "done".
- `src/web.ts`, `src/web/page.html`: the website version.
- `src/browser.ts`, `extension/`: the Chrome bridge and extension.
- `src/cli.ts`: the terminal interface.

Tests: `npm test`.

`scripts/chrome-with-extension.mjs` starts a separate test Chrome with the extension loaded, for end-to-end checks.

## Owner

CEO: John Elliot Paul Bumpaca.
