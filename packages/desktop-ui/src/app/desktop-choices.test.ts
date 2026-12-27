// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestApp, type TestApplication } from "../testing/harness.js";
import { readyState, StubLibrary } from "../testing/library-stub.js";
import { forgetOpenAtLogin } from "./desktop-choices.js";
import type { App, AppOptions } from "./app.js";
import type { LifecycleState } from "./lifecycle.js";

const library: LifecycleState = { ...readyState, installationId: "installation-1" };
const switched = (ui: TestApplication): unknown[] =>
  ui.calls.filter(({ method }) => method === "setOpenAtLogin").map(({ params }) => params.enabled);

describe("opening at sign-in", () => {
  let stub: StubLibrary;
  let folder: string;
  let options: AppOptions;
  let app: App | undefined;

  const start = async (state: LifecycleState): Promise<TestApplication> => {
    await app?.close();
    const opened = await openTestApp(state, {}, options);
    app = opened.app;
    return opened.ui;
  };

  beforeEach(() => {
    stub = new StubLibrary();
    folder = mkdtempSync(join(tmpdir(), "omnesis-choices-"));
    options = { preferencesPath: join(folder, "preferences.json") };
  });
  afterEach(async () => {
    await app?.close();
    app = undefined;
    stub.restore();
    rmSync(folder, { recursive: true, force: true });
  });

  it("is turned on once a library opens, and never again for the same setup", async () => {
    expect(switched(await start({ phase: "welcome" }))).toEqual([]);
    expect(switched(await start(library))).toEqual([true]);
    // Its owner may have turned it off since, here or in the system's own settings.
    expect(switched(await start(library))).toEqual([]);
  });

  it("is turned on for a setup that replaced another", async () => {
    await start(library);
    expect(switched(await start({ ...library, installationId: "installation-2" }))).toEqual([true]);
  });

  it("is turned on again after the application was removed and came back", async () => {
    const ui = await start(library);
    await forgetOpenAtLogin(app!);
    expect(switched(ui)).toEqual([true, false]);
    expect(switched(await start(library))).toEqual([true]);
  });

  it("is turned on again when it is set up again without closing the application", async () => {
    const { ui, lifecycle, ...opened } = await openTestApp(library, {}, options);
    app = opened.app;
    await forgetOpenAtLogin(app);
    lifecycle.state = { ...library, retired: true, stopped: true };
    await app.session.retry("status");
    await ui.settle();
    expect(switched(ui)).toEqual([true, false]);
    lifecycle.state = library;
    await app.session.retry("status");
    await ui.settle();
    expect(switched(ui)).toEqual([true, false, true]);
  });

  it("tries again at the next start when the system refused, without a word", async () => {
    const refused: unknown[] = [];
    options = { ...options, onError: (error) => void refused.push(error) };
    const opened = await openTestApp(readyState, {}, options);
    app = opened.app;
    opened.ui.results.set("setOpenAtLogin", new Error("refused"));
    opened.lifecycle.state = library;
    await app.session.retry("status");
    await opened.ui.settle();
    expect(refused).toHaveLength(1);
    expect(opened.ui.find("page-failure")).toBeUndefined();
    expect(switched(await start(library))).toEqual([true]);
  });
});
