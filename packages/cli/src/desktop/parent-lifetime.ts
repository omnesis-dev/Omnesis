// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const STOP_MESSAGE = "desktop-stop";

/** Runs this process's own graceful-shutdown handlers. */
function stopSelf(): void {
  // Windows delivers no signal another process, or this one, can handle: a kill is immediate there.
  if (process.platform !== "win32") process.kill(process.pid, "SIGTERM");
  else if (!process.emit("SIGTERM", "SIGTERM")) process.exit(0);
}

/** A disappearing owner, or its stop request, invokes the ordinary graceful-shutdown path. */
export function installDesktopParentLifetime(): () => void {
  if (typeof process.send !== "function") return () => {};
  const message = (value: unknown) => {
    if (value === STOP_MESSAGE) stopSelf();
  };
  process.on("message", message);
  process.once("disconnect", stopSelf);
  if (!process.connected) stopSelf();
  return () => {
    process.off("message", message);
    process.off("disconnect", stopSelf);
  };
}

/** Ask an owned child to drain. Its IPC channel stands in where no signal can be handled. */
export function requestDesktopChildStop(child: {
  connected: boolean;
  kill(signal: NodeJS.Signals): boolean;
  send?(message: string, callback: (error: Error | null) => void): boolean;
}): void {
  if (process.platform !== "win32") child.kill("SIGTERM");
  // A closed channel already told the child that its owner is gone.
  else if (child.connected) child.send?.(STOP_MESSAGE, () => {});
}
