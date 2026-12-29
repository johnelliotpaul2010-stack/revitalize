// Long-running programs a task needs (dev servers, watchers). Started in the background, sandboxed like
// every command, their output kept, and all of them stopped when the task or chat ends.
import { spawn, type ChildProcess } from "node:child_process";
import { shellCommand } from "./sandbox.ts";
import { childEnv, clip } from "./tools.ts";

type Proc = { child: ChildProcess; out: string; command: string; exited: number | null };

export class Processes {
  private procs = new Map<string, Proc>();

  async start(name: string, command: string, root: string): Promise<string> {
    if (this.procs.has(name)) this.stop(name);
    const [prog, args] = shellCommand(command, root);
    const child = spawn(prog, args, { cwd: root, env: childEnv(), detached: true });
    const p: Proc = { child, out: "", command, exited: null };
    const add = (d: Buffer) => {
      p.out += d.toString();
      if (p.out.length > 100_000) p.out = p.out.slice(-50_000);
    };
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    child.on("exit", (code) => (p.exited = code ?? -1));
    child.stdin?.end();
    this.procs.set(name, p);
    // Give it a moment to start (or fail) before reporting.
    for (let i = 0; i < 20 && p.exited === null && !/listening|ready|started|serving|localhost:\d+|http:\/\/[\w.]+:\d+/i.test(p.out); i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 300));
    return p.exited === null ? `Started "${name}" in the background (it keeps running).\nOutput so far:\n${clip(p.out.trim(), 3000) || "(none yet)"}` : `"${name}" stopped straight away (exit code ${p.exited}).\nOutput:\n${clip(p.out.trim(), 4000) || "(none)"}`;
  }

  output(name: string): string {
    const p = this.procs.get(name);
    if (!p) return `No background program called "${name}". Running: ${this.list() || "none"}.`;
    return `${p.exited === null ? "Running" : `Stopped (exit code ${p.exited})`}: ${p.command}\nRecent output:\n${clip(p.out.trim(), 6000) || "(none)"}`;
  }

  stop(name: string): boolean {
    const p = this.procs.get(name);
    if (!p) return false;
    try {
      process.kill(-p.child.pid!, "SIGTERM");
      setTimeout(() => {
        try {
          process.kill(-p.child.pid!, "SIGKILL");
        } catch {
          /* gone */
        }
      }, 2000).unref();
    } catch {
      /* already gone */
    }
    this.procs.delete(name);
    return true;
  }

  stopAll() {
    for (const name of [...this.procs.keys()]) this.stop(name);
  }

  list() {
    return [...this.procs.entries()].map(([n, p]) => `${n}${p.exited === null ? "" : " (stopped)"}`).join(", ");
  }
}
