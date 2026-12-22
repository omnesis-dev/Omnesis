// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app/app.js";
import { PROTOCOL_VERSION } from "./protocol/messages.js";
import { serveApp } from "./serve.js";
import { FakeLifecycle } from "./testing/harness.js";

describe("serving an application", () => {
  it("reports nothing about requests left unanswered by quitting", async () => {
    const input = new PassThrough();
    const onError = vi.fn();
    const asked = vi.spyOn(App.prototype, "start").mockImplementation(function (this: App) {
      this.run(this.call("openUrl", { url: "https://example.com" }));
    });
    const served = serveApp(
      { input, output: new PassThrough(), onError },
      new FakeLifecycle({ phase: "welcome" }),
    );
    input.end(
      `${JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, platform: "linux", appVersion: "1.0.0", locale: "en-US", timeZone: "UTC", hidden: false, hasTray: false })}\n`,
    );
    await served;
    await setImmediate();
    expect(asked).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });
});
