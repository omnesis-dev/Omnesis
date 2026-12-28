// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { desktopFailureReason } from "./failure-reason.js";
import { DesktopGatewayRefusal } from "./gateway-access.js";

const coded = (code: string, options?: ErrorOptions): Error =>
  Object.assign(new Error(`${code}: fictional detail`, options), { code });

test.each([
  [new DesktopGatewayRefusal("POST", "/admin/cloud-relay/connect", 503, "relay-unreachable")],
  [coded("EAI_AGAIN")],
  [new TypeError("fetch failed", { cause: coded("ENETUNREACH") })],
  [new AggregateError([coded("ETIMEDOUT")], "fictional")],
])("a missing connection is named: %s", (error) => {
  expect(desktopFailureReason(error)).toMatch(/internet connection/);
});

test.each([
  [coded("ENOSPC")],
  [coded("EDQUOT")],
  [new Error("fictional step", { cause: coded("SQLITE_FULL") })],
  [new DesktopGatewayRefusal("POST", "/notes", 507, "INSUFFICIENT_STORAGE")],
])("a full disk is named: %s", (error) => {
  expect(desktopFailureReason(error)).toMatch(/free space/);
});

test.each(["EACCES", "EPERM", "EROFS"])("a folder that refuses writing is named: %s", (code) => {
  expect(desktopFailureReason(coded(code))).toMatch(/is not allowed to save/);
});

test.each(["CERT_NOT_YET_VALID", "CERT_HAS_EXPIRED"])("a wrong date is named: %s", (code) => {
  expect(desktopFailureReason(new TypeError("fetch failed", { cause: coded(code) }))).toMatch(
    /date and time/,
  );
});

test("anything else stays unexplained, also when an error causes itself", () => {
  const own = new Error("fictional");
  own.cause = own;
  for (const error of [
    own,
    "ENOSPC",
    undefined,
    coded("ECONNREFUSED"),
    new DesktopGatewayRefusal("GET", "/health", 503, undefined),
  ])
    expect(desktopFailureReason(error)).toBeUndefined();
});
