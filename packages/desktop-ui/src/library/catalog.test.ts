// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, it, vi } from "vitest";
import { openTestApp } from "../testing/harness.js";
import { source } from "../testing/collecting-library.js";
import { readyState, StubLibrary } from "../testing/library-stub.js";
import { pass, stopClock } from "../testing/timers.js";
import { sourceIdentity } from "./catalog.js";
import type { App } from "../app/app.js";

let library: StubLibrary;
let app: App;

afterEach(async () => {
  await app.close();
  library.restore();
  vi.useRealTimers();
});

it("puts a logo on a pale square in a light page and on its own dark one in a dark page", async () => {
  library = new StubLibrary();
  library.on("GET", "/portal/source-meta.json", {
    globe: { label: "Globe", accentColor: "#0EA5E9", bgColor: "#0B2230" },
    grey: { label: "Grey", bgColor: "#1F1F1F" },
    lemon: { label: "Lemon", accentColor: "#0A0A0C", bgColor: "#EDFC47" },
    bare: { label: "Bare", accentColor: "#FF2D55" },
    odd: { label: "Odd", accentColor: "red", bgColor: "black" },
  });
  const opened = await openTestApp(readyState);
  ({ app } = opened);
  await opened.ui.settle();
  const icon = (id: string) => sourceIdentity(app, id).icon;
  expect(icon("globe")).toEqual({
    symbol: "source",
    color: "#0EA5E9",
    background: "#e2f4fc",
    darkBackground: "#0B2230",
  });
  expect(icon("grey")).toMatchObject({ background: "#f0f0f0", darkBackground: "#1F1F1F" });
  expect(icon("lemon").background).toBe("#EDFC47");
  expect(icon("lemon")).not.toHaveProperty("darkBackground");
  expect(icon("bare")).toMatchObject({ background: "#ffe6eb", darkBackground: "#2a141e" });
  expect(icon("odd")).toEqual({ symbol: "source" });
});

it("never puts a logo on a square of its own colour", async () => {
  library = new StubLibrary();
  library.on("GET", "/portal/source-meta.json", {
    slate: { label: "Slate", accentColor: "#4B5563", bgColor: "#1F2937" },
    chalk: { label: "Chalk", accentColor: "#F2F2F2", bgColor: "#101010" },
  });
  const opened = await openTestApp(readyState);
  ({ app } = opened);
  await opened.ui.settle();
  const slate = sourceIdentity(app, "slate").icon;
  expect(slate.background).toBe("#e9ebec");
  expect(slate).not.toHaveProperty("darkBackground");
  const chalk = sourceIdentity(app, "chalk").icon;
  expect(chalk.background).toBe("#101010");
  expect(chalk).not.toHaveProperty("darkBackground");
});

it("gives a logo with a square of its own no other square", async () => {
  const drawing = (body: string): string =>
    `data:image/svg+xml;base64,${Buffer.from(`<svg viewBox="0 0 24 24">${body}</svg>`).toString("base64")}`;
  const glyph = '<path d="M5 7h14v10H5z" fill="#fff"/>';
  library = new StubLibrary();
  library.on("GET", "/portal/source-meta.json", {
    square: {
      label: "Square",
      accentColor: "#0EA5E9",
      bgColor: "#0B2230",
      icon: drawing(`<rect width="24" height="24" fill="#0EA5E9"/>${glyph}`),
    },
    sign: { label: "Sign", bgColor: "#0EA5E9", icon: drawing(glyph) },
  });
  const opened = await openTestApp(readyState);
  ({ app } = opened);
  await opened.ui.settle();
  const square = sourceIdentity(app, "square").icon;
  expect(square).toMatchObject({ tile: true, asset: expect.any(String) });
  expect(square).not.toHaveProperty("background");
  expect(square).not.toHaveProperty("darkBackground");
  const sign = sourceIdentity(app, "sign").icon;
  expect(sign.background).toBe("#0EA5E9");
  expect(sign).not.toHaveProperty("tile");
});

it("reads how a source looks again until the library can say it, and keeps what a computer said", async () => {
  stopClock();
  library = new StubLibrary();
  let described: Record<string, object> = {};
  let reads = 0;
  library.on("GET", "/portal/source-meta.json", () => {
    reads += 1;
    return described;
  });
  library.on("GET", "/admin/sources", { items: [source("garden")] });
  const opened = await openTestApp(readyState);
  ({ app } = opened);
  const { catalog } = app.library;
  await opened.ui.settle();
  catalog.declare({ garden: { label: "Garden notes", accentColor: "#0EA5E9" } });
  catalog.declare({});
  expect(sourceIdentity(app, "garden:local").name).toBe("Garden notes");

  described = { garden: { label: "Garden", accentColor: "#FF2D55" } };
  await pass(opened.ui, 60_000);
  expect(sourceIdentity(app, "garden:local")).toMatchObject({
    name: "Garden",
    icon: { color: "#FF2D55" },
  });
  const settled = reads;
  await pass(opened.ui, 180_000);
  expect(reads).toBe(settled);
});

it("asks less and less often about a source that the library never describes", async () => {
  stopClock();
  library = new StubLibrary();
  let reads = 0;
  library.on("GET", "/portal/source-meta.json", () => {
    reads += 1;
    return {};
  });
  library.on("GET", "/admin/sources", { items: [source("garden")] });
  const opened = await openTestApp(readyState);
  ({ app } = opened);
  await opened.ui.settle();
  await pass(opened.ui, 3_600_000);
  expect(reads).toBeGreaterThan(2);
  expect(reads).toBeLessThan(10);
});
