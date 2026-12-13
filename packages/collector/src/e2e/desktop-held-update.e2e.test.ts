// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterAll, describe, expect, test } from "vitest";
import { DesktopRuntimeFixture } from "./desktop-runtime-fixture.js";
import { proveHeldDesktopUpdate } from "./desktop-held-update-fixture.js";

/** Real encrypted stores, daemon, coordinator and protocol; native signatures/EX are qualified separately. */
describe.skipIf(process.platform !== "linux")("held desktop application update", () => {
  let fixture: DesktopRuntimeFixture | undefined;
  afterAll(async () => {
    await fixture?.close();
  }, 180_000);
  test("a stopped populated home advances to its new runtime without a gateway during preparation", async () => {
    fixture = await DesktopRuntimeFixture.create();
    expect(await fixture.command("connect")).toMatchObject({ encrypted: true });
    await proveHeldDesktopUpdate(fixture, { linkedReady: false });
  }, 360_000);
});
