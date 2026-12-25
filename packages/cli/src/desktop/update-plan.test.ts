// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { buildCompatManifest } from "@omnesis/core";
import {
  planDesktopUpdate,
  planDesktopCurrentApplicationReplacement,
  desktopUpdateMetadataSchema,
} from "./update-plan.js";

function metadata(
  productVersion: string,
  mainDb = 4,
  config = 2,
  migrations = { numberedHead: 225, head: "2026-01-01-example" as string | null, count: 1 },
) {
  return {
    format: 1,
    bundleIdentifier: "dev.omnesis.desktop",
    handoffVersion: 2,
    productVersion,
    architecture: "arm64",
    compat: {
      productVersion,
      stores: {
        mainDb: { policy: "keyed-migrations", version: mainDb, migrations },
        config: { policy: "in-place", version: config },
      },
      protocols: { ws: 3 },
    },
  };
}
function fixture() {
  return {
    current: metadata("1.2.2"),
    candidate: metadata("1.2.3", 5),
    mode: "home" as const,
    release: {
      version: "1.2.3",
      architecture: "arm64" as const,
      bytes: 1024,
      sha256: "a".repeat(64),
      url: "https://github.com/omnesis-dev/Omnesis/releases/download/v1.2.3/Omnesis-1.2.3-macos-arm64.dmg",
    },
    observed: { mainDbVersion: 4, configVersion: 2 },
    payloadBytes: 2048,
    applicationBytes: 3072,
    oldApplicationBytes: 4096,
    freeBytes: 1024 ** 3,
  };
}
test("forward migrations reserve download and immutable staging space without a library copy", () => {
  expect(planDesktopUpdate(fixture())).toMatchObject({
    migration: true,
    backupRequired: false,
    requiredFreeBytes: 1024 + 2048 + 3072 + 4096 + 512 * 1024 ** 2,
    recovery: "resume-before-start-only",
  });
});
test("separate volumes must each fit their own update files and reserve", () => {
  const options = fixture();
  const reserve = 512 * 1024 ** 2;
  const freeBytes = options.release.bytes + reserve;
  const separateCodeFreeBytes =
    options.payloadBytes + options.applicationBytes + options.oldApplicationBytes + reserve;
  const split = { ...options, freeBytes, separateCodeFreeBytes };
  expect(planDesktopUpdate(split).requiredFreeBytes).toBe(freeBytes);
  for (const changed of [
    { freeBytes: freeBytes - 1 },
    { separateCodeFreeBytes: separateCodeFreeBytes - 1 },
    { separateCodeFreeBytes: undefined },
  ]) {
    expect(() => planDesktopUpdate({ ...split, ...changed })).toThrow(
      expect.objectContaining({ code: "UPDATE_DISK_SPACE" }),
    );
  }
});

test("no-migration updates also skip the automatic copy", () => {
  const options = fixture();
  options.candidate = metadata("1.2.3");
  expect(planDesktopUpdate(options)).toMatchObject({ migration: false, backupRequired: false });
});
test("a candidate with another keyed migration list migrates although user_version is unchanged", () => {
  const options = fixture();
  options.candidate = metadata("1.2.3", 4, 2, {
    numberedHead: 225,
    head: "2026-02-01-later-example",
    count: 2,
  });
  expect(planDesktopUpdate(options)).toMatchObject({ migration: true, backupRequired: false });
});
test("metadata built from the core compatibility manifest is accepted", () => {
  const compat = buildCompatManifest({
    productVersion: "1.2.3",
    mainDbSchemaVersion: 1_000_000,
    mainDbMigrations: { numberedHead: 225, head: "2026-01-01-example", count: 1 },
  });
  const parsed = desktopUpdateMetadataSchema.parse({
    format: 1,
    bundleIdentifier: "dev.omnesis.desktop",
    productVersion: "1.2.3",
    architecture: "arm64",
    compat,
  });
  expect(parsed.compat.stores.mainDb.migrations.count).toBe(1);
});
test("observed newer database or configuration refuses downgrade even when product version increases", () => {
  const options = fixture();
  expect(() =>
    planDesktopUpdate({ ...options, observed: { mainDbVersion: 6, configVersion: 2 } }),
  ).toThrow(expect.objectContaining({ code: "UPDATE_DATA_NEWER" }));
  expect(() =>
    planDesktopUpdate({ ...options, observed: { mainDbVersion: 4, configVersion: 3 } }),
  ).toThrow(expect.objectContaining({ code: "UPDATE_DATA_NEWER" }));
});
test("a newer release must explicitly support the journal before the library pauses", () => {
  const options = fixture();
  for (const handoffVersion of [undefined, 1, 3]) {
    const candidate = { ...options.candidate, handoffVersion };
    expect(() => planDesktopUpdate({ ...options, candidate })).toThrow(
      expect.objectContaining({ code: "UPDATE_HANDOFF_INCOMPATIBLE" }),
    );
  }
  const current = { ...options.current, handoffVersion: undefined };
  expect(planDesktopUpdate({ ...options, current })).toMatchObject({ backupRequired: false });
});

test("replayed versions, architecture swaps and metadata disagreement are refused", () => {
  const options = fixture();
  for (const candidate of [
    metadata("1.2.2"),
    metadata("1.2.1"),
    metadata("1.2.4"),
    { ...metadata("1.2.3"), architecture: "x64" },
  ]) {
    expect(() => planDesktopUpdate({ ...options, candidate })).toThrow();
  }
  expect(
    desktopUpdateMetadataSchema.safeParse({ ...metadata("1.2.3"), productVersion: "1.02.3" })
      .success,
  ).toBe(false);
  expect(
    desktopUpdateMetadataSchema.safeParse({
      ...metadata("1.2.3"),
      bundleIdentifier: "dev.other.app",
    }).success,
  ).toBe(false);
});
test("joined collectors must remain wire-compatible with the independently running home", () => {
  const options = fixture();
  expect(() => planDesktopUpdate({ ...options, mode: "joined" })).toThrow(
    expect.objectContaining({ code: "UPDATE_CONNECTED_MAC" }),
  );
  expect(() =>
    planDesktopUpdate({
      ...options,
      mode: "joined",
      observed: { ...options.observed, remoteWsVersion: 2 },
    }),
  ).toThrow(expect.objectContaining({ code: "UPDATE_CONNECTED_MAC" }));
  expect(
    planDesktopUpdate({
      ...options,
      mode: "joined",
      observed: { ...options.observed, remoteWsVersion: 3 },
    }).targetVersion,
  ).toBe("1.2.3");
});
test("low disk, missing measurements, and unsafe integer overflow refuse preparation", () => {
  const options = fixture();
  for (const changed of [
    { freeBytes: 1 },
    { applicationBytes: -1 },
    { payloadBytes: 0 },
    { payloadBytes: Number.MAX_SAFE_INTEGER },
    { applicationBytes: Number.NaN },
  ]) {
    expect(() => planDesktopUpdate({ ...options, ...changed })).toThrow();
  }
});

test("current-application replacement permits only explicit distinct epochs without downgrades", () => {
  const options = {
    ...fixture(),
    candidate: metadata("1.2.2"),
    oldEpoch: "a".repeat(64),
    candidateEpoch: "b".repeat(64),
  };
  expect(planDesktopCurrentApplicationReplacement(options)).toMatchObject({
    source: "current-application",
    targetVersion: "1.2.2",
    backupRequired: false,
  });
  expect(() => planDesktopUpdate(options)).toThrow(
    expect.objectContaining({ code: "UPDATE_NOT_NEWER" }),
  );
  expect(() =>
    planDesktopCurrentApplicationReplacement({ ...options, candidateEpoch: options.oldEpoch }),
  ).toThrow(expect.objectContaining({ code: "UPDATE_ALREADY_ACTIVE" }));
  expect(() =>
    planDesktopCurrentApplicationReplacement({ ...options, candidate: metadata("1.2.1") }),
  ).toThrow();
  expect(() =>
    planDesktopCurrentApplicationReplacement({ ...options, candidate: metadata("1.2.2", 3) }),
  ).toThrow(expect.objectContaining({ code: "UPDATE_DATA_NEWER" }));
});
