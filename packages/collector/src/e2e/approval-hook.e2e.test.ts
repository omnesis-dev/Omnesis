// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { createHash, createHmac, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { generateSelfSigned } from "@omnesis/gateway/src/tls.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { verifiedLoopbackFetch } from "./verified-tls-fetch.js";
import type { ApprovalHookEvent } from "@omnesis/gateway/src/privacy/approval-hook.js";
import type { AddressInfo } from "node:net";

/** Real HTTPS delivery and delayed decisions; only model output is replayed. */
describe("approval hook over real HTTPS", () => {
  let harness: SyntheticE2EHarness;
  let recipient: Server;
  let directory: string;
  let recipientUrl: string;
  let answerToken: string;
  let callbackFetch: typeof fetch;
  let hookToken = "";
  let proof: "missing" | "invalid" | "valid" = "missing";
  const challenges = { missing: 0, invalid: 0, valid: 0 };
  const events: ApprovalHookEvent[] = [];
  const recipientErrors: string[] = [];
  const keys = generateKeyPairSync("ed25519");
  const wrongKeys = generateKeyPairSync("ed25519");
  const settingsPath = "/admin/privacy/approval-hook";
  const callbackPath = "/privacy/approval-hook/decisions";

  async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean): Promise<T> {
    const deadline = Date.now() + 45_000;
    while (true) {
      const value = await read();
      if (done(value)) return value;
      if (Date.now() >= deadline) throw new Error("Approval hook condition did not settle.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  function authenticatedEvent(raw: string, headers: Headers, event: ApprovalHookEvent): boolean {
    const parameters = headers.get("signature-input")?.match(/^omnesis=(.*)$/)?.[1];
    if (!parameters || !hookToken) return false;
    const match =
      /^\("@method" "@target-uri" "content-digest"\);created=(\d+);expires=(\d+);nonce="([a-f0-9]{64})";alg="hmac-sha256";tag="omnesis-approval-event"$/.exec(
        parameters,
      );
    if (!match) return false;
    const now = Math.floor(Date.now() / 1000);
    if (
      Number(match[1]) > now + 30 ||
      Number(match[2]) <= now ||
      Number(match[2]) - Number(match[1]) > 300 ||
      match[3] !== event.receipt
    )
      return false;
    const digest = `sha-256=:${createHash("sha256").update(raw).digest("base64")}:`;
    if (headers.get("content-digest") !== digest) return false;
    const base = `"@method": POST\n"@target-uri": ${recipientUrl}\n"content-digest": ${digest}\n"@signature-params": ${parameters}`;
    const expected = createHmac("sha256", createHash("sha256").update(hookToken).digest())
      .update(base)
      .digest("base64");
    return headers.get("signature") === `omnesis=:${expected}:`;
  }
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "omnesis-hook-network-"));
    const tls = await generateSelfSigned();
    const ca = join(directory, "recipient-ca.pem");
    await writeFile(ca, tls.cert, { mode: 0o600 });
    recipient = createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
      void (async () => {
        if (req.method !== "POST" || req.url !== "/events") {
          res.writeHead(404).end();
          return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const raw = Buffer.concat(chunks).toString("utf8");
        const payload = JSON.parse(raw) as
          | ApprovalHookEvent
          | { type: "approval-hook.challenge"; challenge: string; expiresAt: number };
        if (payload.type === "approval-hook.challenge") {
          if (Object.keys(payload).sort().join(",") !== "challenge,expiresAt,type,version")
            throw new Error("Recipient challenge contained unexpected fields.");
          const mode = proof;
          challenges[mode]++;
          if (mode === "missing") {
            res.writeHead(204).end();
            return;
          }
          const created = Math.floor(Date.now() / 1000);
          const parameters = `("@status" "@method";req "@target-uri";req);created=${created};expires=${created + 60};nonce="${payload.challenge}";alg="ed25519";tag="omnesis-approval-recipient"`;
          const base = `"@status": 204\n"@method";req: POST\n"@target-uri";req: ${recipientUrl}\n"@signature-params": ${parameters}`;
          res
            .writeHead(204, {
              "Signature-Input": `omnesis=${parameters}`,
              Signature: `omnesis=:${sign(null, Buffer.from(base), mode === "valid" ? keys.privateKey : wrongKeys.privateKey).toString("base64")}:`,
            })
            .end();
          return;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers))
          if (typeof value === "string") headers.set(name, value);
        if (!authenticatedEvent(raw, headers, payload)) {
          res.writeHead(401).end();
          return;
        }
        if (headers.has("authorization"))
          throw new Error("Delivery leaked an authorization credential.");
        events.push(payload);
        res.writeHead(204).end();
      })().catch(() => {
        recipientErrors.push("Recipient request failed.");
        res.writeHead(500).end();
      });
    });
    await new Promise<void>((resolve) => {
      recipient.listen(0, "127.0.0.1", resolve);
    });
    recipientUrl = `https://localhost:${(recipient.address() as AddressInfo).port}/events`;
    harness = new SyntheticE2EHarness({
      gatewayMode: "stable",
      universe: "default",
      agentBackend: "replay",
      extraInference: { assignments: { "privacy-reviewer": "replay" } },
      extraGatewayEnv: { NODE_EXTRA_CA_CERTS: ca, NODE_TLS_REJECT_UNAUTHORIZED: "1" },
    });
    await harness.start();
    callbackFetch = verifiedLoopbackFetch(
      harness.gatewayUrl,
      await readFile(join(harness.getConfigDir(), "tls", "cert.pem"), "utf8"),
      fetch,
    );
    const paired = await harness.gatewayJson<{ token: string }>("/admin/devices", {
      method: "POST",
      body: JSON.stringify({
        name: "Fictional approval hook caller",
        kind: "cli",
        scopes: ["answer"],
      }),
    });
    answerToken = paired.token;
    const configured = await harness.gatewayJson<{ bearerToken: string }>(settingsPath, {
      method: "PUT",
      body: JSON.stringify({
        url: recipientUrl,
        publicKey: keys.publicKey.export({ format: "pem", type: "spki" }).toString(),
      }),
    });
    hookToken = configured.bearerToken;
  }, 180_000);

  afterAll(async () => {
    try {
      await harness?.destroy();
    } finally {
      if (recipient) {
        recipient.closeAllConnections();
        await new Promise<void>((resolve) => {
          recipient.close(() => resolve());
        });
      }
      if (directory) await rm(directory, { recursive: true, force: true });
    }
    expect(recipientErrors).toEqual([]);
  }, 30_000);

  async function ask(): Promise<{ approvalId: string; taskId: string }> {
    const response = await fetch(`${harness.gatewayUrl}/answer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${answerToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        question: "What is the Northstar Club member reference?",
        clientRequestId: randomUUID(),
        approval: "allow",
        workflowName: "Fictional hook review",
        workflowPurpose: "Review a fictional membership reference.",
      }),
      signal: AbortSignal.timeout(45_000),
    });
    expect(response.status).toBeLessThan(300);
    const held = (await response.json()) as { status: string; approvalId: string; taskId: string };
    expect(held.status).toBe("approval_required");
    return held;
  }
  const approval = async (id: string) =>
    (
      await harness.gatewayJson<{ approval: { status: string } }>(
        `/admin/privacy/approvals/${encodeURIComponent(id)}`,
      )
    ).approval;
  const eventFor = (id: string) =>
    until(
      () => events.find((event) => event.approvalId === id),
      (event) => event !== undefined,
    ).then((event) => event!);
  function callback(event: ApprovalHookEvent, signed: boolean) {
    const body = JSON.stringify({
      ...event.decisionContext,
      decision: "approve",
      timestamp: Date.now(),
    });
    const headers = new Headers({
      Authorization: `Bearer ${hookToken}`,
      "Content-Type": "application/json",
    });
    if (signed) {
      const created = Math.floor(Date.now() / 1000);
      const digest = `sha-256=:${createHash("sha256").update(body).digest("base64")}:`;
      const parameters = `("@method" "@target-uri" "content-digest");created=${created};expires=${created + 300};nonce="${event.receipt}";alg="ed25519";tag="omnesis-approval-decision"`;
      const base = `"@method": POST\n"@target-uri": ${harness.gatewayUrl}${callbackPath}\n"content-digest": ${digest}\n"@signature-params": ${parameters}`;
      headers.set("Content-Digest", digest);
      headers.set("Signature-Input", `omnesis=${parameters}`);
      headers.set(
        "Signature",
        `omnesis=:${sign(null, Buffer.from(base), keys.privateKey).toString("base64")}:`,
      );
    }
    return {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(10_000),
    } satisfies RequestInit;
  }

  test("missing recipient proof sends no disclosure and leaves the same approval usable in the app", async () => {
    const held = await ask();
    await until(
      () => challenges.missing,
      // A retry proves the first missing-proof exchange completed without
      // delivering the private event before the app makes its decision.
      (count) => count >= 2,
    );
    expect(events).toHaveLength(0);
    expect((await approval(held.approvalId)).status).toBe("pending");
    const decided = await harness.gatewayJson<{ status: string }>(
      `/admin/privacy/approvals/${held.approvalId}/approve`,
      { method: "POST" },
    );
    expect(decided.status).toBe("released");
    expect((await approval(held.approvalId)).status).toBe("approved");
  }, 60_000);

  test("valid recipient proof precedes disclosure, and signed callbacks reject missing or invalid signatures then safely retry", async () => {
    proof = "invalid";
    const held = await ask();
    await until(
      () => challenges.invalid,
      (count) => count > 0,
    );
    expect(events.find((event) => event.approvalId === held.approvalId)).toBeUndefined();
    proof = "valid";
    const event = await eventFor(held.approvalId);
    expect(challenges.valid).toBeGreaterThan(0);
    expect(event.review.text).toContain("NS-4827-ALPHA");
    expect((await approval(held.approvalId)).status).toBe("pending");
    expect(
      (await callbackFetch(harness.gatewayUrl + callbackPath, callback(event, false))).status,
    ).toBe(401);
    const invalid = callback(event, true);
    invalid.headers.set("Signature", "omnesis=:invalid:");
    expect((await callbackFetch(harness.gatewayUrl + callbackPath, invalid)).status).toBe(401);
    expect((await approval(held.approvalId)).status).toBe("pending");
    const valid = callback(event, true);
    const accepted = await callbackFetch(harness.gatewayUrl + callbackPath, valid);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ status: "resolved", approvalId: held.approvalId });
    const retry = await callbackFetch(harness.gatewayUrl + callbackPath, valid);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ status: "already_resolved", approvalId: held.approvalId });
    expect((await approval(held.approvalId)).status).toBe("approved");
    const result = await callbackFetch(`${harness.gatewayUrl}/answer/tasks/${held.taskId}`, {
      headers: { Authorization: `Bearer ${answerToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    expect(result.status).toBe(200);
    const released = (await result.json()) as {
      status: string;
      answer: string;
      citations?: unknown[];
    };
    const proposed = event.disclosure as { candidateAnswer: string; candidateCitations: unknown[] };
    expect(released.status).toBe("released");
    expect(released.answer).toBe(proposed.candidateAnswer);
    expect(released.citations ?? []).toEqual(proposed.candidateCitations);
  }, 90_000);

  test("bearer mode has authenticated delivery without recipient proof and races the app through one decision path", async () => {
    const configured = await harness.gatewayJson<{ bearerToken: string }>(settingsPath, {
      method: "PUT",
      body: JSON.stringify({ url: recipientUrl }),
    });
    hookToken = configured.bearerToken;
    const before = challenges.valid;
    const held = await ask();
    const event = await eventFor(held.approvalId);
    expect(challenges.valid).toBe(before);
    const decision = callback(event, false);
    const [appResult, serviceResult] = await Promise.all([
      harness.gatewayJson<{ status: string }>(`/admin/privacy/approvals/${held.approvalId}/deny`, {
        method: "POST",
      }),
      callbackFetch(harness.gatewayUrl + callbackPath, decision),
    ]);
    expect(serviceResult.status).toBe(200);
    const state = (await approval(held.approvalId)).status;
    expect(["approved", "denied"]).toContain(state);
    expect(appResult.status).toBe(state === "approved" ? "released" : "denied");
    const retry = await callbackFetch(harness.gatewayUrl + callbackPath, decision);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ status: "already_resolved", approvalId: held.approvalId });
    expect((await approval(held.approvalId)).status).toBe(state);
  }, 60_000);
});
