// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { describe, test, expect, beforeAll, afterAll } from "vitest";
import { SyntheticE2EHarness, type HarnessDevice } from "./synth-harness.js";

const patched = process.env.EXPECTED === "9fab2e764efb446fba2ce1addbbeaf8c1aa6c142";

for (const [universe, source] of [
  ["partitioned", "android-call-log:android-synth-johnsmith"],
  ["replicated", "apple-health:ios-synth-johnsmith"],
] as const) {
  if (process.env.PHONE_UNIVERSE !== universe) continue;
  describe(universe, () => {
    let harness: SyntheticE2EHarness;
    let phone: HarnessDevice;
    let sibling: HarnessDevice;
    beforeAll(async () => {
      harness = new SyntheticE2EHarness({ gatewayMode: "stable", universe });
      await harness.start();
      const devices = harness.devicesForSource(source);
      expect(devices).toHaveLength(2);
      phone = devices[0]!;
      sibling = devices[1]!;
    }, 180_000);
    afterAll(async () => {
      await harness.destroy();
    }, 30_000);

    const request = async <T>(device: HarnessDevice, cursor?: number, writeEpoch?: number) => {
      const res = await fetch(harness.gatewayUrl + "/sync-state/" + encodeURIComponent(source), {
        method: cursor === undefined ? "GET" : "POST",
        headers: { Authorization: "Bearer " + device.token, "Content-Type": "application/json" },
        body:
          cursor === undefined
            ? undefined
            : JSON.stringify({ cursor: { offset: cursor }, writeEpoch }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as T;
    };
    type State = { cursor: { offset: number } | null; wipeEpoch: number };
    const read = (device: HarnessDevice) => request<State>(device);
    const save = (device: HarnessDevice, cursor: number, epoch?: number) =>
      request<{ ok: boolean; rejected?: boolean }>(device, cursor, epoch);
    for (const target of ["source", "member"]) {
      for (const mode of ["from-scratch", "in-place"]) {
        const reset = async () => {
          const applied = await harness.gatewayJson<{
            mode: string;
            scope: string;
            deviceIds: string[];
          }>("/admin/sources/" + encodeURIComponent(source) + "/resync", {
            method: "POST",
            body: JSON.stringify({
              mode,
              ...(target === "member" ? { deviceId: phone.deviceId } : {}),
            }),
          });
          const cursorOnly = universe === "replicated" && target === "member";
          expect(applied.mode).toBe(cursorOnly ? "in-place" : mode);
          expect(applied.scope).toBe(
            target === "source" ? "source" : cursorOnly ? "cursor" : "stream",
          );
          expect(applied.deviceIds).toEqual([]);
        };
        for (const explicit of [true, false]) {
          test(
            target + " " + mode + (explicit ? " explicit epoch" : " legacy bare cursor"),
            async () => {
              const initial = await read(phone);
              const siblingInitial = await read(sibling);
              if (
                target === "source" &&
                mode === "from-scratch" &&
                explicit &&
                universe === "partitioned"
              ) {
                expect(initial.wipeEpoch).toBe(0);
                expect(siblingInitial.wipeEpoch).toBe(0);
              }
              expect(await save(phone, 500, initial.wipeEpoch)).toEqual({ ok: true });
              expect(await save(sibling, 600, siblingInitial.wipeEpoch)).toEqual({ ok: true });
              const before = await read(phone);
              expect(before.cursor).toEqual({ offset: 500 });
              expect(before.wipeEpoch).toBe(initial.wipeEpoch);
              await reset();
              // Write from the old pass without an intervening read.
              const reply = await save(phone, 501, explicit ? before.wipeEpoch : undefined);
              const after = await read(phone);
              const peer = await read(sibling);
              if (patched && explicit) {
                expect(reply).toEqual({ ok: false, rejected: true });
                expect(after.cursor).toBeNull();
              } else {
                expect(reply).toEqual({ ok: true });
                expect(after.cursor).toEqual({ offset: 501 });
              }
              if (patched) expect(after.wipeEpoch).toBeGreaterThan(before.wipeEpoch);
              if (target === "member") {
                expect(peer.cursor).toEqual({ offset: 600 });
                expect(peer.wipeEpoch).toBe(siblingInitial.wipeEpoch);
                expect(await save(sibling, 601, siblingInitial.wipeEpoch)).toEqual({ ok: true });
              } else {
                expect(peer.cursor).toBeNull();
                if (patched) expect(peer.wipeEpoch).toBeGreaterThan(siblingInitial.wipeEpoch);
              }
              expect(await save(phone, 1, after.wipeEpoch)).toEqual({ ok: true });
              expect((await read(phone)).cursor).toEqual({ offset: 1 });
            },
            60_000,
          );
        }
      }
    }
  });
}
