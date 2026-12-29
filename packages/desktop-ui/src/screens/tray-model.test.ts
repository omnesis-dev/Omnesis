// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { Formats } from "../app/formats.js";
import { wordsFor } from "../app/words.js";
import { trayModel, type TrayCommand, type TrayFacts } from "./tray-model.js";

const model = (change: Partial<TrayFacts> = {}) =>
  trayModel(
    {
      library: { kind: "ready", label: "Ready" },
      open: true,
      home: true,
      needsYou: [],
      syncing: [],
      unknown: false,
      synced: true,
      items: undefined,
      sources: 2,
      enabled: 2,
      own: 2,
      collecting: true,
      paused: false,
      changingPause: false,
      problem: undefined,
      ...change,
    },
    wordsFor("linux"),
    new Formats("en-GB", "UTC"),
  );
const item = (from: ReturnType<typeof model>, id: TrayCommand) =>
  from.items.find((entry) => entry.id === id);

describe("the tray", () => {
  it("says whose library it is, while one is open", () => {
    expect(model().items[0]).toMatchObject({ title: "Running locally", disabled: true });
    expect(model({ home: false }).items[0]?.title).toBe("Connected to remote library");
    expect(item(model({ open: false }), "location")).toBeUndefined();
  });

  it("gives every line a picture", () => {
    expect(model().items.filter(({ symbol }) => symbol === undefined)).toEqual([]);
  });

  it("says when everything was collected, and how much there is", () => {
    expect(model()).toMatchObject({
      status: { kind: "ready", label: "Last sync complete" },
      target: undefined,
    });
    expect(model({ items: 12_400 }).status.label).toBe("Last sync complete · 12,400 items");
    expect(model({ items: 1 }).status.label).toBe("Last sync complete · 1 item");
    expect(model({ synced: false }).status.label).toBe("Library ready");
  });

  it("says what the last choice could not do", () => {
    const problem = "Your sources couldn’t sync";
    expect(model({ problem, needsYou: ["Mail"] })).toMatchObject({
      status: { kind: "attention", label: problem },
      target: "sources",
    });
  });

  it("puts what needs the owner before anything else", () => {
    const setup = model({
      library: { kind: "attention", label: "Needs you", attention: "Check remote access" },
      needsYou: ["Mail"],
    });
    expect(setup).toMatchObject({
      status: { kind: "attention", label: "Needs you: Check remote access" },
      target: "setup",
    });
    expect(model({ needsYou: ["Mail"], syncing: ["Notes"] })).toMatchObject({
      status: { kind: "attention", label: "Needs you: Mail" },
      target: "sources",
    });
    expect(model({ needsYou: ["Mail", "Notes"] }).status.label).toBe("Needs you: 2 sources");
  });

  it("claims nothing about sources it could not read", () => {
    expect(model({ unknown: true })).toMatchObject({
      status: { label: "Source status unavailable" },
      target: "sources",
    });
    const loading = model({ enabled: 0, synced: false });
    expect(loading.status.label).toBe("Library ready");
    expect(item(loading, "sync")?.disabled).toBe(true);
  });

  it("counts the sources, once the library said how many there are", () => {
    const title = (change: Partial<TrayFacts>) => item(model(change), "sources")?.title;
    expect(title({ sources: 4, enabled: 3 })).toBe("4 sources · 3 enabled");
    expect(title({ sources: 1, enabled: 1 })).toBe("1 source · 1 enabled");
    expect(title({ sources: 0, enabled: 0 })).toBe("No sources added");
    expect(title({ sources: "checking" })).toBe("Checking sources…");
    expect(title({ sources: "failed" })).toBe("Source count unavailable");
    expect(title({ open: false })).toBeUndefined();
  });

  it("names the source being collected, or counts them", () => {
    expect(model({ syncing: ["Mail"] }).status).toEqual({
      kind: "working",
      label: "Syncing Mail…",
    });
    expect(model({ syncing: ["Mail", "Notes"] }).status.label).toBe("Syncing 2 sources…");
  });

  it("offers to pause only what this computer collects alone", () => {
    expect(item(model(), "pause")?.title).toBe("Pause Collecting on This Computer");
    expect(item(model({ own: 0 }), "pause")).toBeUndefined();
    const paused = model({ paused: true, collecting: false });
    expect(paused.status).toEqual({ kind: "paused", label: "Collecting paused on this computer" });
    expect(item(paused, "pause")?.title).toBe("Resume Collecting on This Computer");
    expect(item(paused, "sync")?.disabled).toBe(true);
    expect(model({ paused: true }).status.label).toBe("Some sources paused on this computer");
    expect(item(model({ changingPause: true }), "pause")?.disabled).toBe(true);
  });

  it("offers only what still works while the library is closed", () => {
    const closed = model({
      open: false,
      library: { kind: "working", label: "Connecting…" },
      needsYou: ["Mail"],
    });
    expect(closed.status).toEqual({ kind: "working", label: "Connecting…" });
    expect(closed.items.filter(({ disabled }) => !disabled).map(({ id }) => id)).toEqual([
      "open",
      "settings",
      "quit",
    ]);
  });

  it("says what keeps running after quitting", () => {
    expect(item(model(), "quit")?.title).toBe("Quit (library keeps running)");
    expect(item(model({ home: false }), "quit")?.title).toBe("Quit (collecting keeps running)");
    expect(item(model({ home: false, collecting: false }), "quit")?.title).toBe("Quit");
    expect(item(model({ open: false }), "quit")?.title).toBe("Quit");
  });
});
