import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { runShell } from "../src/tools.ts";
import { sandboxAvailable } from "../src/sandbox.ts";

const skip = !sandboxAvailable() && "macOS sandbox not available here";

test("sandbox: scripts can't write outside the project, read keys, or stop other programs", { skip }, async () => {
  const root = mkdtempSync(join(tmpdir(), "cobalt-sbx-"));
  const outside = join(homedir(), `cobalt-sbx-escape-${process.pid}.txt`);
  const victim = spawn("sleep", ["60"]);
  try {
    const r = await runShell(
      `echo ok > inside.txt && echo WROTE_INSIDE;
       python3 -c "open('${outside}','w').write('x')" 2>/dev/null && echo WROTE_OUTSIDE;
       node -e "process.kill(${victim.pid})" 2>/dev/null && echo KILLED_OTHER;
       ls ~/.ssh >/dev/null 2>&1 && echo READ_SSH;
       sleep 5 & kill $! && echo KILLED_OWN`,
      root,
      30,
    );
    assert.match(r.out, /WROTE_INSIDE/);
    assert.match(r.out, /KILLED_OWN/, "a command can still stop what it started");
    assert.doesNotMatch(r.out, /WROTE_OUTSIDE|KILLED_OTHER|READ_SSH/);
    assert.ok(!existsSync(outside));
    assert.equal(victim.exitCode, null, "the other program is still running");
  } finally {
    victim.kill();
    rmSync(outside, { force: true });
  }
});

test("commands don't see Cobalt's API key", async () => {
  process.env.NVIDIA_API_KEY ??= "test-key-value";
  const r = await runShell("env", mkdtempSync(join(tmpdir(), "cobalt-env-")), 10);
  assert.doesNotMatch(r.out, /NVIDIA_API_KEY/);
});
