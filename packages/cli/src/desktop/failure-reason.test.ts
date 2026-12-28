// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DeviceSignInEnded, GatewayTlsIdentityRefused } from "@omnesis/cloud-relay";
import { expect, test } from "vitest";
import { desktopFailureReason, desktopLibraryFailureReason } from "./failure-reason.js";
import { DesktopGatewayRefusal } from "./gateway-access.js";

const coded = (code: string, options?: ErrorOptions): Error =>
  Object.assign(new Error(`${code}: fictional detail`, options), { code });

test.each([
  [new DesktopGatewayRefusal("POST", "/admin/cloud-relay/connect", 503, "relay-unreachable")],
  [coded("EAI_AGAIN")],
  [new TypeError("fetch failed", { cause: coded("ENETUNREACH") })],
  [new AggregateError([coded("ETIMEDOUT")], "fictional")],
  // A firewall refuses the connection itself.
  [Object.assign(coded("EACCES"), { syscall: "connect" })],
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

test("a sign-in that ran out of time is named, however the wait for it ended", () => {
  const expired = new DeviceSignInEnded("expired", "fictional");
  const aborted = Object.assign(new Error("fictional", { cause: expired }), { code: "ABORT_ERR" });
  for (const error of [expired, aborted])
    expect(desktopLibraryFailureReason(error)).toMatch(/took too long/);
});

test.each(["CERT_NOT_YET_VALID", "CERT_HAS_EXPIRED"])("a wrong date is named: %s", (code) => {
  expect(desktopFailureReason(new TypeError("fetch failed", { cause: coded(code) }))).toMatch(
    /date and time/,
  );
});

test.each([
  [new Error("fictional", { cause: new GatewayTlsIdentityRefused("fictional pin") })],
  [new GatewayTlsIdentityRefused("fictional", "DEPTH_ZERO_SELF_SIGNED_CERT")],
  [new TypeError("fetch failed", { cause: coded("ERR_TLS_CERT_ALTNAME_INVALID") })],
  [new TypeError("fetch failed", { cause: coded("ERR_SSL_WRONG_VERSION_NUMBER") })],
])("a network that answers in between is named: %s", (error) => {
  expect(desktopFailureReason(error)).toMatch(/sign-in page/);
  expect(desktopLibraryFailureReason(error)).toMatch(/sign-in page/);
});

test("a wrong date is not taken for somebody else", () => {
  const refused = new GatewayTlsIdentityRefused("fictional", "CERT_NOT_YET_VALID");
  expect(desktopFailureReason(new Error("fictional", { cause: refused }))).toMatch(/date and time/);
});

test.each([
  [coded("ECONNREFUSED")],
  [coded("ABORT_ERR")],
  [new TypeError("fetch failed", { cause: coded("ECONNRESET") })],
  [new DOMException("fictional", "TimeoutError")],
  [coded("ENOTFOUND")],
])("a library elsewhere that does not answer is named: %s", (error) => {
  expect(desktopLibraryFailureReason(error)).toMatch(/could not reach your library/);
});

test("a library elsewhere is not blamed for anything else", () => {
  expect(desktopLibraryFailureReason(coded("ENOSPC"))).toMatch(/free space/);
  expect(desktopLibraryFailureReason(new Error("fictional"))).toBeUndefined();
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
