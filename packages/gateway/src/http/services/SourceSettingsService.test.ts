// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
import { AccountId, SourceType } from "@omnesis/types";
import { createDatabase } from "../../db.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import {
  addSourceMember,
  createSource,
  getSourceMemberConfigOverride,
  setSourceMemberConfigOverride,
} from "../../data/repositories/SourceRepository.js";
import { HttpError } from "../errors.js";
import { SourceSettingsService, type SourceSettingsServiceDeps } from "./SourceSettingsService.js";
import type { DeviceId } from "@omnesis/types";
import type { SerializedDescriptor, SettingSpec } from "@omnesis/source-sdk";
import type { OmnesisConfig } from "@omnesis/config";

const TYPE = SourceType("vault-synth");

const SETTINGS: SettingSpec[] = [
  {
    name: "vaultPath",
    kind: "path",
    label: "Vault path",
    required: true,
    scope: "member",
    change: "next-sync",
    hostCheck: true,
  },
  {
    name: "exclude",
    kind: "list",
    of: { kind: "string", label: "Pattern" },
    label: "Exclude",
    advanced: true,
    change: "resync",
  },
  {
    name: "pageSize",
    kind: "number",
    label: "Page size",
    min: 1,
    default: 50,
    change: "next-sync",
  },
  { name: "workspace", kind: "string", label: "Workspace", change: "fixed" },
  { name: "token", kind: "secret", label: "Token", change: "next-sync" },
  { name: "colour", kind: "rgb" as never, label: "Colour", change: "next-sync" } as never,
];

function descriptor(overrides: Partial<SerializedDescriptor> = {}): SerializedDescriptor {
  return {
    id: TYPE,
    name: "Vault",
    description: "",
    provider: { id: "vault", name: "Vault" },
    authType: "local",
    acceptsAuthCode: false,
    experimental: false,
    conversational: false,
    singleInstance: false,
    multiDeviceMode: "replicated",
    pushBased: false,
    hasAuthFlow: false,
    hasDiscover: false,
    settings: SETTINGS,
    ...overrides,
  };
}

const databases: ReturnType<typeof createDatabase>[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.close()));

function fixture(
  opts: {
    descriptor?: SerializedDescriptor | null;
    config?: OmnesisConfig;
    online?: (deviceId: string) => boolean;
    validate?: (paramName: string, value: string | undefined) => { valid: boolean; error?: string };
  } = {},
) {
  const db = createDatabase(":memory:");
  databases.push(db);
  const capabilities = {
    hostableSourceTypes: [TYPE],
    multiDeviceModes: { [TYPE]: "replicated" as const },
    memberScopedParams: { [TYPE]: ["vaultPath"] },
    syncLease: true,
    sourceSettings: true as const,
  };
  const alpha = createDevice(db, { name: "alpha", kind: "collector", capabilities });
  const source = createSource(db, {
    type: TYPE,
    accountId: AccountId("main"),
    deviceId: alpha.id,
    multiDeviceMode: "replicated",
    memberScopedParams: ["vaultPath"],
    memberConfigOverride: { params: { vaultPath: "/vaults/main" } },
    config: { params: { pageSize: "20", workspace: "north" } },
  });
  let config: OmnesisConfig =
    opts.config ??
    ({
      sources: {
        [source.id]: { params: { pageSize: "20", workspace: "north" } },
      },
    } as OmnesisConfig);
  const configStore = {
    get: () => config,
    update: vi.fn(async (transform: (current: OmnesisConfig) => unknown) => {
      config = transform(config) as OmnesisConfig;
      return { ok: true as const, version: 2, changedPaths: [], config };
    }),
    settled: vi.fn(async () => {}),
  };
  const updateMemberConfig = vi.fn(
    async (sourceId: string, deviceId: string, override: Record<string, unknown>) => {
      setSourceMemberConfigOverride(db, sourceId as never, deviceId as never, override);
      return source;
    },
  );
  const resync = vi.fn(
    async () => ({ deviceIds: ["dev-host"], restarting: [], skipped: [], disabled: [] }) as never,
  );
  const sendCommand = vi.fn(
    async (_deviceId: string, _command: string, body: { paramName: string; value?: string }) =>
      opts.validate?.(body.paramName, body.value) ?? { valid: true },
  );
  const online = opts.online ?? (() => true);
  const described = opts.descriptor === undefined ? descriptor() : opts.descriptor;
  const deps: SourceSettingsServiceDeps = {
    db,
    configStore: configStore as unknown as SourceSettingsServiceDeps["configStore"],
    sourceService: {
      updateMemberConfig,
      resync,
    } as unknown as SourceSettingsServiceDeps["sourceService"],
    collectorDescriptors: {
      descriptorsFor: async () =>
        (described ? [described] : []) as unknown as Readonly<Record<string, unknown>>[],
    },
    wsServer: {
      isConnected: (id: DeviceId) => online(id),
      sendCommand: sendCommand as never,
    },
  };
  return {
    db,
    source,
    alpha,
    config: () => config,
    configStore,
    updateMemberConfig,
    resync,
    sendCommand,
    service: new SourceSettingsService(deps),
    addBeta() {
      const beta = createDevice(db, { name: "beta", kind: "collector", capabilities });
      addSourceMember(db, source.id, beta.id, Date.now(), { params: { vaultPath: "/b" } }, [
        "vaultPath",
      ]);
      return beta;
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof HttpError) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("SourceSettingsService.read", () => {
  test("lists the source's own settings, then Omnesis's, with values and where they come from", async () => {
    const f = fixture({
      config: {
        dataRetention: { maxAge: "2y" },
        sources: {
          default: { extractAttachments: false },
          [TYPE]: { syncInterval: "30m" },
        },
      } as OmnesisConfig,
    });
    // The source's own block is gone: its params come from nowhere, so the
    // declared default applies.
    const view = await f.service.read(f.source.id);
    expect(view.providerSettings).toBe("declared");
    expect(view.fields.map((field) => [field.name, field.owner])).toEqual([
      ["vaultPath", "source"],
      ["exclude", "source"],
      ["pageSize", "source"],
      ["workspace", "source"],
      ["token", "source"],
      ["colour", "source"],
      ["syncInterval", "omnesis"],
      ["maxAge", "omnesis"],
      ["extractAttachments", "omnesis"],
      ["attachmentTypes", "omnesis"],
      ["attachmentMaxSizeBytes", "omnesis"],
      ["attachmentMaxTextLength", "omnesis"],
    ]);
    expect(view.fields.find((field) => field.name === "workspace")?.readOnly).toBe("fixed");
    expect(view.fields.find((field) => field.name === "colour")?.readOnly).toBe("unknown-kind");
    expect(view.shared.syncInterval).toEqual({ value: "30m", origin: "type" });
    expect(view.shared.extractAttachments).toEqual({ value: false, origin: "all-sources" });
    expect(view.shared.maxAge).toEqual({ value: "2y", origin: "retention" });
    expect(view.shared.attachmentMaxSizeBytes).toEqual({ value: 26_214_400, origin: "default" });
    expect(view.shared.pageSize).toEqual({ value: 50, origin: "default" });
    expect(view.members).toEqual([
      expect.objectContaining({
        name: "alpha",
        online: true,
        values: { vaultPath: { value: "/vaults/main", origin: "device" } },
      }),
    ]);
  });

  test("types stored text by its kind and never returns a secret", async () => {
    const f = fixture({
      config: {
        sources: {
          default: {},
        },
      } as OmnesisConfig,
    });
    f.configStore.get = () =>
      ({
        sources: {
          [f.source.id]: { params: { pageSize: "20", exclude: "a\nb", token: "s3cret" } },
        },
      }) as unknown as OmnesisConfig;
    const view = await f.service.read(f.source.id);
    expect(view.shared.pageSize).toEqual({ value: 20, origin: "source" });
    expect(view.shared.exclude).toEqual({ value: ["a", "b"], origin: "source" });
    expect(view.shared.token).toEqual({ origin: "source", secretSet: true });
    expect(JSON.stringify(view)).not.toContain("s3cret");
  });

  test("from a collector that predates the contract, says what the add form and member names can", async () => {
    const f = fixture({
      descriptor: descriptor({
        settings: undefined,
        params: [{ name: "vaultPath", label: "Vault path", type: "path", scope: "member" }],
        memberScopedParamNames: ["vaultPath", "cacheDir"],
      }),
    });
    const view = await f.service.read(f.source.id);
    expect(view.providerSettings).toBe("legacy");
    const provider = view.fields.filter((field) => field.owner === "source");
    expect(provider.map((field) => [field.name, field.change, field.scope])).toEqual([
      ["vaultPath", undefined, "member"],
      ["cacheDir", undefined, "member"],
    ]);
  });

  test("with no hosting device connected, shows what is stored as read-only text", async () => {
    const f = fixture({ online: () => false });
    const view = await f.service.read(f.source.id);
    expect(view.providerSettings).toBe("unavailable");
    expect(
      view.fields
        .filter((field) => field.owner === "source")
        .map((field) => [field.name, field.readOnly]),
    ).toEqual([
      ["pageSize", "unavailable"],
      ["workspace", "unavailable"],
      ["vaultPath", "unavailable"],
    ]);
    // Omnesis's own settings need no device: they stay editable.
    expect(view.fields.find((field) => field.name === "syncInterval")?.readOnly).toBeUndefined();
  });

  test("leaves out Omnesis settings that would do nothing for the source", async () => {
    const push = fixture({ descriptor: descriptor({ pushBased: true }) });
    const names = (await push.service.read(push.source.id)).fields.map((field) => field.name);
    expect(names).not.toContain("syncInterval");
    expect(names).not.toContain("maxAge");
    const previews = fixture({ descriptor: descriptor({ documentPreviews: true }) });
    const withPreviews = await previews.service.read(previews.source.id);
    expect(withPreviews.shared.documentPreviews).toEqual({ value: true, origin: "default" });
  });
});

describe("SourceSettingsService.change", () => {
  test("writes a shared source setting as text, keeping the others in its block", async () => {
    const f = fixture();
    const result = await f.service.change(f.source.id, { set: { exclude: ["drafts/*", "tmp"] } });
    expect(f.config().sources?.[f.source.id]?.params).toEqual({
      pageSize: "20",
      workspace: "north",
      exclude: "drafts/*\ntmp",
    });
    expect(result.resyncSuggested).toEqual(["exclude"]);
    expect(result.resyncStarted).toBe(false);
    expect(result.settings.shared.exclude).toEqual({
      value: ["drafts/*", "tmp"],
      origin: "source",
    });
  });

  test("first edit of a source whose settings are inherited carries the inherited ones along", async () => {
    const f = fixture({
      config: {
        sources: { [TYPE]: { params: { pageSize: "10", workspace: "north" } } },
      } as OmnesisConfig,
    });
    await f.service.change(f.source.id, { set: { pageSize: 30 } });
    expect(f.config().sources?.[f.source.id]?.params).toEqual({
      pageSize: "30",
      workspace: "north",
    });
    expect(f.config().sources?.[TYPE]?.params).toEqual({ pageSize: "10", workspace: "north" });
  });

  test("stores Omnesis's own settings typed, and unsetting one lets the broader value through", async () => {
    const f = fixture();
    await f.service.change(f.source.id, {
      set: { attachmentMaxSizeBytes: "1000", extractAttachments: "true", syncInterval: "1h" },
    });
    expect(f.config().sources?.[f.source.id]).toMatchObject({
      attachmentMaxSizeBytes: 1000,
      extractAttachments: true,
      syncInterval: "1h",
    });
    await f.service.change(f.source.id, { unset: ["syncInterval"] });
    expect(f.config().sources?.[f.source.id]).not.toHaveProperty("syncInterval");
  });

  test("an emptied value clears the source's own one instead of saving the default", async () => {
    const f = fixture();
    await f.service.change(f.source.id, {
      set: { attachmentMaxSizeBytes: "1000", syncInterval: "1h" },
    });
    await f.service.change(f.source.id, {
      set: { attachmentMaxSizeBytes: "", syncInterval: " " },
    });
    expect(f.config().sources?.[f.source.id]).not.toHaveProperty("syncInterval");
    expect(f.config().sources?.[f.source.id]).not.toHaveProperty("attachmentMaxSizeBytes");
    const required = await refusal(f.service.change(f.source.id, { set: { vaultPath: "" } }));
    expect(required.status).toBe(400);
  });

  test("unsetting a value the source inherits keeps it from inheriting it again", async () => {
    const f = fixture({
      config: { sources: { [TYPE]: { params: { pageSize: "20" } } } } as OmnesisConfig,
    });
    await f.service.change(f.source.id, { unset: ["pageSize"] });
    expect(f.config().sources?.[f.source.id]?.params).toEqual({});
  });

  test("a list is checked as it is stored, so an entry that would split is refused", async () => {
    const f = fixture();
    const err = await refusal(f.service.change(f.source.id, { set: { exclude: ["{a,b}/**"] } }));
    expect(err.status).toBe(400);
    expect(err.message).toContain("comma");
    await f.service.change(f.source.id, { set: { exclude: ["drafts/**", "tmp/**"] } });
    expect(f.config().sources?.[f.source.id]?.params).toMatchObject({
      exclude: "drafts/**\ntmp/**",
    });
  });

  test("one request changes one scope, and a device is named only for its own settings", async () => {
    const f = fixture();
    const mixed = await refusal(
      f.service.change(f.source.id, { set: { pageSize: "30", vaultPath: "/v2" } }),
    );
    expect(mixed.code).toBe("SETTINGS_SCOPES_MIXED");
    const device = await refusal(
      f.service.change(f.source.id, { deviceId: f.alpha.id, set: { pageSize: "30" } }),
    );
    expect(device.code).toBe("DEVICE_NOT_APPLICABLE");
    expect(f.configStore.update).not.toHaveBeenCalled();
  });

  test("values nothing connected describes are shown only as set", async () => {
    const f = fixture({
      descriptor: null,
      config: {
        sources: { [`${TYPE}:main`]: { params: { apiKey: "s3cret" } } },
      } as OmnesisConfig,
    });
    const view = await f.service.read(f.source.id);
    expect(view.providerSettings).toBe("unavailable");
    expect(view.shared.apiKey).toEqual({ origin: "source", secretSet: true });
    expect(JSON.stringify(view)).not.toContain("s3cret");
  });

  test("changes to one source run one at a time, each against the revision before it", async () => {
    const f = fixture();
    const { revision } = await f.service.read(f.source.id);
    const results = await Promise.allSettled([
      f.service.change(f.source.id, { revision, set: { pageSize: "30" } }),
      f.service.change(f.source.id, { revision, set: { pageSize: "40" } }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(f.config().sources?.[f.source.id]?.params).toMatchObject({ pageSize: "30" });
  });

  test("refuses a value its declaration rejects, naming the setting", async () => {
    const f = fixture();
    const err = await refusal(f.service.change(f.source.id, { set: { pageSize: 0 } }));
    expect(err.status).toBe(400);
    expect(err.message).toContain("pageSize");
    const interval = await refusal(
      f.service.change(f.source.id, { set: { syncInterval: "soon" } }),
    );
    expect(interval.status).toBe(400);
    expect(f.configStore.update).not.toHaveBeenCalled();
  });

  test("refuses a fixed setting, an unknown one and one of a kind it cannot check", async () => {
    const f = fixture();
    expect(
      (await refusal(f.service.change(f.source.id, { set: { workspace: "south" } }))).code,
    ).toBe("SETTING_FIXED");
    expect((await refusal(f.service.change(f.source.id, { set: { nope: 1 } }))).code).toBe(
      "UNKNOWN_SETTING",
    );
    expect((await refusal(f.service.change(f.source.id, { set: { colour: "red" } }))).code).toBe(
      "SETTING_NOT_EDITABLE",
    );
    expect(f.configStore.update).not.toHaveBeenCalled();
  });

  test("refuses unsetting a required setting", async () => {
    const f = fixture();
    const err = await refusal(f.service.change(f.source.id, { unset: ["vaultPath"] }));
    expect(err.status).toBe(400);
    expect(err.message).toContain("vaultPath");
  });

  test("checks a device's own value on that device and writes only its membership", async () => {
    const f = fixture({
      validate: (_name, value) =>
        value === "/missing"
          ? { valid: false, error: "Vault path does not exist: /missing" }
          : { valid: true },
    });
    const beta = f.addBeta();
    expect((await refusal(f.service.change(f.source.id, { set: { vaultPath: "/v2" } }))).code).toBe(
      "DEVICE_REQUIRED",
    );
    const bad = await refusal(
      f.service.change(f.source.id, { deviceId: beta.id, set: { vaultPath: "/missing" } }),
    );
    expect(bad.message).toContain("does not exist");
    await f.service.change(f.source.id, { deviceId: beta.id, set: { vaultPath: "/v2" } });
    expect(f.sendCommand).toHaveBeenLastCalledWith(
      beta.id,
      "source.validate-param",
      { descriptorId: TYPE, paramName: "vaultPath", value: "/v2" },
      expect.any(Number),
    );
    expect(getSourceMemberConfigOverride(f.db, f.source.id, beta.id)).toEqual({
      params: { vaultPath: "/v2" },
    });
    expect(getSourceMemberConfigOverride(f.db, f.source.id, f.alpha.id)).toEqual({
      params: { vaultPath: "/vaults/main" },
    });
    expect(f.configStore.update).not.toHaveBeenCalled();
  });

  test("saves Omnesis's own settings while the device is away, but not a value only it can check", async () => {
    const offline = fixture({ online: () => false });
    await offline.service.change(offline.source.id, { set: { syncInterval: "1h" } });
    expect(offline.config().sources?.[offline.source.id]?.syncInterval).toBe("1h");

    let betaId = "";
    const f = fixture({ online: (id) => id !== betaId });
    betaId = f.addBeta().id;
    const err = await refusal(
      f.service.change(f.source.id, { deviceId: betaId, set: { vaultPath: "/v3" } }),
    );
    expect(err.code).toBe("DEVICE_OFFLINE");
    expect(getSourceMemberConfigOverride(f.db, f.source.id, betaId as never)).toEqual({
      params: { vaultPath: "/b" },
    });
  });

  test("refuses a change made against settings that have changed since", async () => {
    const f = fixture();
    const { revision } = await f.service.read(f.source.id);
    await f.service.change(f.source.id, { revision, set: { pageSize: 30 } });
    const err = await refusal(f.service.change(f.source.id, { revision, set: { pageSize: 40 } }));
    expect(err.code).toBe("SETTINGS_CHANGED");
    expect(f.config().sources?.[f.source.id]?.params?.pageSize).toBe("30");
  });

  test("reads the source again in place only when asked", async () => {
    const f = fixture();
    const result = await f.service.change(f.source.id, { set: { exclude: ["x"] }, resync: true });
    expect(f.configStore.settled).toHaveBeenCalled();
    expect(f.resync).toHaveBeenCalledWith(f.source.id, undefined, "in-place");
    expect(result).toMatchObject({ resyncStarted: true, resyncSuggested: [] });
  });

  test("an unrelated value someone left wrong does not block an edit", async () => {
    const f = fixture();
    f.configStore.get = () =>
      ({
        sources: { [f.source.id]: { params: { pageSize: "-5", workspace: "north" } } },
      }) as unknown as OmnesisConfig;
    await expect(f.service.change(f.source.id, { set: { exclude: ["a"] } })).resolves.toBeDefined();
  });
});
