// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { LibraryApi } from "../library/api.js";
import { Library } from "../library/library.js";
import { refusal, StubLibrary } from "../testing/library-stub.js";
import { CollectionPause, ownSources } from "./collection-pause.js";
import { Preferences } from "./preferences.js";

const row = (id: string, enabled = true, members?: string[], deviceId = "here") => ({
  id,
  type: id,
  accountId: "local",
  enabled,
  deviceId,
  ...(members ? { members } : {}),
});

let stub: StubLibrary;
let library: Library;
let rows: ReturnType<typeof row>[];
let preferences: Preferences;
let pause: CollectionPause;
let notes: string[];
const saved = () =>
  preferences.get("pausedSources", z.record(z.string(), z.array(z.string())), {})["home-1"];

beforeEach(() => {
  stub = new StubLibrary();
  stub.on("GET", "/admin/sources", () => ({ items: rows }));
  library = new Library(
    new LibraryApi({ url: "https://library.example.com", token: "t", collectorDeviceId: "here" }),
  );
  preferences = new Preferences();
  notes = [];
  pause = new CollectionPause(
    preferences,
    () => {},
    (line) => void notes.push(line),
  );
});
afterEach(() => {
  library.dispose();
  stub.restore();
});

/** Changes one row as the library would. */
const allow = (id: string) =>
  stub.on("PATCH", `/admin/sources/${id}`, ({ body }: { body: unknown }) => {
    const { enabled } = body as { enabled: boolean };
    rows = rows.map((entry) => (entry.id === id ? { ...entry, enabled } : entry));
    return {};
  });

it("leaves out sources that another computer collects", () => {
  const all = [
    row("notes"),
    row("shared", true, ["here", "there"]),
    row("mail", true, [], "there"),
  ];
  expect(ownSources(all, "here").map(({ id }) => id)).toEqual(["notes"]);
  expect(ownSources(all, undefined)).toEqual([]);
});

it("resumes exactly what it paused", async () => {
  rows = [row("notes"), row("tasks"), row("off-already", false)];
  for (const id of ["notes", "tasks", "off-already"]) allow(id);
  await library.refresh();
  await pause.pause("home-1", library);
  expect(rows.map(({ enabled }) => enabled)).toEqual([false, false, false]);
  expect(pause.isPaused("home-1", library.sources!)).toBe(true);
  expect(pause.isPaused("another", library.sources!)).toBe(false);
  await pause.resume("home-1", library);
  expect(rows.map(({ enabled }) => enabled)).toEqual([true, true, false]);
  expect(saved()).toBeUndefined();
});

it("forgets a source that refused to pause, and keeps one that gave no answer", async () => {
  rows = [row("notes"), row("tasks"), row("mail")];
  allow("notes");
  stub.on("PATCH", "/admin/sources/tasks", () => {
    throw refusal(409);
  });
  stub.on("PATCH", "/admin/sources/mail", () => {
    throw new Error("The connection was lost.");
  });
  await library.refresh();
  await pause.pause("home-1", library);
  expect(saved()).toEqual(["mail", "notes"]);
});

it("records what it is about to pause before asking", async () => {
  rows = [row("notes"), row("tasks")];
  let during: string[] | undefined;
  stub.on("PATCH", "/admin/sources/notes", () => {
    during = saved();
    library.dispose();
    throw new Error("Closed.");
  });
  await library.refresh();
  await pause.pause("home-1", library);
  expect(during).toEqual(["notes", "tasks"]);
  expect(saved()).toEqual(["notes", "tasks"]);
  expect(stub.to("PATCH", "/admin/sources/tasks")).toHaveLength(0);
});

it("still reads as paused while a source did not resume", async () => {
  rows = [row("notes", false), row("tasks", false)];
  preferences.set("pausedSources", { "home-1": ["notes", "tasks"] });
  allow("notes");
  stub.on("PATCH", "/admin/sources/tasks", () => {
    throw refusal(409);
  });
  await library.refresh();
  await pause.resume("home-1", library);
  expect(saved()).toEqual(["tasks"]);
  expect(pause.isPaused("home-1", library.sources!)).toBe(true);
});

it("notes a resume chosen while a pause is still under way, and acts on nothing", async () => {
  rows = [row("notes"), row("tasks")];
  allow("tasks");
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  stub.on("PATCH", "/admin/sources/notes", async ({ body }: { body: unknown }) => {
    await held;
    const { enabled } = body as { enabled: boolean };
    rows = rows.map((entry) => (entry.id === "notes" ? { ...entry, enabled } : entry));
    return {};
  });
  await library.refresh();
  const pausing = pause.pause("home-1", library);
  await vi.waitFor(() => expect(pause.working).toBe(true));
  await pause.resume("home-1", library);
  release();
  await pausing;
  expect(notes).toEqual(["resume: ignored, a change is under way", "pause: 2 of 2 sources paused"]);
});
