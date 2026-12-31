// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import * as config from "./config-schema.js";
import {
  isKnownSettingKind,
  schemaFromSettingSpecs,
  settingValueToText,
  toSettingSpecs,
  type SettingSpec,
} from "./config-schema.js";
import { descriptorSettingSpecs, settingSpecsFromParams } from "./source-descriptor.js";
import { FRAMEWORK_SETTINGS, frameworkSettingsFor } from "./framework-settings.js";
import { defineSource, settingSpecsFor } from "./define-source.js";
import { emptySync } from "./source.js";

const schema = config.object({
  vault: config.path({
    label: "Vault",
    required: true,
    scope: "member",
    mustExist: "directory",
    change: "next-sync",
  }),
  exclude: config.list(config.string({ label: "Pattern" }), {
    label: "Exclude",
    advanced: true,
    change: "resync",
  }),
  pageSize: config.number({
    label: "Page size",
    integer: true,
    min: 1,
    default: 50,
    change: "next-sync",
  }),
  workspace: config.string({ label: "Workspace", change: "fixed" }),
});

describe("settings as data", () => {
  test("carry every declared field, advanced ones included, and mark host checks", () => {
    const specs = toSettingSpecs(schema);
    expect(
      specs.map((spec) => [spec.name, spec.kind, spec.change, spec.hostCheck ?? false]),
    ).toEqual([
      ["vault", "path", "next-sync", true],
      ["exclude", "list", "resync", false],
      ["pageSize", "number", "next-sync", false],
      ["workspace", "string", "fixed", false],
    ]);
    expect(specs.find((spec) => spec.name === "exclude")?.advanced).toBe(true);
    // Data only: nothing a JSON round trip would lose.
    expect(JSON.parse(JSON.stringify(specs))).toEqual(specs);
  });

  test("rebuild a parser that judges a value as the source's own schema does", () => {
    const rebuilt = schemaFromSettingSpecs(toSettingSpecs(schema));
    const input = { vault: "/notes", exclude: "a\nb", pageSize: "20", workspace: "north" };
    const own = schema.parse(input);
    const remote = rebuilt.parse(input);
    expect(remote).toEqual(own);
    expect(rebuilt.parse({ vault: "/notes", pageSize: "0" }).ok).toBe(false);
  });

  test("leave out a kind this build has never seen instead of judging it", () => {
    const future = { name: "tint", kind: "colour", label: "Tint" } as unknown as SettingSpec;
    expect(isKnownSettingKind(future)).toBe(false);
    expect(
      isKnownSettingKind({ kind: "list", of: { kind: "colour" } } as unknown as SettingSpec),
    ).toBe(false);
    const parsed = schemaFromSettingSpecs([future]).parse({ tint: "teal" });
    expect(parsed.ok).toBe(true);
  });

  test("store values as the text every collector reads", () => {
    expect(settingValueToText(["a", "b"])).toBe("a\nb");
    expect(settingValueToText(20)).toBe("20");
    expect(settingValueToText(false)).toBe("false");
    // Newlines, not commas: a list of paths splits on newlines only, so a
    // folder whose name holds a comma survives the round trip.
    const folders = config.object({
      roots: config.list(config.path({ label: "Folder" }), {
        label: "Folders",
        change: "next-sync",
      }),
    });
    const reparsed = folders.parse({ roots: settingValueToText(["/notes/a, b", "/c"]) });
    expect(reparsed.ok && reparsed.value.roots).toEqual(["/notes/a, b", "/c"]);
  });
});

describe("hand-written params as settings", () => {
  test("keep what each param says and mark a validator as a host check", () => {
    const specs = settingSpecsFromParams([
      {
        name: "repos",
        label: "Repositories",
        type: "string",
        change: "resync",
        validate: async () => undefined,
      },
      {
        name: "mode",
        label: "Mode",
        type: "select",
        options: [{ value: "a", label: "A" }],
        change: "next-sync",
      },
    ]);
    expect(specs).toEqual([
      { name: "repos", label: "Repositories", kind: "string", change: "resync", hostCheck: true },
      {
        name: "mode",
        label: "Mode",
        kind: "select",
        options: [{ value: "a", label: "A" }],
        change: "next-sync",
      },
    ]);
  });

  test("settingSpecsFor prefers the schema and falls back to params", () => {
    const withSchema = defineSource({
      id: "fieldnotes",
      name: "Fieldnotes",
      description: "Notes from a folder",
      authType: "local",
      unitName: "notes",
      config: schema,
      create: async () => ({ sync: async () => emptySync() }),
    });
    expect(settingSpecsFor(withSchema).map((spec) => spec.name)).toEqual([
      "vault",
      "exclude",
      "pageSize",
      "workspace",
    ]);
  });
});

describe("a descriptor's settings", () => {
  test("are taken whole from a collector that declares them, even none", () => {
    expect(descriptorSettingSpecs({ settings: [] })).toEqual({ specs: [], declared: true });
  });

  test("from an older collector, are its add form plus its member-scoped names", () => {
    const { specs, declared } = descriptorSettingSpecs({
      params: [{ name: "vault", label: "Vault", type: "path", scope: "member" }],
      memberScopedParamNames: ["vault", "cacheDir"],
    });
    expect(declared).toBe(false);
    expect(specs).toEqual([
      { name: "vault", label: "Vault", kind: "path", scope: "member", hostCheck: true },
      { name: "cacheDir", label: "cacheDir", kind: "string", scope: "member", advanced: true },
    ]);
    expect(specs.every((spec) => spec.change === undefined)).toBe(true);
  });
});

describe("Omnesis's own settings", () => {
  test("every one says what changing it does", () => {
    for (const setting of FRAMEWORK_SETTINGS) expect(setting.change).toBeDefined();
  });

  test("offer a source only the settings that do something for it", () => {
    const names = (subject: Parameters<typeof frameworkSettingsFor>[0]) =>
      frameworkSettingsFor(subject, false).map((setting) => setting.name);
    expect(names({})).toEqual([
      "syncInterval",
      "maxAge",
      "extractAttachments",
      "attachmentTypes",
      "attachmentMaxSizeBytes",
      "attachmentMaxTextLength",
    ]);
    expect(names({ documentPreviews: true })).toContain("documentPreviews");
    // Pushed items still meet the age limit when the gateway receives them.
    expect(names({ pushBased: true })).toEqual(["maxAge"]);
    // A source that also fills analytics tables still has items to age out.
    expect(
      names({ analyticsSchemas: [{ table: "steps" } as never], readsAttachments: false }),
    ).toEqual(["syncInterval", "maxAge"]);
    expect(names({ maxAgeApplies: false, readsAttachments: false })).toEqual(["syncInterval"]);
    expect(names({ pushBased: true, maxAgeApplies: false })).toEqual([]);
  });

  test("copies a source leaves to the owner are off until turned on", () => {
    const copies = (subject: Parameters<typeof frameworkSettingsFor>[0], experiment = true) =>
      frameworkSettingsFor(subject, experiment).find(({ name }) => name === "documentPreviews");
    expect(copies({ pictureCopies: "opt-in" })).toMatchObject({
      label: "Keep small image copies",
      default: false,
      change: "resync",
    });
    expect(copies({ pictureCopies: true })).toMatchObject({ default: true });
    // Its own previews need no asking for.
    expect(copies({ pictureCopies: "opt-in", documentPreviews: true })).toMatchObject({
      default: true,
    });
    expect(copies({ pictureCopies: "opt-in" }, false)).toBeUndefined();
  });

  test("previews of attachments are offered where declared, off until turned on", () => {
    const previews = (subject: Parameters<typeof frameworkSettingsFor>[0], experiment = false) =>
      frameworkSettingsFor(subject, experiment).find(({ name }) => name === "attachmentPreviews");
    expect(previews({ readsAttachments: true })).toBeUndefined();
    expect(previews({ attachmentPreviews: true })).toMatchObject({
      label: "Save attachment previews",
      default: false,
      change: "resync",
    });
    const help = (subject: Parameters<typeof frameworkSettingsFor>[0], experiment: boolean) =>
      previews(subject, experiment)?.help;
    // Photos have a setting of their own only while the experiment is on.
    const mail = { attachmentPreviews: true, pictureCopies: true };
    expect(help(mail, false)).toContain("each photo, video and PDF");
    expect(help(mail, true)).toContain('Photos follow "Keep small image copies"');
    expect(help({ attachmentPreviews: true }, true)).toContain("each photo, video and PDF");
  });

  test("a source's own interval is the interval's default", () => {
    const interval = frameworkSettingsFor({ defaultSyncInterval: "12h" }, false).find(
      (setting) => setting.name === "syncInterval",
    );
    expect(interval).toMatchObject({ default: "12h" });
    // A source that declares none syncs at the collector's built-in interval.
    expect(frameworkSettingsFor({}, false).find((s) => s.name === "syncInterval")).toMatchObject({
      default: "5m",
    });
  });

  test("a sync interval needs a unit and must be longer than zero", () => {
    const parser = schemaFromSettingSpecs(
      FRAMEWORK_SETTINGS.filter((setting) => setting.name === "syncInterval"),
    );
    for (const ok of ["30m", "2h", "1d", "0.5h", "45s"]) {
      expect(parser.parse({ syncInterval: ok }).ok, ok).toBe(true);
    }
    for (const bad of ["5", "300000", "0m", "0.0h", "2w", "m"]) {
      expect(parser.parse({ syncInterval: bad }).ok, bad).toBe(false);
    }
  });

  test("attachment settings are offered only for a source that reads attachments", () => {
    const names = (subject: Parameters<typeof frameworkSettingsFor>[0]) =>
      frameworkSettingsFor(subject, false).map((setting) => setting.name);
    expect(names({ readsAttachments: false })).toEqual(["syncInterval", "maxAge"]);
    expect(names({ readsAttachments: true })).toContain("attachmentTypes");
    // Declared, it decides whatever else the source is.
    expect(
      names({ readsAttachments: true, analyticsSchemas: [{ table: "t" } as never] }),
    ).toContain("extractAttachments");
    // A descriptor from a collector that predates the flag keeps them as
    // they were: for a source synced on a schedule that fills no tables.
    expect(names({})).toContain("extractAttachments");
    expect(names({ analyticsSchemas: [{ table: "t" } as never] })).not.toContain(
      "extractAttachments",
    );
  });

  test("parse with the same rules as the configuration file", () => {
    const parser = schemaFromSettingSpecs(FRAMEWORK_SETTINGS);
    const ok = parser.parse({
      syncInterval: "2h",
      maxAge: "unlimited",
      attachmentMaxSizeBytes: "1000",
    });
    expect(ok).toMatchObject({
      ok: true,
      value: { syncInterval: "2h", attachmentMaxSizeBytes: 1000 },
    });
    expect(parser.parse({ syncInterval: "every hour" }).ok).toBe(false);
    expect(parser.parse({ maxAge: "forever" }).ok).toBe(false);
  });
});

describe("settings as a collector sends them", () => {
  test("an entry that is not a setting is dropped, and an unknown change is not taken on trust", () => {
    const { specs } = descriptorSettingSpecs({
      settings: [
        { name: "folder", kind: "path", label: "Folder", change: "next-sync" },
        { kind: "string", label: "No name" },
        "not a setting",
        { name: "mode", kind: "string", label: "Mode", change: "whenever" },
      ] as never,
    });
    expect(specs.map((spec) => [spec.name, spec.change])).toEqual([
      ["folder", "next-sync"],
      ["mode", undefined],
    ]);
  });

  test("a form field of a kind this side does not know keeps its name and kind", () => {
    const [spec] = settingSpecsFromParams([
      { name: "tint", label: "Tint", type: "colour" as never },
    ]);
    expect(spec).toMatchObject({ name: "tint", kind: "colour" });
  });
});
