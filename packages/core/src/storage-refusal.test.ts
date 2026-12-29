// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { STORAGE_REFUSED_MESSAGE, isStorageRefusalMessage } from "./storage-refusal.js";
import { parseEventPayload } from "./ws-messages.js";

test("recognises the stored sentence and the gateway's own 507 answer, and nothing else", () => {
  expect(isStorageRefusalMessage(STORAGE_REFUSED_MESSAGE)).toBe(true);
  expect(
    isStorageRefusalMessage(
      'Gateway error 507: {"error":"Storage limit reached.","code":"INSUFFICIENT_STORAGE"}',
    ),
  ).toBe(true);
  for (const other of [
    undefined,
    null,
    "",
    "Gateway error 507: <html>proxy error</html>",
    'Gateway error 503: {"code":"INSUFFICIENT_STORAGE"}',
    "The mail server is out of storage (507)",
  ])
    expect(isStorageRefusalMessage(other)).toBe(false);
});

test("a status event keeps the known error code and survives an unknown one", () => {
  const parse = (errorCode: string) => {
    const parsed = parseEventPayload("sync.status", {
      sourceId: "example:one",
      state: "error",
      errorMessage: "refused",
      errorCode,
    });
    return parsed.ok ? parsed.value : null;
  };
  expect(parse("insufficient-storage")?.errorCode).toBe("insufficient-storage");
  expect(parse("from-a-newer-collector")).toMatchObject({ errorMessage: "refused" });
  expect(parse("from-a-newer-collector")?.errorCode).toBeUndefined();
});
