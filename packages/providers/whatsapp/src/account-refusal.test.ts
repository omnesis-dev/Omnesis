// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { classifyAccountRefusal, persistedRefusalMessage } from "./account-refusal.js";

const ACCOUNT = "+15550100001";

describe("classifyAccountRefusal", () => {
  test("a logout and a refused account stop for good", () => {
    expect(classifyAccountRefusal(401, true, ACCOUNT)).toMatchObject({
      statusCode: 401,
      persistent: true,
      message: expect.stringMatching(/device was unlinked/),
    });
    expect(classifyAccountRefusal(403, true, ACCOUNT)).toMatchObject({
      statusCode: 403,
      persistent: true,
      message: expect.stringMatching(/refused this account \(403 forbidden\)/),
    });
  });

  test("a link taken over elsewhere stops until the source is turned back on", () => {
    expect(classifyAccountRefusal(440, true, ACCOUNT)).toMatchObject({
      statusCode: 440,
      persistent: false,
      message: expect.stringMatching(/turn the source off and on again/),
    });
  });

  test.each([405, 408, 428, 500, 503, 515])("status %i is retried", (statusCode) => {
    expect(classifyAccountRefusal(statusCode, true, ACCOUNT)).toBeNull();
  });

  test("a close without a status code is retried", () => {
    expect(classifyAccountRefusal(undefined, true, ACCOUNT)).toBeNull();
  });

  test("a device that has not finished pairing is never refused", () => {
    for (const statusCode of [401, 403, 440]) {
      expect(classifyAccountRefusal(statusCode, false, ACCOUNT)).toBeNull();
    }
  });

  test("a refusal that needs a new link names the command for this account", () => {
    expect(classifyAccountRefusal(403, true, ACCOUNT)?.message).toContain(
      `omnesis sources reauth whatsapp:${ACCOUNT}`,
    );
  });
});

describe("persistedRefusalMessage", () => {
  test("names the recorded refusal", () => {
    expect(persistedRefusalMessage(403, ACCOUNT)).toMatch(/403 forbidden/);
  });

  test("an unlink marker without a recorded refusal reads as a logout", () => {
    expect(persistedRefusalMessage(null, ACCOUNT)).toMatch(/device was unlinked/);
  });

  test("a code that is never persisted reads as a logout", () => {
    expect(persistedRefusalMessage(440, ACCOUNT)).toMatch(/device was unlinked/);
    expect(persistedRefusalMessage(503, ACCOUNT)).toMatch(/device was unlinked/);
  });
});
