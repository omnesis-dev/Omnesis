// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { loadCallLog, mapCallLog } from "./fixtures.js";
import source from "./index.js";

describe("the Android call log twin's profile", () => {
  it("calls each item a call, as the Android app's profile does, and declares every flag its days use", () => {
    const profile = source.documentEventProfile;
    expect(profile?.items?.noun).toBe("call");
    expect(profile?.documentTypes).toEqual(["call-log"]);
    const declared = new Set(profile?.items?.flags ?? []);
    const ctx = {
      sourceId: SourceId("android-call-log:android-synth-johnsmith"),
      providerId: ProviderId("android-call-log"),
    };
    const items = loadCallLog().flatMap((entry) => mapCallLog(entry, ctx).items?.items ?? []);
    expect(items.length).toBeGreaterThan(0);
    for (const flag of items.flatMap((item) => item.flags ?? []))
      expect(declared.has(flag)).toBe(true);
  });
});
