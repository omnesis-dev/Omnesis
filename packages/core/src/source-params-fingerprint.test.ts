// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { sourceParamsFingerprint } from "./source-params-fingerprint.js";

test("parameter bindings normalize omitted parameters and recursively canonicalize object keys", () => {
  expect(sourceParamsFingerprint(undefined)).toBe(sourceParamsFingerprint({}));
  expect(sourceParamsFingerprint(null)).toBe(sourceParamsFingerprint({}));
  expect(sourceParamsFingerprint({ x: { b: 2, a: 1 }, ordered: [1, 2] })).toBe(
    sourceParamsFingerprint({ ordered: [1, 2], x: { a: 1, b: 2 } }),
  );
  expect(sourceParamsFingerprint({ ordered: [1, 2] })).not.toBe(
    sourceParamsFingerprint({ ordered: [2, 1] }),
  );
  expect(sourceParamsFingerprint({ enabled: true })).not.toBe(
    sourceParamsFingerprint({ enabled: false }),
  );
});

test("prototype-named JSON fields remain part of the binding and only the digest leaves it", () => {
  const params = JSON.parse('{"__proto__":{"bound":true},"privateSetting":"invented-local-value"}');
  const digest = sourceParamsFingerprint(params);
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  expect(digest).not.toContain("invented-local-value");
  expect(digest).not.toBe(sourceParamsFingerprint({ privateSetting: "invented-local-value" }));
  const cyclic: Record<string, unknown> = {};
  cyclic.cyclic = cyclic;
  expect(() => sourceParamsFingerprint(cyclic)).toThrow();
});

test("factory binding includes semantic import policy without a rolling clock", () => {
  expect(sourceParamsFingerprint({}, undefined)).toBe(sourceParamsFingerprint({}, "unlimited"));
  expect(sourceParamsFingerprint({}, "1d")).not.toBe(sourceParamsFingerprint({}, "unlimited"));
  expect(sourceParamsFingerprint({}, "1d")).not.toBe(sourceParamsFingerprint({}, "2d"));
  const before = sourceParamsFingerprint({ include: true }, "1d");
  expect(before).toBe(sourceParamsFingerprint({ include: true }, "1d"));
});
