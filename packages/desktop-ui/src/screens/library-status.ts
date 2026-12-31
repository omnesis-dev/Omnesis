// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { waitsForLocalLibrary } from "../app/lifecycle.js";
import type { App } from "../app/app.js";
import type { StatusKind } from "../protocol/shapes.js";

/** Whether this computer is set up to do its part, as the Setup page works it out. */
export interface Readiness {
  readonly state: "checking" | "ready" | "attention";
  /** What the owner has to put right first, as a sentence without its full stop. */
  readonly title?: string | undefined;
}

/** The library's state in two or three words. */
export interface LibraryStatus {
  readonly kind: StatusKind;
  readonly label: string;
  /** What the owner has to do, when the library waits for that. */
  readonly attention?: string | undefined;
}

/** Whose library this is, when another computer with a name keeps it. */
export function remoteLibrary({ session: { state } }: App): string | undefined {
  return state?.mode === "joined" && state.homeName
    ? `Remote library · ${state.homeName}`
    : undefined;
}

export function libraryStatus(app: App): LibraryStatus {
  const { state, failure, library } = app.session;
  if (!library) {
    if (failure !== undefined || state?.phase === "error")
      return { kind: "failed", label: "Not running" };
    if (state?.retired) return { kind: "off", label: "Not set up" };
    if (state?.stopped) return { kind: "off", label: "Stopped" };
    if (state?.startFailure && waitsForLocalLibrary(state))
      return { kind: "failed", label: "Can’t start" };
    return { kind: "working", label: state?.phase === "waiting" ? "Connecting…" : "Setting up…" };
  }
  const { readiness } = app;
  switch (readiness.state) {
    case "ready":
      return { kind: "ready", label: "Ready" };
    case "attention":
      return {
        kind: "attention",
        label: "Needs you",
        attention: readiness.title ?? `Review setup on ${app.words.thisComputer}`,
      };
    case "checking":
      return { kind: "working", label: "Checking…" };
  }
}
