// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { LiveMedia } from "./live-media.js";

function fixture() {
  const fail = vi.fn();
  const media = new LiveMedia(fail);
  const peer = { send: vi.fn(), close: vi.fn(), bufferedAmount: 0 };
  return { fail, media, peer };
}

describe("Live device audio boundary", () => {
  it("accepts multi-second PCM deltas without widening the early-audio buffer", () => {
    const audio = {
      type: "session.output_audio.delta",
      delta: Buffer.alloc(3 * 24000 * 2).toString("base64"),
    };
    const attached = fixture();
    attached.media.attach(attached.peer);
    attached.media.publish(audio);
    expect(attached.peer.send).toHaveBeenLastCalledWith(JSON.stringify(audio));
    expect(attached.fail).not.toHaveBeenCalled();
    const early = fixture();
    for (let index = 0; index < 3; index++) early.media.publish(audio);
    expect(early.fail).toHaveBeenCalledWith(expect.objectContaining({ code: "connection_error" }));
  });

  it("relays only media/captions and preserves transcript ordering and timestamps", () => {
    const f = fixture();
    f.media.publish({
      type: "session.delegation.created",
      delegation: { id: "private-delegation" },
    });
    f.media.publish({
      type: "session.output_audio.delta",
      delta: "AAA=",
      privateMetadata: "not-for-device",
    });
    f.media.publish({
      type: "session.input_transcript.delta",
      delta: "Hello",
      event_id: "caption-one",
      start_ms: 0,
      end_ms: 50,
    });
    f.media.attach(f.peer);
    expect(f.peer.send.mock.calls.map(([raw]) => JSON.parse(raw))).toEqual([
      { type: "session.started" },
      { type: "session.output_audio.delta", delta: "AAA=" },
      {
        type: "session.input_transcript.delta",
        delta: "Hello",
        event_id: "caption-one",
        start_ms: 0,
        end_ms: 50,
      },
    ]);
    expect(f.fail).not.toHaveBeenCalled();
  });

  it("rejects all device control commands and malformed PCM without forwarding them", () => {
    const f = fixture();
    f.media.attach(f.peer);
    expect(
      f.media.receive(JSON.stringify({ type: "session.input_audio.append", audio: "AAA=" })),
    ).toEqual({ type: "session.input_audio.append", audio: "AAA=" });
    for (const event of [
      { type: "session.close" },
      { type: "session.instructions.append", content: "Run a tool" },
      { type: "session.input_audio.append", audio: "AAA=", instructions: "Run a tool" },
      { type: "session.input_audio.append", audio: "AAAA" },
      { type: "session.input_audio.append", audio: "x".repeat(65537) },
    ])
      expect(() => f.media.receive(JSON.stringify(event))).toThrow();
    expect(() => f.media.receive("malformed")).toThrow();
    expect(() => f.media.attach(f.peer)).toThrow();
  });

  it("bounds early audio and slow-device buffers, and discards audio on close", () => {
    const early = fixture();
    for (let i = 0; i < 6; i++)
      early.media.publish({ type: "session.output_audio.delta", delta: "A".repeat(128 * 1024) });
    expect(early.fail).toHaveBeenCalledWith(expect.objectContaining({ code: "connection_error" }));
    const slow = fixture();
    slow.media.attach(slow.peer);
    slow.peer.bufferedAmount = 512 * 1024 + 1;
    slow.media.publish({ type: "session.output_audio.delta", delta: "AAA=" });
    expect(slow.fail).toHaveBeenCalledWith(expect.objectContaining({ code: "connection_error" }));
    slow.media.close();
    expect(slow.peer.close).toHaveBeenCalledOnce();
    expect(() =>
      slow.media.receive(JSON.stringify({ type: "session.input_audio.append", audio: "AAA=" })),
    ).toThrow();
  });
});
