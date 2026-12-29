// `omega autostart on|off`: start Omega's website when you log in (macOS launchd), so the installed
// app and bookmarks always work. Opens nothing by itself; projects live in ~/Omega Projects.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECTS_DIR } from "./store.ts";

const LABEL = "ai.omega.web";
const PLIST = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const run = (args: string[]) => new Promise<string>((r) => execFile("launchctl", args, (_e, out, err) => r(String(out) + String(err))));
const x = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export async function autostart(mode: "on" | "off" | "status", port: number): Promise<string> {
  if (process.platform !== "darwin") return "Autostart is set up for macOS only for now.";
  if (mode === "status") return existsSync(PLIST) ? `Autostart is on (${PLIST}).` : "Autostart is off. Turn it on with: omega autostart on";
  await run(["unload", PLIST]);
  if (mode === "off") {
    rmSync(PLIST, { force: true });
    return "Autostart is off. Omega won't start at login any more.";
  }
  const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "omega.js");
  mkdirSync(PROJECTS_DIR, { recursive: true });
  mkdirSync(dirname(PLIST), { recursive: true });
  const log = join(homedir(), ".omega", "web.log");
  writeFileSync(
    PLIST,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${x(process.execPath)}</string><string>--use-system-ca</string><string>${x(bin)}</string><string>web</string><string>--no-open</string><string>--port</string><string>${port}</string></array>
  <key>WorkingDirectory</key><string>${x(PROJECTS_DIR)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${x(log)}</string>
  <key>StandardErrorPath</key><string>${x(log)}</string>
</dict></plist>
`,
  );
  await run(["load", PLIST]);
  return `Autostart is on: Omega now starts when you log in, at http://localhost:${port}/ (projects in ${PROJECTS_DIR}).`;
}
