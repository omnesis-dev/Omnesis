// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { chromium } from "playwright-core";
import { checkScript, renderPage } from "./render.js";
import { Refused } from "./public.js";

const page = new URL("https://example.org/post");
it.each(["https://example.org/bundle.js", "https://example.org/script.mjs?version=3"])(
  "accepts bounded script candidates at %s",
  (input) => {
    expect(() => checkScript(page, new URL(input))).not.toThrow();
  },
);
it.each([
  "http://example.org/bundle.js",
  "https://example.org:8080/bundle.js",
  "https://cdn.example.org/bundle.js",
  "https://example.org/submit",
  "https://example.org/logout/app.js",
  "https://example.org/service.js?token=fixture",
])("refuses third-party or sensitive resources at %s", (input) => {
  expect(() => checkScript(page, new URL(input))).toThrow(Refused);
});
it("does not retry without the sandbox or enable direct browser networking", async () => {
  const launch = vi.spyOn(chromium, "launch").mockRejectedValue(new Error("sandbox unavailable"));
  try {
    await expect(renderPage(page, "<html></html>")).rejects.toThrow("sandbox unavailable");
    expect(launch).toHaveBeenCalledOnce();
    const options = launch.mock.calls[0]?.[0];
    expect(options?.chromiumSandbox).toBe(true);
    expect(options?.args).toContain("--host-resolver-rules=MAP * ~NOTFOUND");
    expect(options?.args).toContain("--proxy-bypass-list=<-loopback>");
  } finally {
    launch.mockRestore();
  }
});
