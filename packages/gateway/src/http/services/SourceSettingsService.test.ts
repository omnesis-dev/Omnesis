// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
import { AccountId, DEVICE_HOSTED_SOURCE_TYPES, SourceType } from "@omnesis/types";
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
    /** What the source's owner reported when it was last connected. */
    reported?: SerializedDescriptor;
    /** What a collector not hosting the source reported for its type. */
    reportedElsewhere?: SerializedDescriptor;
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
  const reports = () => {
    const out = new Map<DeviceId, readonly Readonly<Record<string, unknown>>[]>();
    if (opts.reported) out.set(alpha.id, [opts.reported] as never);
    if (opts.reportedElsewhere) out.set("elsewhere" as DeviceId, [opts.reportedElsewhere] as never);
    return out;
  };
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
      lastReported: (deviceId: DeviceId) => reports().get(deviceId) ?? null,
      allLastReported: () => reports(),
    },
    wsServer: {
      isConnected: (id: DeviceId) => online(id),
      waitForReturn: async (id: DeviceId) => online(id),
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
    // Which settings are a device's own is the source's stored contract:
    // its values were put where that contract said, whatever a collector
    // declares now.
    expect(provider.map((field) => [field.name, field.change, field.scope])).toEqual([
      ["vaultPath", undefined, "member"],
      ["cacheDir", undefined, undefined],
    ]);
  });

  test("with its host offline, describes the source as the host last reported it", async () => {
    const f = fixture({ online: () => false, reported: descriptor({ readsAttachments: false }) });
    const view = await f.service.read(f.source.id);
    expect(view.providerSettings).toBe("unavailable");
    // Its declared settings, labelled, but not changeable until it is back.
    expect(
      view.fields
        .filter((field) => field.owner === "source")
        .map((field) => [field.name, field.label, field.readOnly]),
    ).toEqual([
      ["vaultPath", "Vault path", "unavailable"],
      ["exclude", "Exclude", "unavailable"],
      ["pageSize", "Page size", "unavailable"],
      ["workspace", "Workspace", "fixed"],
      ["token", "Token", "unavailable"],
      ["colour", "Colour", "unknown-kind"],
    ]);
    // Omnesis's own settings need no device: the ones that apply stay
    // editable, and the ones that do not stay out.
    const omnesis = view.fields.filter((field) => field.owner === "omnesis");
    expect(omnesis.map((field) => [field.name, field.readOnly])).toEqual([
      ["syncInterval", undefined],
      ["maxAge", undefined],
    ]);
  });

  test("with nothing that ever described it, shows what is stored and changes nothing", async () => {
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
    // Which of Omnesis's settings do anything for it cannot be told yet.
    for (const field of view.fields.filter((field) => field.owner === "omnesis")) {
      expect(field.readOnly).toBe("unavailable");
    }
    const err = await refusal(f.service.change(f.source.id, { set: { syncInterval: "1h" } }));
    expect(err.code).toBe("SOURCE_SETTINGS_UNAVAILABLE");
    expect(f.configStore.update).not.toHaveBeenCalled();
  });

  test("leaves out Omnesis settings that would do nothing for the source", async () => {
    const push = fixture({ descriptor: descriptor({ pushBased: true }) });
    const names = (await push.service.read(push.source.id)).fields.map((field) => field.name);
    expect(names).not.toContain("syncInterval");
    // The gateway still ages out what is pushed to it.
    expect(names).toContain("maxAge");
    expect(names).not.toContain("extractAttachments");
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
    const offline = fixture({ online: () => false, reported: descriptor() });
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

/**
 * A gateway with one source hosted by a device of any kind, and a service
 * over it, for the cases the main fixture's replicated collector source does
 * not reach.
 */
function hostedBy(opts: {
  kind: "collector" | "ios" | "android" | "browser";
  type: string;
  multiDeviceMode?: "exclusive" | "replicated" | "partitioned";
  memberScopedParams?: string[];
  sourceParams?: Record<string, string>;
  memberParams?: Record<string, string>;
  descriptor?: SerializedDescriptor | null;
  online?: (deviceId: string) => boolean;
  resync?: () => Promise<unknown>;
  config?: OmnesisConfig;
}) {
  const db = createDatabase(":memory:");
  databases.push(db);
  const host = createDevice(db, {
    name: "host",
    kind: opts.kind,
    capabilities: opts.memberScopedParams
      ? { memberScopedParams: { [opts.type]: opts.memberScopedParams } }
      : {},
  });
  const source = createSource(db, {
    type: SourceType(opts.type),
    accountId: AccountId("main"),
    deviceId: host.id,
    multiDeviceMode: opts.multiDeviceMode ?? "exclusive",
    ...(opts.memberScopedParams ? { memberScopedParams: opts.memberScopedParams } : {}),
    ...(opts.memberParams ? { memberConfigOverride: { params: opts.memberParams } } : {}),
    config: opts.sourceParams ? { params: opts.sourceParams } : {},
  });
  let config =
    opts.config ??
    ({
      sources: opts.sourceParams ? { [source.id]: { params: opts.sourceParams } } : {},
    } as OmnesisConfig);
  const descriptorsFor = vi.fn(async () =>
    opts.descriptor ? ([opts.descriptor] as unknown as Readonly<Record<string, unknown>>[]) : [],
  );
  const resync = vi.fn(
    opts.resync ??
      (async () => ({ deviceIds: [host.id], restarting: [], skipped: [], disabled: [] }) as never),
  );
  const service = new SourceSettingsService({
    db,
    configStore: {
      get: () => config,
      update: vi.fn(async (transform: (current: OmnesisConfig) => unknown) => {
        config = transform(config) as OmnesisConfig;
        return { ok: true as const, version: 2, changedPaths: [], config };
      }),
      settled: vi.fn(async () => {}),
    } as unknown as SourceSettingsServiceDeps["configStore"],
    sourceService: {
      updateMemberConfig: vi.fn(async () => source),
      resync,
    } as unknown as SourceSettingsServiceDeps["sourceService"],
    collectorDescriptors: {
      descriptorsFor,
      lastReported: () => null,
      allLastReported: () => new Map(),
    },
    wsServer: {
      isConnected: (id: DeviceId) => (opts.online ?? (() => true))(id),
      waitForReturn: async (id: DeviceId) => (opts.online ?? (() => true))(id),
      sendCommand: vi.fn(async () => ({ valid: true })) as never,
    },
  });
  return { db, host, source, service, config: () => config, descriptorsFor, resync };
}

const omnesisNames = (view: { fields: Array<{ name: string; owner: string }> }) =>
  view.fields.filter((field) => field.owner === "omnesis").map((field) => field.name);

describe("which settings a source is offered", () => {
  test.each(["ios", "android"] as const)(
    "a source a phone (%s) pushes offers only the age limit, and its phone is never asked to describe it",
    async (kind) => {
      const f = hostedBy({ kind, type: "motion-log" });
      const view = await f.service.read(f.source.id);
      expect(view.providerSettings).toBe("declared");
      expect(view.fields.filter((field) => field.owner === "source")).toEqual([]);
      expect(omnesisNames(view)).toEqual(["maxAge"]);
      expect(view.fields.every((field) => field.readOnly === undefined)).toBe(true);
      expect(f.descriptorsFor).not.toHaveBeenCalled();
      expect(f.service.hasSettings(f.source)).toBe(true);
      const err = await refusal(f.service.change(f.source.id, { set: { syncInterval: "1h" } }));
      expect(err.code).toBe("UNKNOWN_SETTING");
    },
  );

  test.each(
    (["ios", "android"] as const).flatMap((kind) =>
      DEVICE_HOSTED_SOURCE_TYPES[kind].map((type) => [String(type), kind] as const),
    ),
  )("%s, pushed by its %s phone, offers only the age limit", async (type, kind) => {
    const f = hostedBy({ kind, type });
    expect(omnesisNames(await f.service.read(f.source.id))).toEqual(["maxAge"]);
  });

  test("the gateway's own web source has no sync interval", async () => {
    const f = hostedBy({ kind: "browser", type: "web" });
    const view = await f.service.read(f.source.id);
    expect(omnesisNames(view)).not.toContain("syncInterval");
    expect(omnesisNames(view)).toContain("maxAge");
    expect(omnesisNames(view)).not.toContain("extractAttachments");
  });

  test("an agent's transcripts, filed under a collector, offer their age limit to change", async () => {
    for (const type of ["openclaw", "hermes"]) {
      // No collector describes them, yet nothing waits for one to connect.
      const f = hostedBy({ kind: "collector", type, descriptor: null });
      const view = await f.service.read(f.source.id);
      expect(view.providerSettings).toBe("declared");
      expect(view.fields.map((field) => [field.name, field.readOnly])).toEqual([
        ["maxAge", undefined],
      ]);
      await f.service.change(f.source.id, { set: { maxAge: "90d" } });
      expect(f.config().sources?.[f.source.id]?.maxAge).toBe("90d");
    }
  });

  test("a source pushed to a collector whose items an age limit never skips has none", async () => {
    const f = hostedBy({
      kind: "collector",
      type: "card-file",
      descriptor: descriptor({
        id: "card-file",
        pushBased: true,
        maxAgeApplies: false,
        readsAttachments: false,
        settings: [],
      }),
    });
    const view = await f.service.read(f.source.id);
    expect(view.fields).toEqual([]);
  });

  test("a source's own interval is shown as what applies when none is set", async () => {
    const f = hostedBy({
      kind: "collector",
      type: "ledger",
      descriptor: descriptor({ id: "ledger", defaultSyncInterval: "12h", settings: [] }),
    });
    const view = await f.service.read(f.source.id);
    expect(view.shared.syncInterval).toEqual({ value: "12h", origin: "default" });
  });

  test("a source's own interval outranks the all-sources interval, below its type's and its own", async () => {
    const ledger = descriptor({ id: "ledger", defaultSyncInterval: "12h", settings: [] });
    const global = hostedBy({
      kind: "collector",
      type: "ledger",
      descriptor: ledger,
      config: { sources: { default: { syncInterval: "5m" } } } as OmnesisConfig,
    });
    expect((await global.service.read(global.source.id)).shared.syncInterval).toEqual({
      value: "12h",
      origin: "default",
    });
    const typed = hostedBy({
      kind: "collector",
      type: "ledger",
      descriptor: ledger,
      config: {
        sources: { default: { syncInterval: "5m" }, ledger: { syncInterval: "1h" } },
      } as OmnesisConfig,
    });
    expect((await typed.service.read(typed.source.id)).shared.syncInterval).toEqual({
      value: "1h",
      origin: "type",
    });
  });

  test("with no interval set anywhere, the built-in one is what applies", async () => {
    const f = hostedBy({
      kind: "collector",
      type: "ledger",
      descriptor: descriptor({ id: "ledger", settings: [] }),
    });
    expect((await f.service.read(f.source.id)).shared.syncInterval).toEqual({
      value: "5m",
      origin: "default",
    });
  });

  test("without an own interval, the all-sources interval applies", async () => {
    const f = hostedBy({
      kind: "collector",
      type: "ledger",
      descriptor: descriptor({ id: "ledger", settings: [] }),
      config: { sources: { default: { syncInterval: "5m" } } } as OmnesisConfig,
    });
    expect((await f.service.read(f.source.id)).shared.syncInterval).toEqual({
      value: "5m",
      origin: "all-sources",
    });
  });
});

describe("resync after a settings change", () => {
  test("a change spanning shared and device settings resyncs the whole source in a final request", async () => {
    const f = fixture();
    const beta = f.addBeta();
    await f.service.change(f.source.id, { set: { exclude: ["x"] } });
    await f.service.change(f.source.id, { deviceId: beta.id, set: { vaultPath: "/b2" } });
    const result = await f.service.change(f.source.id, { resync: true });
    expect(f.resync).toHaveBeenCalledTimes(1);
    expect(f.resync).toHaveBeenCalledWith(f.source.id, undefined, "in-place");
    expect(result.resyncStarted).toBe(true);
  });

  test("a change to one device's own settings reads that device's copy again", async () => {
    const f = fixture();
    const beta = f.addBeta();
    await f.service.change(f.source.id, {
      deviceId: beta.id,
      set: { vaultPath: "/b2" },
      resync: true,
    });
    expect(f.resync).toHaveBeenCalledWith(f.source.id, beta.id, "in-place");
  });

  test("on a source whose devices share one sync position, a device's change resyncs the source", async () => {
    const f = hostedBy({
      kind: "collector",
      type: "notes-dir",
      memberScopedParams: ["folder"],
      memberParams: { folder: "/notes" },
      descriptor: descriptor({
        id: "notes-dir",
        multiDeviceMode: "exclusive",
        settings: [
          { name: "folder", kind: "path", label: "Folder", scope: "member", change: "resync" },
        ],
      }),
    });
    await f.service.change(f.source.id, { set: { folder: "/notes2" }, resync: true });
    expect(f.resync).toHaveBeenCalledWith(f.source.id, undefined, "in-place");
  });

  test("a refused resync is reported beside the saved values, not as a failed change", async () => {
    const f = hostedBy({
      kind: "collector",
      type: "drop-box",
      descriptor: descriptor({ id: "drop-box", settings: [] }),
      resync: async () => {
        throw new HttpError(409, "RESYNC_PUSH_ONLY", "drop-box:main only receives pushed data");
      },
    });
    const result = await f.service.change(f.source.id, { set: { maxAge: "1y" }, resync: true });
    expect(f.config().sources?.[f.source.id]?.maxAge).toBe("1y");
    expect(result).toMatchObject({
      resyncStarted: false,
      resyncSuggested: ["maxAge"],
      resyncRefused: { code: "RESYNC_PUSH_ONLY" },
    });
  });

  test("a resync that fails unexpectedly is reported beside the saved values", async () => {
    const f = hostedBy({
      kind: "collector",
      type: "drop-box",
      descriptor: descriptor({ id: "drop-box", settings: [] }),
      resync: async () => {
        throw new Error("socket closed");
      },
    });
    const result = await f.service.change(f.source.id, { set: { maxAge: "1y" }, resync: true });
    expect(f.config().sources?.[f.source.id]?.maxAge).toBe("1y");
    expect(result).toMatchObject({
      resyncStarted: false,
      resyncRefused: { code: "RESYNC_FAILED" },
    });
  });

  test("with no host online to start it, the resync waits for one", async () => {
    const f = hostedBy({
      kind: "collector",
      type: "ledger",
      descriptor: descriptor({ id: "ledger", settings: [] }),
      resync: async () => ({ deviceIds: [], restarting: [], skipped: [], disabled: [] }),
    });
    const result = await f.service.change(f.source.id, { set: { maxAge: "1y" }, resync: true });
    expect(result).toMatchObject({
      resyncStarted: false,
      resyncPending: true,
      resyncSuggested: [],
    });
  });
});

describe("a source created before its devices' own settings were recorded apart", () => {
  test("a shared edit keeps the folder its host reads", async () => {
    const f = hostedBy({
      kind: "collector",
      type: "vault-synth",
      sourceParams: { vaultPath: "/vaults/main", pageSize: "20" },
      descriptor: descriptor(),
    });
    await f.service.change(f.source.id, { set: { pageSize: "30" } });
    expect(f.config().sources?.[f.source.id]?.params).toEqual({
      vaultPath: "/vaults/main",
      pageSize: "30",
    });
  });
});

describe("a value only a device can check", () => {
  test("a shared one is put to another host while the owner is offline", async () => {
    const sharedChecked: SettingSpec[] = [
      { name: "server", kind: "string", label: "Server", change: "next-sync", hostCheck: true },
    ];
    const g = fixture({
      online: (id) => id !== g.alpha.id,
      descriptor: descriptor({ settings: sharedChecked }),
    });
    const beta = g.addBeta();
    await g.service.change(g.source.id, { set: { server: "mail.example.com" } });
    expect(g.sendCommand).toHaveBeenCalledWith(
      beta.id,
      "source.validate-param",
      expect.objectContaining({ paramName: "server" }),
      expect.any(Number),
    );
  });
});
