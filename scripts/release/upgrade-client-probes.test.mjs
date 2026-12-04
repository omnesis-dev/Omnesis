// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test, vi } from "vitest";
import { assertBrowserProbe } from "../upgrade-compat/client-probes.mjs";
import { gatewayFetch } from "../upgrade-compat/client-process.mjs";

const evidence = () => ({
  protocol: "production-extension-push",
  paired: true,
  credentialsReused: true,
  expectedReuse: true,
  documentCount: 1,
  documentIdentityPreserved: true,
  deviceIdentityPreserved: true,
  updatedContentReadable: true,
  queuedAfterRestart: 2,
  delivered: 2,
  retained: 0,
  dropped: 0,
  visitRows: 2,
  expectedVisitRows: 2,
  nonWebWriteStatus: 403,
  policyReadable: true,
});

test.each([
  { delivered: 1 },
  { visitRows: 0, expectedVisitRows: 0 },
  { expectedReuse: undefined, credentialsReused: undefined },
  { retained: 1 },
  { dropped: 1 },
  { visitRows: 1 },
  { credentialsReused: false },
  { deviceIdentityPreserved: false },
  { documentCount: 2 },
  { nonWebWriteStatus: 200 },
])("does not accept lost, duplicated, re-paired or over-granted browser evidence: %j", (broken) => {
  expect(() => assertBrowserProbe({ ...evidence(), ...broken })).toThrow();
});

test("accepts complete content-free cross-version evidence", () => {
  expect(assertBrowserProbe(evidence())).toEqual(evidence());
});

test("browser adapters refuse an external target before transport and reject redirects", async () => {
  const implementation = vi.fn(async () => ({ status: 200 }));
  const transport = gatewayFetch("https://127.0.0.1:19601", implementation);
  expect(() => transport("https://example.org/documents", { method: "POST" })).toThrow(
    /off-gateway/,
  );
  expect(implementation).not.toHaveBeenCalled();
  await transport("https://127.0.0.1:19601/health", { method: "GET", body: "" });
  expect(implementation.mock.calls[0][1]).toMatchObject({ redirect: "error", body: undefined });
});

test("browser actors reject a live/public gateway URL before loading any client", () => {
  expect(() => gatewayFetch("https://gateway.example.org:19601")).toThrow(
    /isolated HTTPS loopback/,
  );
});
