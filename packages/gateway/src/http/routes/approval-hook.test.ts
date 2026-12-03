// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCOPE_ADMIN } from "@omnesis/types";
import {
  ApprovalHookService,
  type ApprovalHookEvent,
  type ApprovalHookPending,
} from "../../privacy/approval-hook.js";
import { errorResponse, HttpError } from "../errors.js";
import { strictRoute } from "../scope.js";
import { mountApprovalHookRoutes } from "./approval-hook.js";
import type { AppEnv } from "./types.js";

const ORIGIN = "https://gateway.example.org";
const SETTINGS = "/admin/privacy/approval-hook";
const CALLBACK = "/privacy/approval-hook/decisions";

describe("approval hook HTTP boundary", () => {
  let directory: string;
  let app: Hono<AppEnv>;
  let service: ApprovalHookService;
  let events: ApprovalHookEvent[];
  let pending: ApprovalHookPending;
  let decided: ReturnType<typeof vi.fn<() => void>>;
  let signingKey: KeyObject;
  let publicKeyPem: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "omnesis-hook-routes-"));
    events = [];
    const keys = generateKeyPairSync("ed25519");
    signingKey = keys.privateKey;
    publicKeyPem = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
    pending = {
      kind: "answer",
      id: "approval-fixture",
      status: "pending",
      expiresAt: Date.now() + 60_000,
      disclosure: {
        candidateAnswer: "Fictional project notes",
        workflowPurpose: "Prepare a summary",
      },
    };
    service = new ApprovalHookService({
      configDir: directory,
      adapters: ["answer", "future-disclosure"].map((kind) => ({
        kind,
        list: () => (pending.kind === kind ? [pending] : []),
        get: (id: string) => (id === pending.id && pending.kind === kind ? pending : null),
        resolve: async (_id: string, decision: "approve" | "deny") => {
          pending.status = decision === "approve" ? "approved" : "denied";
        },
      })),
      fetch: async (url, init) => {
        const payload = JSON.parse(String(init?.body)) as
          | ApprovalHookEvent
          | {
              type: "approval-hook.challenge";
              challenge: string;
              expiresAt: number;
            };
        if (payload.type === "approval-hook.challenge") {
          const created = Math.floor(Date.now() / 1000);
          const params = `("@status" "@method";req "@target-uri";req);created=${created};expires=${created + 60};nonce="${payload.challenge}";alg="ed25519";tag="omnesis-approval-recipient"`;
          const base = `"@status": 204\n"@method";req: POST\n"@target-uri";req: ${new URL(String(url)).href}\n"@signature-params": ${params}`;
          return new Response(null, {
            status: 204,
            headers: {
              "signature-input": `omnesis=${params}`,
              signature: `omnesis=:${sign(null, Buffer.from(base), signingKey).toString("base64")}:`,
            },
          });
        }
        events.push(payload);
        return new Response(null, { status: 204 });
      },
    });
    app = new Hono<AppEnv>();
    app.onError((error, c) => {
      if (error instanceof HttpError) return errorResponse(c, error);
      if (error instanceof HTTPException) return error.getResponse();
      throw error;
    });
    app.use("*", async (c, next) => {
      c.set("auth", {
        authMethod: "bearer",
        deviceId: null,
        tokenId: null,
        scopes: c.req.header("Authorization") === "Bearer owner-fixture" ? [SCOPE_ADMIN] : [],
      });
      await next();
    });
    decided = vi.fn<() => void>();
    mountApprovalHookRoutes(strictRoute(app), { service, onDecided: decided });
  });

  afterEach(async () => {
    await service.stop();
    await rm(directory, { recursive: true, force: true });
  });

  const json = (credential = "owner-fixture") => ({
    "content-type": "application/json",
    authorization: `Bearer ${credential}`,
  });

  it("restricts configuration and never accepts the hook bearer as gateway admin", async () => {
    expect((await app.request(ORIGIN + SETTINGS)).status).toBe(403);
    const response = await app.request(ORIGIN + SETTINGS, {
      method: "PUT",
      headers: json(),
      body: JSON.stringify({ url: "https://approvals.example.org/hook" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const configured = (await response.json()) as { bearerToken: string };
    const settings = await app.request(ORIGIN + SETTINGS, { headers: json() });
    expect(await settings.json()).toEqual({
      enabled: true,
      url: "https://approvals.example.org/hook",
      publicKey: null,
    });
    expect(
      (await app.request(ORIGIN + SETTINGS, { headers: json(configured.bearerToken) })).status,
    ).toBe(403);
  });

  it("uses the dedicated bearer for callbacks, keeps retries safe, and returns no disclosure", async () => {
    const { bearerToken } = await service.configure({ url: "https://approvals.example.org/hook" });
    await service.poll();
    const event = events[0]!;
    const body = JSON.stringify({
      ...event.decisionContext,
      decision: "approve",
      timestamp: Date.now(),
    });
    expect(
      (await app.request(ORIGIN + CALLBACK, { method: "POST", headers: json(), body })).status,
    ).toBe(401);
    const result = await app.request(ORIGIN + CALLBACK, {
      method: "POST",
      headers: json(bearerToken),
      body,
    });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ status: "resolved", approvalId: pending.id });
    expect(decided).toHaveBeenCalledOnce();
    const retry = await app.request(ORIGIN + CALLBACK, {
      method: "POST",
      headers: json(bearerToken),
      body,
    });
    expect(await retry.json()).toEqual({ status: "already_resolved", approvalId: pending.id });
  });

  it("uses the same review and decision context for an opaque future approval kind", async () => {
    pending.kind = "future-disclosure";
    pending.disclosure = {
      purpose: "Review a fictional future disclosure",
      proposed: ["Complete fictional content"],
    };
    const { bearerToken } = await service.configure({ url: "https://approvals.example.org/hook" });
    await service.poll();
    const event = events[0]!;
    expect(event.kind).toBe("future-disclosure");
    expect(event.review.text).toContain("Complete fictional content");
    const response = await app.request(ORIGIN + CALLBACK, {
      method: "POST",
      headers: json(bearerToken),
      body: JSON.stringify({
        ...event.decisionContext,
        decision: "approve",
        timestamp: Date.now(),
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "resolved", approvalId: pending.id });
    expect(pending.status).toBe("approved");
  });

  async function signedCallback() {
    const response = await app.request(ORIGIN + SETTINGS, {
      method: "PUT",
      headers: json(),
      body: JSON.stringify({ url: "https://approvals.example.org/hook", publicKey: publicKeyPem }),
    });
    expect(response.status).toBe(200);
    const { bearerToken } = (await response.json()) as { bearerToken: string };
    await service.poll();
    expect(events).toHaveLength(1);
    const event = events[0]!;
    // Whitespace survives the JSON validator and participates in Content-Digest.
    const body =
      JSON.stringify(
        { ...event.decisionContext, decision: "approve", timestamp: Date.now() },
        null,
        2,
      ) + "\n";
    const created = Math.floor(Date.now() / 1000);
    const contentDigest = `sha-256=:${createHash("sha256").update(body).digest("base64")}:`;
    const params = `("@method" "@target-uri" "content-digest");created=${created};expires=${created + 300};nonce="${event.receipt}";alg="ed25519";tag="omnesis-approval-decision"`;
    const base = `"@method": POST\n"@target-uri": ${ORIGIN + CALLBACK}\n"content-digest": ${contentDigest}\n"@signature-params": ${params}`;
    return {
      body,
      bearerToken,
      headers: {
        ...json(bearerToken),
        "content-digest": contentDigest,
        "signature-input": `omnesis=${params}`,
        signature: `omnesis=:${sign(null, Buffer.from(base), signingKey).toString("base64")}:`,
      },
    };
  }

  it("accepts RFC 9421 signed raw JSON including whitespace and makes retries safe", async () => {
    const signed = await signedCallback();
    const response = await app.request(ORIGIN + CALLBACK, {
      method: "POST",
      headers: signed.headers,
      body: signed.body,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "resolved", approvalId: pending.id });
    const retry = await app.request(ORIGIN + CALLBACK, {
      method: "POST",
      headers: signed.headers,
      body: signed.body,
    });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ status: "already_resolved", approvalId: pending.id });
  });

  it.each(["missing", "invalid", "body", "url", "bearer"])(
    "refuses a signed callback with %s authentication and leaves the app approval pending",
    async (failure) => {
      const signed = await signedCallback();
      const headers: Record<string, string> = { ...signed.headers };
      let body = signed.body;
      let url = ORIGIN + CALLBACK;
      if (failure === "missing") {
        delete headers.signature;
        delete headers["signature-input"];
      } else if (failure === "invalid") {
        headers.signature = `omnesis=:${Buffer.alloc(64).toString("base64")}:`;
      } else if (failure === "body") {
        body = body.replace('"approve"', '"deny"');
      } else if (failure === "url") {
        url += "?different=target";
      } else {
        headers.authorization = "Bearer owner-fixture";
      }
      const response = await app.request(url, { method: "POST", headers, body });
      expect(response.status).toBe(401);
      expect(pending.status).toBe("pending");
      expect(decided).not.toHaveBeenCalled();
    },
  );

  it("rejects malformed UTF-8 even when lossy decoding would produce valid signed JSON", async () => {
    pending.id = "approval-fixture-\uFFFD";
    const signed = await signedCallback();
    const validBytes = Buffer.from(signed.body, "utf8");
    const replacementBytes = Buffer.from("\uFFFD", "utf8");
    const offset = validBytes.indexOf(replacementBytes);
    expect(offset).toBeGreaterThanOrEqual(0);
    const malformedBytes = Buffer.concat([
      validBytes.subarray(0, offset),
      Buffer.from([0xff]),
      validBytes.subarray(offset + replacementBytes.length),
    ]);
    // A non-fatal decoder makes these distinct byte sequences indistinguishable.
    expect(new TextDecoder().decode(malformedBytes)).toBe(signed.body);
    const response = await app.request(ORIGIN + CALLBACK, {
      method: "POST",
      headers: signed.headers,
      body: malformedBytes,
    });
    expect(response.status).toBe(400);
    expect(pending.status).toBe("pending");
    expect(decided).not.toHaveBeenCalled();
  });

  it("rejects a UTF-8 byte order mark that text decoding would omit from the signed content", async () => {
    const signed = await signedCallback();
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(signed.body, "utf8"),
    ]);
    expect(new TextDecoder().decode(bytes)).toBe(signed.body);
    const response = await app.request(ORIGIN + CALLBACK, {
      method: "POST",
      headers: signed.headers,
      body: bytes,
    });
    expect(response.status).toBe(400);
    expect(pending.status).toBe("pending");
    expect(decided).not.toHaveBeenCalled();
  });

  it("rejects signed callbacks over HTTP", async () => {
    const signed = await signedCallback();
    const response = await app.request("http://gateway.example.org" + CALLBACK, {
      method: "POST",
      headers: signed.headers,
      body: signed.body,
    });
    expect(response.status).toBe(400);
    expect(pending.status).toBe("pending");
  });

  it("rejects HTTP, oversized bodies, invalid configuration and revoked credentials", async () => {
    expect(
      (
        await app.request("http://gateway.example.org" + CALLBACK, {
          method: "POST",
          headers: json(),
          body: "{}",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(ORIGIN + SETTINGS, {
          method: "PUT",
          headers: json(),
          body: JSON.stringify({ url: "http://approvals.example.org" }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(ORIGIN + CALLBACK, {
          method: "POST",
          headers: json(),
          body: "x".repeat(20_000),
        })
      ).status,
    ).toBe(413);
    await service.configure({ url: "https://approvals.example.org/hook" });
    const revoke = await app.request(ORIGIN + SETTINGS, { method: "DELETE", headers: json() });
    expect(revoke.status).toBe(204);
    expect(service.settings().enabled).toBe(false);
  });
});
