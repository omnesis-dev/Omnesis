// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { provesGateway } from "./gateway-proof.js";

const ORIGIN = "https://g-example.relay.example.com";
const PAIRING = { deviceId: "11111111-1111-4111-8111-111111111111", token: "omn_invented" };

/** What a gateway holding `token` answers. */
function proofFor(token: string, body: string): string {
  const { deviceId, nonce } = JSON.parse(body) as { deviceId: string; nonce: string };
  return createHmac("sha256", createHash("sha256").update(token).digest("hex"))
    .update(`omnesis-gateway-proof-v1\n${deviceId}\n${nonce}`)
    .digest("hex");
}

function ask(answer: (body: string) => Response | Promise<Response>) {
  const send = vi.fn((_input: string, init: RequestInit) =>
    Promise.resolve(answer(init.body as string)),
  );
  const proven = (signal = AbortSignal.timeout(2_000)) =>
    provesGateway(send as unknown as typeof fetch, ORIGIN, PAIRING, signal);
  return { send, proven };
}

describe("provesGateway", () => {
  it("accepts the answer of the gateway that holds this browser's token, among others", async () => {
    const { proven } = ask((body) =>
      Response.json({ proofs: [proofFor("omn_other", body), proofFor(PAIRING.token, body)] }),
    );
    await expect(proven()).resolves.toBe(true);
  });

  it("sends neither the token nor its hash, follows no redirect, and never repeats a nonce", async () => {
    const { send, proven } = ask((body) =>
      Response.json({ proofs: [proofFor(PAIRING.token, body)] }),
    );
    await proven();
    await proven();
    const hash = createHash("sha256").update(PAIRING.token).digest("hex");
    for (const [url, init] of send.mock.calls) {
      expect(url).toBe(`${ORIGIN}/devices/gateway-proof`);
      expect(init).toMatchObject({ redirect: "error", credentials: "omit" });
      expect(JSON.stringify(init)).not.toContain(PAIRING.token);
      expect(JSON.stringify(init)).not.toContain(hash);
    }
    expect(send.mock.calls[0]![1].body).not.toBe(send.mock.calls[1]![1].body);
  });

  it("refuses an answer to an earlier question", async () => {
    let earlier: string | undefined;
    const { proven } = ask((body) =>
      Response.json({ proofs: [(earlier ??= proofFor(PAIRING.token, body))] }),
    );
    await expect(proven()).resolves.toBe(true);
    await expect(proven()).resolves.toBe(false);
  });

  it.each<[string, (body: string) => Response | Promise<Response>]>([
    ["another gateway's proof", (body) => Response.json({ proofs: [proofFor("omn_other", body)] })],
    ["no proof", () => Response.json({ proofs: [] })],
    ["a gateway without the route", () => Response.json({ error: "Not found" }, { status: 404 })],
    [
      "a proof under an error",
      (body) => Response.json({ proofs: [proofFor(PAIRING.token, body)] }, { status: 500 }),
    ],
    ["a page", () => new Response("<html></html>")],
    ["null", () => Response.json(null)],
    ["no connection", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("refuses %s", async (_name, answer) => {
    await expect(ask(answer).proven()).resolves.toBe(false);
  });
});
