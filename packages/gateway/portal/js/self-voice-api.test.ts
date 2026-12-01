// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, expect, test, vi } from "vitest";

const stepUp = vi.hoisted(() => vi.fn());
vi.mock("./lib/gateway-passkey.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  stepUp,
}));
vi.mock("./lib/step-up-sheet.js", () => ({ confirmStepUp: vi.fn(async () => true) }));
// @ts-expect-error — portal is plain JS without sibling declarations.
import { apiFetch, enrollSelfVoice } from "./api.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The request as the gateway receives it, built from what the portal handed to fetch. */
function received(call: unknown[]): Request {
  return new Request(new URL(String(call[0]), "https://gateway.example.com"), call[1] as RequestInit);
}

afterEach(() => {
  vi.unstubAllGlobals();
  stepUp.mockReset();
});

test("enrolling a voice reaches the gateway as a multipart form with the audio part", async () => {
  const status = { setting: "match", ready: true, minSpeechMs: 20000, profile: null };
  const fetchMock = vi.fn().mockResolvedValue(json(status));
  vi.stubGlobal("fetch", fetchMock);

  const audio = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
  expect(await enrollSelfVoice(audio, "voice.webm")).toEqual(status);

  const request = received(fetchMock.mock.calls[0]!);
  expect(request.method).toBe("PUT");
  expect(new URL(request.url).pathname).toBe("/recordings/self-voice");
  expect(request.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
  const part = (await request.formData()).get("audio");
  expect(part).toBeInstanceOf(File);
  expect((part as File).name).toBe("voice.webm");
  expect((part as File).type).toBe("audio/webm");
  expect(new Uint8Array(await (part as File).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
});

test("a form sent again after a step-up is still multipart", async () => {
  const detail = {
    method: "PUT",
    path: "/recordings/self-voice",
    bodySha256: "a".repeat(64),
    options: "/admin/step-up/options",
    header: "X-Omnesis-Step-Up",
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(json({ error: "x", code: "STEP_UP_REQUIRED", detail }, 428))
    .mockResolvedValueOnce(json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  stepUp.mockResolvedValue("step-up-id");

  const form = new FormData();
  form.set("audio", new Blob([new Uint8Array([4])], { type: "audio/webm" }), "voice.webm");
  await apiFetch("/recordings/self-voice", { method: "PUT", body: form });

  const retry = received(fetchMock.mock.calls[1]!);
  expect(retry.headers.get("x-omnesis-step-up")).toBe("step-up-id");
  expect(retry.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
  expect((await retry.formData()).get("audio")).toBeInstanceOf(File);
});

test("a JSON body still gets the JSON content type", async () => {
  const fetchMock = vi.fn().mockResolvedValue(json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);

  await apiFetch("/recordings", { method: "POST", body: '{"title":"Weekly sync"}' });

  expect(received(fetchMock.mock.calls[0]!).headers.get("content-type")).toBe("application/json");
});
