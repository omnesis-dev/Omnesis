// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test, vi } from "vitest";
import { applySelfConfigLive } from "./self-config-live.js";
import type { OmnesisConfig } from "@omnesis/config";
import type { ConfigChangeListener } from "../config-store.js";

function store() {
  const listeners: ConfigChangeListener[] = [];
  return {
    onChange: (listener: ConfigChangeListener) => {
      listeners.push(listener);
      return () => undefined;
    },
    change: async (before: Partial<OmnesisConfig>, after: Partial<OmnesisConfig>) => {
      for (const listener of listeners) {
        await listener(before as OmnesisConfig, after as OmnesisConfig, []);
      }
    },
  };
}

test("a changed config.self is applied at once", async () => {
  const s = store();
  const bootstrapSelfFromConfig = vi.fn(async () => "self-id");
  applySelfConfigLive(s, { bootstrapSelfFromConfig });
  await s.change({}, { self: { emails: ["maya@example.com"], phones: [] } });
  expect(bootstrapSelfFromConfig).toHaveBeenCalledWith({
    emails: ["maya@example.com"],
    phones: [],
  });
});

test("a change elsewhere in the config leaves self alone, and a failure is only logged", async () => {
  const s = store();
  const bootstrapSelfFromConfig = vi.fn(async () => {
    throw new Error("fictional writer outage");
  });
  applySelfConfigLive(s, { bootstrapSelfFromConfig });
  const self = { emails: ["maya@example.com"], phones: [] };
  await s.change({ self }, { self: { ...self } });
  expect(bootstrapSelfFromConfig).not.toHaveBeenCalled();
  await expect(s.change({ self }, { self: { emails: [], phones: [] } })).resolves.toBeUndefined();
  expect(bootstrapSelfFromConfig).toHaveBeenCalledTimes(1);
});
