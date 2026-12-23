import { spawn } from "node:child_process";
import { join } from "node:path";

/** What it does, in one line and without double quotes: it is handed on inside them. */
const WATCH = [
  "foreach ($n in 1..10) {",
  "Start-Sleep -Seconds $env:RESCUE_EVERY;",
  "if (Get-Process | Where-Object { $_.Path -eq $env:RESCUE_EXE }) { exit }",
  "try { Start-Process -FilePath $env:RESCUE_EXE -ArgumentList $env:RESCUE_ARGS -ErrorAction Stop; exit } catch {}",
  "}",
].join(" ");

/**
 * Opens the app if an update has left it closed: an installer can be stopped
 * by an antivirus or a full disk, and by then there is no app to notice. It
 * is Windows' own PowerShell because the installer ends, and replaces,
 * everything that runs from the app's folder.
 *
 * It looks after `everySeconds`, and again only while the app will not open.
 * Resolves once it can do without this process.
 */
export function startRescue(exe: string, args: string, everySeconds: number): Promise<void> {
  // By way of a second one. PowerShell does nothing at all when started
  // detached, and otherwise ends together with the process that started it.
  const start =
    "Start-Process -FilePath $env:RESCUE_SHELL -WindowStyle Hidden " +
    "-ArgumentList ('-NoProfile -NonInteractive -Command \"' + $env:RESCUE_WATCH + '\"')";
  const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((ready) => {
    spawn(shell, ["-NoProfile", "-NonInteractive", "-Command", start], {
      env: {
        ...process.env,
        RESCUE_SHELL: shell,
        RESCUE_WATCH: WATCH,
        RESCUE_EXE: exe,
        RESCUE_ARGS: args,
        RESCUE_EVERY: String(everySeconds),
      },
      stdio: "ignore",
      windowsHide: true,
      timeout: 15_000,
    })
      .on("error", () => ready())
      .on("exit", () => ready());
  });
}
