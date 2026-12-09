// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { stripVTControlCharacters } from "node:util";
import { describe, expect, test } from "vitest";
import {
  formatSettingValue,
  renderSettingsSaved,
  renderSourceSettings,
  settingsRequests,
  sourceCanResync,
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

  test("a change to shared and device settings is saved shared first, then resynced for the whole source", () => {
    expect(
      settingsRequests(view, {
        set: { syncInterval: "1h", vaultPath: "/elsewhere" },
        unset: ["token"],
        deviceId: "d1",
        resync: true,
      }),
    ).toEqual([
      { set: { syncInterval: "1h" }, unset: ["token"] },
      { set: { vaultPath: "/elsewhere" }, deviceId: "d1" },
      { resync: true },
    ]);
    expect(
      settingsRequests(view, {
        set: { syncInterval: "1h", vaultPath: "/elsewhere" },
        unset: [],
        deviceId: "d1",
        resync: false,
      }),
    ).toEqual([
      { set: { syncInterval: "1h" } },
      { set: { vaultPath: "/elsewhere" }, deviceId: "d1" },
    ]);
    expect(settingsRequests(view, { set: { nope: "x" }, unset: [], resync: false })).toEqual([
      { set: { nope: "x" } },
    ]);
  });

  test("a change to one scope carries its resync itself", () => {
    expect(
      settingsRequests(view, {
        set: { vaultPath: "/elsewhere" },
        unset: [],
        deviceId: "d1",
        resync: true,
      }),
    ).toEqual([{ set: { vaultPath: "/elsewhere" }, deviceId: "d1", resync: true }]);
    expect(
      settingsRequests(view, { set: { syncInterval: "1h" }, unset: [], resync: true }),
    ).toEqual([{ set: { syncInterval: "1h" }, resync: true }]);
  });

  test("lists each setting by key and label, and its help with verbose", () => {
    const withHelp: SourceSettingsView = {
      ...view,
      fields: view.fields.map((field) =>
        field.name === "syncInterval" ? { ...field, help: "How often the source is read." } : field,
      ),
    };
    const lines = plain(renderSourceSettings(withHelp, false));
    expect(lines.find((line) => line.includes("syncInterval"))).toMatch(
      /syncInterval\s+Sync every\s+30m/,
    );
    expect(lines.join("\n")).not.toContain("How often");
    expect(plain(renderSourceSettings(withHelp, false, true)).join("\n")).toContain(
      "How often the source is read.",
    );
  });

  test("with no device connected, says the source's own settings wait while Omnesis's can change", () => {
    const line = plain(
      renderSourceSettings({ ...view, providerSettings: "unavailable" }, false),
    )[1];
    expect(line).toContain("can be changed once one connects");
    expect(line).toContain("Omnesis settings can be changed now");
  });

  test("when nothing has described the source, says no setting can be changed", () => {
    const undescribed = {
      ...view,
      providerSettings: "unavailable" as const,
      fields: view.fields.map((field) =>
        field.owner === "omnesis" ? { ...field, readOnly: "unavailable" as const } : field,
      ),
    };
    const line = plain(renderSourceSettings(undescribed, false))[1];
    expect(line).toContain("without their values");
    expect(line).toContain("no setting can be changed");
  });

  test("a resync waiting for a device or refused is a notice beside the saved values", () => {
    const pending = plain(
      renderSettingsSaved("notes-synth:main", {
        resyncStarted: false,
        resyncSuggested: [],
        resyncPending: true,
      }),
    );
    expect(pending[0]).toContain("Saved the settings");
    expect(pending[1]).toContain("once one connects");
    const refused = plain(
      renderSettingsSaved("notes-synth:main", {
        resyncStarted: false,
        resyncSuggested: ["maxAge"],
        resyncRefused: { code: "RESYNC_UNSUPPORTED", message: "Its data is only pushed." },
      }),
    );
    expect(refused[0]).toContain("Saved the settings");
    expect(refused[1]).toContain("It was not read again: Its data is only pushed.");
  });

  test("a source that cannot be read again is never pointed to a resync", () => {
    const lines = plain(
      renderSettingsSaved(
        "notes-synth:main",
        { resyncStarted: false, resyncSuggested: ["maxAge"] },
        false,
      ),
    );
    expect(lines[1]).toContain("applies to items collected from now on.");
    expect(lines[1]).not.toContain("omnesis sources resync");
    expect(sourceCanResync({ resyncModes: [] })).toBe(false);
    expect(sourceCanResync({ resyncModes: ["in-place"] })).toBe(true);
    expect(sourceCanResync({})).toBe(true);
    expect(sourceCanResync(undefined)).toBe(true);
  });
});
