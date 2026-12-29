// What Cobalt changed, and undoing it: per file (not yet saved in git) or per finished task (a commit).
// git runs with plain arguments (no shell), and only on files/commits git itself just listed.
import { execFile } from "node:child_process";
import { rmSync } from "node:fs";

function git(root: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile("git", ["-c", "core.quotepath=off", ...args], { cwd: root, timeout: 30_000, maxBuffer: 8 << 20 }, (e, out, err) => resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: out + (e ? err : "") }));
  });
}

export type FileChange = { status: string; path: string };
export type Commit = { sha: string; subject: string; when: string };

export async function changedFiles(root: string): Promise<FileChange[] | null> {
  const r = await git(root, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  if (r.code !== 0) return null;
  const parts = r.out.split("\0").filter(Boolean), files: FileChange[] = [];
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i].slice(0, 2), path = parts[i].slice(3);
    if (status.startsWith("R")) i++; // a rename is followed by its old name
    if (!path.startsWith(".cobalt/")) files.push({ status: status.trim() || "M", path });
  }
  return files.slice(0, 300);
}

export async function recentCommits(root: string, n = 15): Promise<Commit[]> {
  const r = await git(root, ["log", `-${n}`, "--format=%h%x09%cr%x09%s"]);
  if (r.code !== 0) return [];
  return r.out.trim().split("\n").filter(Boolean).map((l) => {
    const [sha, when, ...subject] = l.split("\t");
    return { sha, when, subject: subject.join("\t") };
  });
}

export async function fileDiff(root: string, path: string): Promise<string> {
  const files = (await changedFiles(root)) ?? [];
  const f = files.find((x) => x.path === path);
  if (!f) return "That file has no unsaved changes.";
  if (f.status === "??") return (await git(root, ["diff", "--no-index", "--", "/dev/null", path])).out || "(new empty file)";
  return (await git(root, ["diff", "HEAD", "--", path])).out || "(no text changes)";
}

export async function commitDiff(root: string, sha: string): Promise<string> {
  if (!(await recentCommits(root, 50)).some((c) => c.sha === sha)) return "Unknown change.";
  return (await git(root, ["show", "--stat", "--patch", "--format=%s%n%cr%n", sha])).out.slice(0, 200_000);
}

/** Put one file back as it was at the last commit (a new file is removed). */
export async function undoFile(root: string, path: string): Promise<string> {
  const f = ((await changedFiles(root)) ?? []).find((x) => x.path === path);
  if (!f) return "Nothing to undo for that file.";
  if (f.status === "??") {
    rmSync(`${root}/${path}`, { force: true });
    return `Removed the new file ${path}.`;
  }
  const r = await git(root, ["restore", "--staged", "--worktree", "--source=HEAD", "--", path]);
  return r.code === 0 ? `Put ${path} back as it was.` : `Couldn't undo: ${r.out.slice(0, 300)}`;
}

/** Undo a finished task by adding a commit that reverses it (history is kept, so this can be undone too). */
export async function undoCommit(root: string, sha: string): Promise<string> {
  if (!(await recentCommits(root, 50)).some((c) => c.sha === sha)) return "Unknown change.";
  if (((await changedFiles(root)) ?? []).length) return "There are unsaved changes; undo or commit those first.";
  const r = await git(root, ["revert", "--no-edit", sha]);
  if (r.code !== 0) {
    await git(root, ["revert", "--abort"]);
    return `Couldn't undo it cleanly (later work depends on it): ${r.out.slice(0, 300)}`;
  }
  return `Undid "${sha}". A new commit reverses it, so you can bring it back the same way.`;
}
