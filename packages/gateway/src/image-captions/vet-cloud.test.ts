// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test, vi } from "vitest";
import { probeImage } from "../image-search/dialects.js";
import { vetCloudCaptioner } from "./vet-cloud.js";
import type { CompleteCapability, ResolvedAssignment } from "@omnesis/core";

const codex = (allowRemoteInference: boolean) =>
  ({
    role: "image-captioner",
    kind: "codex",
    model: "chat-1",
    allowRemoteInference,
    available: true,
  }) as ResolvedAssignment;

function model(reply: (blue: boolean) => string): CompleteCapability {
  const blue = Buffer.from(probeImage([30, 60, 210]).bytes);
  return {
    name: "codex",
    modelId: "chat-1",
    complete: async (_prompt, options) => reply(blue.equals(options!.images![0]!.bytes)),
    dispose: vi.fn(async () => {}),
  };
}

const vet = (
  resolved: ResolvedAssignment,
  completer: CompleteCapability | null,
  body: unknown = {},
) => {
  const load = vi.fn((_resolved: ResolvedAssignment) => completer);
  return {
    load,
    verdict: vetCloudCaptioner(resolved, { load, body, signal: AbortSignal.timeout(5_000) }),
  };
};

test("a model that names both pictures may be assigned, and one that sees nothing may not", async () => {
  const seeing = model((blue) => (blue ? "blue" : "yellow"));
  await expect(vet(codex(true), seeing).verdict).resolves.toEqual({ ok: true });
  expect(seeing.dispose).toHaveBeenCalled();
  await expect(
    vet(
      codex(true),
      model(() => "blue"),
    ).verdict,
  ).resolves.toEqual({
    ok: false,
    reason: expect.stringContaining("chat-1 cannot describe pictures"),
  });
});

test("Anthropic's model is asked too", async () => {
  const claude = { ...codex(false), kind: "anthropic", catalogId: "anthropic/chat-1" };
  const { load, verdict } = vet(
    claude as ResolvedAssignment,
    model(() => "blue"),
    { inference: { allowRemoteInference: true } },
  );
  expect((await verdict).ok).toBe(false);
  expect(load.mock.calls[0]![0]).toMatchObject({ kind: "anthropic", allowRemoteInference: true });
});

test("consent given in the same write counts; without any, nobody is asked", async () => {
  const given = vet(
    codex(false),
    model(() => "blue"),
    {
      inference: { allowRemoteInference: true },
    },
  );
  expect((await given.verdict).ok).toBe(false);
  expect(given.load.mock.calls[0]![0]).toMatchObject({ allowRemoteInference: true });

  const none = vet(codex(false), null);
  await expect(none.verdict).resolves.toEqual({ ok: true });
  expect(none.load.mock.calls[0]![0]).toMatchObject({ allowRemoteInference: false });
});

test("a service that is down does not refuse the assignment", async () => {
  const down = model(() => {
    throw new Error("fetch failed");
  });
  await expect(vet(codex(true), down).verdict).resolves.toEqual({ ok: true });
});
