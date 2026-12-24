// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Direct tests for `validateJson()` — covers the happy path, malformed JSON,
 * missing/wrong-typed fields, and the JSON-pointer paths in `detail`.
 *
 * The cross-cutting "every route validates its body" coverage lives in
 * the per-route test files (server.test.ts, model-credentials.test.ts).
 * This file is the unit-level smoke for the primitive itself.
 */
import { describe, expect, test } from "vitest";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { observeMalformedJson, validateJson } from "./validate.js";
import { HttpError, errorResponse } from "./errors.js";
import { tlsRenewBody } from "./schemas/admin.js";
import type { ContentfulStatusCode } from "hono/utils/http-status";

function makeApp<T extends z.ZodTypeAny>(schema: T) {
  const app = new Hono();
  // Mirror the production `app.onError` shape so this unit test exercises
  // the canonical envelope produced by HttpError + errorResponse.
  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return errorResponse(c, err);
    }
    if (err instanceof HTTPException) {
      return c.json(
        { error: err.message || "request error", code: "BAD_REQUEST" },
        err.status as ContentfulStatusCode,
      );
    }
    return c.json({ error: "Internal server error", code: "INTERNAL_ERROR" }, 500);
  });
  app.post("/echo", validateJson(schema), (c) => c.json(c.req.valid("json")));
  return app;
}

describe("validateJson", () => {
  test("happy path: parsed body is reachable via c.req.valid('json')", async () => {
    const app = makeApp(z.object({ x: z.number(), y: z.string() }));
    const res = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ x: 42, y: "ok" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ x: 42, y: "ok" });
  });

  test("missing required field returns 400 with JSON-pointer path", async () => {
    const app = makeApp(z.object({ name: z.string(), age: z.number() }));
    const res = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "alice" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: string;
      detail: Array<{ path: string; message: string }>;
    };
    expect(body.error).toBe("Validation failed");
    expect(body.detail).toHaveLength(1);
    expect(body.detail[0].path).toBe("/age");
  });

  test("nested validation errors carry nested JSON-pointer paths", async () => {
    const app = makeApp(
      z.object({
        user: z.object({
          email: z.string().email(),
          phones: z.array(z.string().min(1)),
        }),
      }),
    );
    const res = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user: { email: "not-an-email", phones: ["+1", ""] },
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      detail: Array<{ path: string; message: string }>;
    };
    const paths = body.detail.map((d) => d.path).sort();
    expect(paths).toEqual(["/user/email", "/user/phones/1"]);
  });

  test("wrong type returns 400 (string where number expected)", async () => {
    const app = makeApp(z.object({ count: z.number() }));
    const res = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: "not-a-number" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      detail: Array<{ path: string; message: string }>;
    };
    expect(body.detail[0].path).toBe("/count");
  });

  test("malformed JSON body returns 400 (Hono validator throws HTTPException)", async () => {
    const app = makeApp(z.object({ x: z.number() }));
    const res = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json {",
    });
    expect(res.status).toBe(400);
  });

  test("a malformed-body observer sees the original bytes and preserves the 400", async () => {
    const observed: string[] = [];
    const app = new Hono();
    app.onError((error, c) =>
      c.json({ error: error instanceof Error ? error.message : String(error) }, 400),
    );
    app.post(
      "/echo",
      observeMalformedJson((body) => observed.push(body)),
      validateJson(z.object({ x: z.number() })),
      (c) => c.json(c.req.valid("json")),
    );

    const response = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"x":42',
    });

    expect(response.status).toBe(400);
    expect(observed).toEqual(['{"x":42']);
  });

  test("a plain-text body reports its unsupported Content-Type", async () => {
    const response = await makeApp(z.object({ x: z.number() })).request("/echo", {
      method: "POST",
      body: "garbage",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Expected a single JSON Content-Type (application/json).",
    });
  });

  test("reports an unsupported Content-Type when body validation fails", async () => {
    const response = await makeApp(z.object({ x: z.number() })).request("/echo", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ x: 42 }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Expected a single JSON Content-Type (application/json).",
    });
  });

  test.each(["application/json, application/json", "application/json, text/plain"])(
    "refuses an ambiguous Content-Type even when the schema accepts an empty body: %s",
    async (contentType) => {
      const response = await makeApp(tlsRenewBody).request("/echo", {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: JSON.stringify({ force: true }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "Invalid Content-Type" });
    },
  );

  test.each([undefined, "text/plain"])(
    "preserves successful optional and defaulted bodies for Content-Type %s",
    async (contentType) => {
      const request = {
        method: "POST",
        ...(contentType === undefined ? {} : { headers: { "Content-Type": contentType } }),
        body: JSON.stringify({ force: true }),
      };
      // The real POST /admin/tls/renew schema has no required body fields.
      // Hono previously supplied {} for non-JSON bodies; its handler defaults force to false.
      const optional = await makeApp(tlsRenewBody).request("/echo", request);
      expect(optional.status).toBe(200);
      expect(await optional.json()).toEqual({});
      const defaulted = await makeApp(z.object({ force: z.boolean().default(false) })).request(
        "/echo",
        request,
      );
      expect(defaulted.status).toBe(200);
      expect(await defaulted.json()).toEqual({ force: false });
    },
  );

  test.each([
    'application/json; profile="urn:example:a,b"',
    'application/vnd.example+json; charset=utf-8; profile="urn:example:a,b"',
  ])("preserves JSON parameter handling for %s", async (contentType) => {
    const app = makeApp(z.object({ x: z.number() }));
    const valid = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: JSON.stringify({ x: 42 }),
    });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ x: 42 });
    const invalid = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: JSON.stringify({ x: "not-a-number" }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      detail: [{ path: "/x" }],
    });
  });

  test("schemas with .transform() produce the transformed value at the handler", async () => {
    const app = makeApp(z.object({ raw: z.string().transform((s) => s.toUpperCase()) }));
    const res = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw: "hello" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ raw: "HELLO" });
  });
});
