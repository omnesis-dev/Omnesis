// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, it } from "vitest";
import { openTestApp } from "../testing/harness.js";
import { readyState, StubLibrary } from "../testing/library-stub.js";
import { sourceIdentity } from "./catalog.js";
import type { App } from "../app/app.js";

let library: StubLibrary;
let app: App;

afterEach(async () => {
  await app.close();
  library.restore();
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
