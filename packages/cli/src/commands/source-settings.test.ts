// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { stripVTControlCharacters } from "node:util";
import { describe, expect, test } from "vitest";
import {
  formatSettingValue,
  renderSettingsSaved,
  renderSourceSettings,
  settingsRequests,
  speaksSourceSettings,
} from "./source-settings.js";
import type { SourceSettingsView } from "@omnesis/source-sdk";

const plain = (lines: string[]) => lines.map((line) => stripVTControlCharacters(line));

const view: SourceSettingsView = {
  sourceId: "notes-synth:main",
  type: "notes-synth",
  accountId: "main",
  revision: "abc",
  providerSettings: "declared",
  fields: [
    {
      name: "vaultPath",
      label: "Vault",
      kind: "path",
      scope: "member",
      change: "next-sync",
      owner: "source",
    },
    {
      name: "workspace",
      label: "Workspace",
      kind: "string",
      change: "fixed",
      owner: "source",
      readOnly: "fixed",
    },
    { name: "token", label: "Token", kind: "secret", change: "next-sync", owner: "source" },
    {
      name: "syncInterval",
      label: "Sync every",
      kind: "string",
      change: "next-sync",
      owner: "omnesis",
    },
    {
      name: "attachmentTypes",
      label: "Types",
      kind: "list",
      of: { kind: "string", label: "Type" },
      advanced: true,
      change: "resync",
      owner: "omnesis",
    },
  ],
  shared: {
    workspace: { value: "north", origin: "source" },
    token: { origin: "source", secretSet: true },
    syncInterval: { value: "30m", origin: "type" },
    attachmentTypes: { value: [".pdf", ".docx"], origin: "all-sources" },
  },
  members: [
    {
      deviceId: "d1",
      name: "laptop-2",
      online: false,
      values: { vaultPath: { value: "/notes", origin: "device" } },
    },
  ],
};

describe("omnesis sources settings", () => {
  test("lists the source's settings, Omnesis's, then each device's, saying where each value comes from", () => {
    const lines = plain(renderSourceSettings(view, false));
    expect(lines).toContain("Source settings");
    expect(lines.find((line) => line.includes("workspace"))).toContain(
      "north  (this source; defines the source)",
    );
    expect(lines.find((line) => line.includes("token"))).toContain("(set)");
    expect(lines.find((line) => line.includes("syncInterval"))).toContain(
      "30m  (all sources of this type; next sync)",
    );
    expect(lines).toContain("On laptop-2, offline");
    expect(lines.find((line) => line.includes("vaultPath"))).toContain("/notes  (this device");
    expect(lines.some((line) => line.includes("attachmentTypes"))).toBe(false);
    expect(lines.at(-1)).toContain("1 advanced setting hidden");
    expect(plain(renderSourceSettings(view, true)).join("\n")).toContain(".pdf, .docx");
  });

  test("says when the collector cannot say what a change does", () => {
    expect(
      plain(renderSourceSettings({ ...view, providerSettings: "legacy" }, false))[1],
    ).toContain("older than this gateway");
  });

  test("after saving, points to a resync only when one is needed and was not started", () => {
    expect(
      plain(
        renderSettingsSaved("notes-synth:main", {
          resyncStarted: false,
          resyncSuggested: ["maxAge"],
        }),
      )[1],
    ).toContain("omnesis sources resync notes-synth:main");
    expect(
      renderSettingsSaved("notes-synth:main", { resyncStarted: false, resyncSuggested: [] }),
    ).toHaveLength(1);
    expect(
      plain(
        renderSettingsSaved("notes-synth:main", { resyncStarted: true, resyncSuggested: [] }),
      )[1],
    ).toContain("read again in place");
  });

  test("reads the gateway's capability, and an older gateway lacks it", () => {
    expect(speaksSourceSettings({ capabilities: { sourceSettings: { min: 1, max: 1 } } })).toBe(
      true,
    );
    expect(speaksSourceSettings({ capabilities: { sourceSettings: { min: 2, max: 2 } } })).toBe(
      false,
    );
    expect(speaksSourceSettings({ capabilities: {} })).toBe(false);
    expect(speaksSourceSettings(null)).toBe(false);
  });

  test("shows an unset value as a dash", () => {
    expect(formatSettingValue(undefined)).toBe("—");
    expect(formatSettingValue({ origin: "default" })).toBe("—");
    expect(formatSettingValue({ value: [], origin: "source" })).toBe("—");
    expect(formatSettingValue({ value: false, origin: "source" })).toBe("false");
  });

  test("a change to shared and device settings is sent as two requests, shared first, resync on the last", () => {
    expect(
      settingsRequests(view, {
        set: { syncInterval: "1h", vaultPath: "/elsewhere" },
        unset: ["token"],
        deviceId: "d1",
        resync: true,
      }),
    ).toEqual([
      { set: { syncInterval: "1h" }, unset: ["token"] },
      { set: { vaultPath: "/elsewhere" }, deviceId: "d1", resync: true },
    ]);
    expect(settingsRequests(view, { set: { nope: "x" }, unset: [], resync: false })).toEqual([
      { set: { nope: "x" } },
    ]);
  });
});
