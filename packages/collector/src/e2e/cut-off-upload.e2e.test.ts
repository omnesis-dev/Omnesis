// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An upload cut off in transit, against a real gateway.
 *
 * A phone suspended mid-upload, or a proxy that gives up on a slow body,
 * leaves the gateway with a request that declared more bytes than arrived.
 * The gateway answers that with a retryable 408 `REQUEST_BODY_INCOMPLETE`,
 * never a 400 a client would count as a verdict on its batch, and the same
 * batch sent again lands. Both shapes are driven over a raw TLS socket: the
 * connection closed outright, and only the client's side half-closed, which
 * Node's HTTP parser sees before any route runs.
 */

import { connect } from "node:tls";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MultiCollectorHarness, type PairedCollector } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

const SOURCE_TYPE = "gmail-synth";
const ACCOUNT = "uploads@example.com";
const SOURCE_ID = `${SOURCE_TYPE}:${ACCOUNT}`;

/** Send a request whose body stops partway, close our side, and read the answer. */
function cutOffRequest(
  url: string,
  token: string,
  body: string,
  how: "half-close" | "pause",
): Promise<string> {
  const { hostname, port } = new URL(url);
  const sent = body.slice(0, Math.floor(body.length / 2));
  return new Promise((resolve, reject) => {
    // The harness gateway's certificate is its own; this test talks to it alone.
    const socket = connect(
      { host: hostname, port: Number(port), rejectUnauthorized: false },
      () => {
        socket.write(
          `POST /documents HTTP/1.1\r\nHost: ${hostname}:${port}\r\n` +
            `Authorization: Bearer ${token}\r\nContent-Type: application/json\r\n` +
            `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${sent}`,
        );
        if (how === "half-close") socket.end();
        else setTimeout(() => socket.end(), 500);
      },
    );
    let received = "";
    socket.on("data", (chunk: Buffer) => (received += chunk.toString()));
    socket.on("close", () => resolve(received));
    socket.on("error", (err) => (received ? resolve(received) : reject(err)));
  });
}

describe("an upload cut off in transit", () => {
  let harness: MultiCollectorHarness;
  let collector: PairedCollector;

  beforeAll(async () => {
    harness = new MultiCollectorHarness();
    await harness.start();
    collector = await harness.addCollector({
      name: "phone-like-uploader",
      hostableSourceTypes: [SOURCE_TYPE],
    });
    const res = await fetch(`${collector.gatewayBase}/devices/sources/bulk-upsert`, {
      method: "POST",
      headers: { Authorization: `Bearer ${collector.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sources: [{ type: SOURCE_TYPE, accountId: ACCOUNT, enabled: true }] }),
    });
    expect(res.ok).toBe(true);
  }, gatewayBootBudgetMs() + 90_000);

  afterAll(async () => {
    await harness?.destroy();
  }, 30_000);

  const batch = (externalId: string) =>
    JSON.stringify({
      documents: [
        {
          providerId: SOURCE_ID,
          sourceId: SOURCE_ID,
          externalId,
          title: "Q4 budget review",
          content: "Invented notes for the Q4 budget review.",
          contentHash: "sha256:cut-off-upload",
          metadata: {},
          sourceCreatedAt: new Date().toISOString(),
          sourceUpdatedAt: new Date().toISOString(),
        },
      ],
    });

  test.each(["half-close", "pause"] as const)(
    "a body that stops arriving (%s) gets a retryable 408, and the same batch sent again lands",
    async (how) => {
      const externalId = `cut-off-${how}`;
      const answer = await cutOffRequest(
        harness.gatewayUrl,
        collector.token,
        batch(externalId),
        how,
      );
      expect(answer.startsWith("HTTP/1.1 408 "), answer).toBe(true);
      expect(answer).toContain("REQUEST_BODY_INCOMPLETE");
      expect(answer).not.toContain("Malformed JSON");

      const delivered = await harness.pushDocuments(collector, [
        {
          sourceId: SOURCE_ID,
          externalId,
          title: "Q4 budget review",
          content: "Invented notes for the Q4 budget review.",
        },
      ]);
      expect(delivered.ingested).toBe(1);
    },
    60_000,
  );
});
