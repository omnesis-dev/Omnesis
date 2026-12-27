// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { LibraryStatus } from "./library-status.js";
import type { Formats } from "../app/formats.js";
import type { Words } from "../app/words.js";
import type { MenuItem, StatusKind } from "../protocol/shapes.js";

export interface TrayFacts {
  readonly library: LibraryStatus;
  /** Whether the library is open here. */
  readonly open: boolean;
  /** Whether this computer keeps the library. */
  readonly home: boolean;
  /** Names of sources that wait for the owner, and of those collecting right now. */
  readonly needsYou: readonly string[];
  readonly syncing: readonly string[];
  /** The state of the sources could not be read. */
  readonly unknown: boolean;
  /** Every enabled source has finished its last collection. */
  readonly synced: boolean;
  readonly items: number | undefined;
  /** How many sources the library has, once it said so. */
  readonly sources: number | "checking" | "failed";
  readonly enabled: number;
  /** Sources only this computer collects. */
  readonly own: number;
  /** This computer still collects something, alone or with others. */
  readonly collecting: boolean;
  readonly paused: boolean;
  readonly changingPause: boolean;
}

export const trayCommands = [
  "open",
  "status",
  "sources",
  "ask",
  "search",
  "tell",
  "sync",
  "pause",
  "settings",
  "quit",
] as const;
export type TrayCommand = (typeof trayCommands)[number];

export interface TrayModel {
  readonly status: { readonly kind: StatusKind; readonly label: string };
  /** The place that explains the status, when the owner has something to do there. */
  readonly target: "setup" | "sources" | undefined;
  readonly items: readonly (MenuItem & { readonly id: TrayCommand })[];
}

/** What the tray says and offers: one line of state, then what people do without the window. */
export function trayModel(facts: TrayFacts, words: Words, formats: Formats): TrayModel {
  const { open, paused } = facts;
  const { kind, label, target } = status(facts, words, formats);
  const canSync = open && !paused && facts.library.kind === "ready" && facts.enabled > 0;
  return {
    status: { kind, label },
    target,
    items: [
      { id: "open", title: "Open Omnesis" },
      { id: "status", title: label, disabled: target === undefined, sectionStart: true },
      ...(open ? [{ id: "sources" as const, title: sourceSummary(facts, formats) }] : []),
      { id: "ask", title: "Ask Omnesis…", disabled: !open, sectionStart: true },
      { id: "search", title: "Search Anything…", disabled: !open },
      { id: "tell", title: "Tell Omnesis…", disabled: !open },
      { id: "sync", title: "Sync Now", disabled: !canSync, sectionStart: true },
      ...(open && facts.own > 0
        ? [
            {
              id: "pause" as const,
              title: `${paused ? "Resume" : "Pause"} Collecting on ${words.thisComputerTitle}`,
              disabled: facts.changingPause,
            },
          ]
        : []),
      { id: "settings", title: "Settings…", sectionStart: true },
      { id: "quit", title: quitTitle(facts) },
    ],
  };
}

function status(
  facts: TrayFacts,
  words: Words,
  formats: Formats,
): TrayModel["status"] & Pick<TrayModel, "target"> {
  const { library, needsYou, syncing } = facts;
  const plain = (kind: StatusKind, label: string) => ({ kind, label, target: undefined });
  if (library.attention !== undefined) {
    return { kind: "attention", label: `Needs you: ${library.attention}`, target: "setup" };
  }
  if (!facts.open) return plain(library.kind, library.label);
  if (needsYou.length > 0) {
    const what = needsYou.length === 1 ? needsYou[0] : `${needsYou.length} sources`;
    return { kind: "attention", label: `Needs you: ${what}`, target: "sources" };
  }
  if (facts.unknown) {
    return { kind: "attention", label: "Source status unavailable", target: "sources" };
  }
  if (facts.paused) {
    return plain(
      "paused",
      facts.collecting
        ? `Some sources paused on ${words.thisComputer}`
        : `Collecting paused on ${words.thisComputer}`,
    );
  }
  if (library.kind !== "ready") return plain(library.kind, library.label);
  if (syncing.length > 0) {
    const what = syncing.length === 1 ? syncing[0] : `${syncing.length} sources`;
    return plain("working", `Syncing ${what}…`);
  }
  const summary = facts.synced ? "Last sync complete" : "Library ready";
  if (facts.items === undefined) return plain("ready", summary);
  const noun = facts.items === 1 ? "item" : "items";
  return plain("ready", `${summary} · ${formats.number(facts.items)} ${noun}`);
}

function sourceSummary({ sources, enabled }: TrayFacts, formats: Formats): string {
  if (sources === "checking") return "Checking sources…";
  if (sources === "failed") return "Source count unavailable";
  if (sources === 0) return "No sources added";
  const count = sources === 1 ? "1 source" : `${formats.number(sources)} sources`;
  return `${count} · ${formats.number(enabled)} enabled`;
}

/** Says what keeps running, because closing the application does not stop the library. */
function quitTitle({ open, home, collecting }: TrayFacts): string {
  if (open && home) return "Quit (library keeps running)";
  if (open && collecting) return "Quit (collecting keeps running)";
  return "Quit";
}
