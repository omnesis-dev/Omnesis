// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { parseFromApplication } from "../protocol/validate.js";
import { ui, type UiNode } from "./element.js";
import { parseHello, UiRuntime } from "./runtime.js";
import type { ToApplication } from "../protocol/messages.js";

function harness(render: () => UiNode) {
  const sent: ToApplication[] = [];
  const work: (() => void)[] = [];
  const onError = vi.fn();
  const onNote = vi.fn();
  const runtime = new UiRuntime({
    channel: { send: (message) => void sent.push(message) },
    render,
    onError,
    onNote,
    schedule: (next) => void work.push(next),
  });
  const flush = () => {
    for (const next of work.splice(0)) next();
    return sent.splice(0);
  };
  return { runtime, flush, onError, onNote };
}

const hello = {
  type: "hello",
  protocol: 1,
  platform: "linux",
  appVersion: "1.0.0",
  locale: "en-GB",
  timeZone: "Europe/London",
};

describe("UiRuntime", () => {
  it("coalesces changes and says which event a patch has seen", () => {
    let title = "One";
    const { runtime, flush } = harness(() => ui.row({ title, onActivate: () => (title = "Two") }));
    runtime.start();
    runtime.invalidate();
    expect(flush()).toHaveLength(1);
    runtime.receive({ type: "event", seq: 7, node: 1, name: "activate" });
    expect(flush()).toEqual([
      { type: "patch", seen: 7, operations: [{ op: "update", node: 1, props: { title: "Two" } }] },
    ]);
  });

  it("notes an event for a node it no longer shows", () => {
    let shown = true;
    const { runtime, flush, onNote } = harness(() =>
      shown ? ui.row({ title: "One", onActivate: () => {} }) : ui.divider({}),
    );
    runtime.start();
    runtime.invalidate();
    flush();
    runtime.receive({ type: "event", seq: 1, node: 1, name: "activate" });
    expect(onNote).not.toHaveBeenCalled();
    shown = false;
    runtime.invalidate();
    flush();
    runtime.receive({ type: "event", seq: 2, node: 1, name: "activate" });
    expect(onNote).toHaveBeenCalledWith("event activate reached no handler");
  });

  it("settles host calls and rejects the ones still open when it closes", async () => {
    const { runtime, flush } = harness(() => ui.divider({}));
    const picked = runtime.call("pickFolder", { title: "Notes" });
    const opened = runtime.call("openUrl", { url: "https://example.com" });
    const copied = runtime.call("copyText", { text: "a" });
    expect(flush()).toMatchObject([{ method: "pickFolder", call: 1 }, { call: 2 }, { call: 3 }]);
    runtime.receive({ type: "hostResult", call: 1, value: ["/srv/notes"] });
    runtime.receive({ type: "hostError", call: 2, message: "No browser" });
    runtime.close();
    await expect(picked).resolves.toEqual(["/srv/notes"]);
    await expect(opened).rejects.toThrow("No browser");
    await expect(copied).rejects.toThrow("closed");
  });

  it("sends each asset once", () => {
    const { runtime, flush } = harness(() => ui.divider({}));
    runtime.asset("image/png", new Uint8Array([1, 2]), "logo");
    runtime.asset("image/png", new Uint8Array([1, 2]), "logo");
    expect(flush()).toEqual([{ type: "asset", id: "logo", mime: "image/png", data: "AQI=" }]);
  });

  it("drops the oldest pictures nothing draws, which can then be sent again", () => {
    let shown = "first";
    const { runtime, flush } = harness(() => ui.image({ asset: shown, description: "A picture" }));
    const picture = new Uint8Array(25 * 1024 * 1024);
    runtime.start();
    for (const id of ["first", "second", "third"]) runtime.picture("image/png", picture, id);
    expect(flush().filter(({ type }) => type === "release")).toEqual([
      { type: "release", ids: ["second"] },
    ]);
    expect(["first", "second", "third"].map((id) => runtime.hasAsset(id))).toEqual([
      true,
      false,
      true,
    ]);
    shown = "second";
    runtime.picture("image/png", picture, "second");
    runtime.invalidate();
    expect(flush().map(({ type }) => type)).toEqual(["asset", "patch", "release"]);
    expect(runtime.hasAsset("first")).toBe(false);
  });

  it("checks the value of an application event", () => {
    const { runtime, onError } = harness(() => ui.divider({}));
    const asked = vi.fn();
    runtime.on("ask", asked);
    runtime.receive({ type: "app", name: "ask", value: "When is the race?" });
    runtime.receive({ type: "app", name: "ask", value: 4 });
    expect(asked.mock.calls).toEqual([["When is the race?"]]);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("keeps running after a screen fails to render", () => {
    let broken = true;
    const { runtime, flush, onError } = harness(() => {
      if (broken) throw new Error("broken");
      return ui.divider({});
    });
    runtime.start();
    expect(flush()).toEqual([]);
    expect(onError).toHaveBeenCalledOnce();
    broken = false;
    runtime.invalidate();
    expect(flush()).toHaveLength(1);
  });
});

describe("incoming messages", () => {
  it("accepts a greeting of this protocol only", () => {
    expect(parseHello(hello)).toMatchObject({ platform: "linux", locale: "en-GB" });
    expect(() => parseHello({ ...hello, protocol: 2 })).toThrow(/protocol 2/);
    expect(() => parseHello({ ...hello, platform: "beos" })).toThrow();
  });

  it("refuses a message of unknown shape", () => {
    expect(() => parseFromApplication({ type: "event", seq: 1, node: "x", name: "a" })).toThrow();
    expect(() => parseFromApplication({ type: "other" })).toThrow();
  });
});
