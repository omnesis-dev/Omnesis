// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  accountStateDir,
  buildProviderHost,
  buildSourceHost,
  pictureLending,
  sourceSavesPreviews,
} from "./source-host-builder.js";
import type { GatewayClient } from "@omnesis/source-sdk";
import type { KeptCopies, PictureDesk } from "./previews/picture-desk.js";

function tempConfigDir(): string {
  return mkdtempSync(join(tmpdir(), "omnesis-host-"));
}

const inputs = (configDir: string) => ({
  providerBaseId: "acme",
  accountId: "person@example.com",
  configDir,
});

describe("the account state directory", () => {
  it("is the layout that already exists on disk, so nothing has to move", () => {
    expect(
      accountStateDir({
        providerBaseId: "acme",
        accountId: "person@example.com",
        configDir: "/cfg",
      }),
    ).toBe(join("/cfg", "acme", "person@example.com"));
  });

  it("refuses a path-shaped account rather than escaping the config root", () => {
    // The account id is a directory name, so a traversal segment here would
    // redirect a credential read outside the provider's own tree.
    expect(() =>
      accountStateDir({ providerBaseId: "acme", accountId: "../../etc", configDir: "/cfg" }),
    ).toThrow();
  });

  it("refuses a path-shaped provider id too", () => {
    expect(() =>
      accountStateDir({ providerBaseId: "../acme", accountId: "local", configDir: "/cfg" }),
    ).toThrow();
  });
});

describe("what a source is lent for its pictures", () => {
  const copies = { pictureCopies: true };
  const previews = { documentPreviews: true };
  const off = { documentPreviews: false };
  const optIn = { pictureCopies: "opt-in" as const };
  const asked = { documentPreviews: true };
  it.each([
    ["copies, experiment on", copies, undefined, true, true, true],
    ["copies, experiment on, switched off by the owner", copies, off, true, false, true],
    ["copies, experiment off", copies, undefined, false, false, "if-kept"],
    ["previews, experiment off", previews, undefined, false, true, "if-kept"],
    ["copies left to the owner, not asked for", optIn, undefined, true, false, true],
    ["copies left to the owner, asked for", optIn, asked, true, true, true],
    ["copies left to the owner, experiment off", optIn, asked, false, false, "if-kept"],
    ["neither", {}, undefined, true, false, false],
  ] as const)("%s", (_, declared, config, on, declaresPreviews, declaresPictures) => {
    expect(pictureLending(declared, config, on)).toEqual({
      declaresPreviews,
      declaresPictures,
      keptCopies: { pictures: declaresPreviews, stills: false },
      includeVideoTypes: false,
    });
  });

  const mail = { pictureCopies: true, attachmentPreviews: true };
  const files = { attachmentPreviews: true };
  const wanted = { attachmentPreviews: true };
  it.each([
    ["mail, not asked for", mail, undefined, false, "if-kept", false, false],
    ["mail, turned off again", mail, { attachmentPreviews: false }, false, "if-kept", false, false],
    ["mail, asked for", mail, wanted, false, true, true, true],
    ["mail, not asked for, experiment on", mail, undefined, true, true, true, false],
    ["mail, asked for, experiment on", mail, wanted, true, true, true, true],
    ["mail, asked for, small copies refused", mail, { ...wanted, ...off }, true, true, false, true],
    ["files, not asked for", files, undefined, true, "if-kept", false, false],
    ["files, asked for", files, wanted, false, true, true, true],
    // Set for every source, it reaches only those that can save them.
    ["a source that makes its own previews", previews, wanted, false, "if-kept", true, false],
    ["a source without attachments", {}, wanted, false, false, false, false],
  ] as const)(
    "attachment previews: %s",
    (_, declared, config, on, declaresPictures, pictures, stills) => {
      expect(pictureLending(declared, config, on)).toMatchObject({
        declaresPictures,
        keptCopies: { pictures, stills },
        includeVideoTypes: stills,
      });
    },
  );
});

describe("what a source is lent", () => {
  it("reads retained bootstrap state when a paused source's active cursor was reset", async () => {
    const configDir = tempConfigDir();
    const cursor = { position: "fictional-retained-identities" };
    const getSyncState = vi.fn().mockResolvedValue(null);
    const getSourceBootstrapState = vi.fn().mockResolvedValue(cursor);
    try {
      const host = buildSourceHost({
        ...inputs(configDir),
        sourceId: "acme-mail:person@example.com",
        sourceType: "acme-mail",
        declaresAnalytics: false,
        gateway: { getSyncState, getSourceBootstrapState } as unknown as GatewayClient,
      });
      const read = await host.readSyncState!();
      expect(read).toEqual(cursor);
      expect(getSourceBootstrapState).toHaveBeenCalledExactlyOnceWith(
        "acme-mail:person@example.com",
      );
      expect(getSyncState).not.toHaveBeenCalled();
      read!.position = "mutated";
      expect(cursor.position).toBe("fictional-retained-identities");
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("reads only the bound source's state without allowing mutation of a shared snapshot", async () => {
    const configDir = tempConfigDir();
    const cursor = { position: "fictional-committed-page" };
    const getSyncState = vi.fn().mockResolvedValue({ cursor });
    try {
      const host = buildSourceHost({
        ...inputs(configDir),
        sourceId: "acme-mail:person@example.com",
        sourceType: "acme-mail",
        declaresAnalytics: false,
        gateway: { getSyncState } as unknown as GatewayClient,
      });
      const read = await host.readSyncState!();
      expect(read).toEqual(cursor);
      expect(getSyncState).toHaveBeenCalledExactlyOnceWith("acme-mail:person@example.com");
      read!.position = "mutated";
      expect(cursor.position).toBe("fictional-committed-page");
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("exposes a live vocabulary gate without giving a source the global config", () => {
    const configDir = tempConfigDir();
    try {
      let enabled = false;
      const host = buildSourceHost({
        ...inputs(configDir),
        sourceId: "acme-mail:person@example.com",
        sourceType: "acme-mail",
        declaresAnalytics: false,
        isTranscriptionVocabularyEnabled: () => enabled,
      });
      expect(host.isTranscriptionVocabularyEnabled?.()).toBe(false);
      enabled = true;
      expect(host.isTranscriptionVocabularyEnabled?.()).toBe(true);
      const legacy = buildSourceHost({
        ...inputs(configDir),
        sourceId: "acme-mail:person@example.com",
        sourceType: "acme-mail",
        declaresAnalytics: false,
      });
      expect(legacy.isTranscriptionVocabularyEnabled?.() ?? false).toBe(false);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("creates its state directory before handing it over, so a source can write immediately", () => {
    const configDir = tempConfigDir();
    try {
      const host = buildSourceHost({
        ...inputs(configDir),
        sourceId: "acme-mail:person@example.com",
        sourceType: "acme-mail",
        declaresAnalytics: false,
      });
      expect(host.stateDir).toBe(join(configDir, "acme", "person@example.com"));
      expect(existsSync(host.stateDir)).toBe(true);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("still instantiates when the directory cannot be created", () => {
    // A source that keeps no local store does not care, and one that does will
    // fail with its own specific message when it writes. Refusing here would
    // take down sources that never touch the directory.
    const dir = tempConfigDir();
    try {
      // A regular file where a directory belongs: mkdir fails immediately.
      const blocked = join(dir, "blocked");
      writeFileSync(blocked, "not a directory");
      const host = buildSourceHost({
        providerBaseId: "acme",
        accountId: "local",
        configDir: blocked,
        sourceId: "acme-mail:local",
        sourceType: "acme-mail",
        declaresAnalytics: false,
      });
      expect(host.stateDir).toContain("acme");
      expect(existsSync(host.stateDir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("has an injectable clock rather than reading the global one", () => {
    const host = buildProviderHost(inputs("/cfg"));
    const before = Date.now();
    expect(host.now().getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe("analytics scope", () => {
  function gatewaySpy() {
    const ingested: unknown[][] = [];
    const queried: unknown[][] = [];
    const gateway = {
      queryAnalytics: (...args: unknown[]) => {
        queried.push(args);
        return Promise.resolve({ columns: [], rows: [] });
      },
      ingestAnalyticsPage: (...args: unknown[]) => {
        ingested.push(args);
        return Promise.resolve({ ingested: 1 });
      },
    } as unknown as GatewayClient;
    return { gateway, ingested, queried };
  }

  it("is absent for a source that declares no tables", () => {
    const host = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-mail:local",
      sourceType: "acme-mail",
      gateway: gatewaySpy().gateway,
      declaresAnalytics: false,
    });
    // Handing a documents-only source a query facet would be the same
    // over-provisioning this change exists to remove, one scale down.
    expect(host.analytics).toBeUndefined();
  });

  it("is present for a source that declares tables, including an empty dynamic set", () => {
    // An empty array is a real declaration: the tables exist, their columns are
    // discovered at runtime.
    const host = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-rows:local",
      sourceType: "acme-rows",
      gateway: gatewaySpy().gateway,
      declaresAnalytics: true,
    });
    expect(host.analytics).toBeDefined();
  });

  it("offers a source no way to write, because writing is what a page is for", () => {
    const { gateway, ingested } = gatewaySpy();
    const host = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-rows:person@example.com",
      sourceType: "acme-rows",
      gateway,
      declaresAnalytics: true,
    });
    // A write from inside a source would skip the cursor that covers it, the
    // write epoch that fences it and the lease that authorises it. The client
    // underneath can still ingest — the point is that nothing a source holds
    // reaches that method.
    expect("ingest" in host.analytics!).toBe(false);
    expect(ingested).toEqual([]);
  });

  it("passes a query through with its limit", async () => {
    const { gateway, queried } = gatewaySpy();
    const host = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-rows:local",
      sourceType: "acme-rows",
      gateway,
      declaresAnalytics: true,
    });
    await host.analytics!.query("SELECT 1", { limit: 50 });
    // The source id rides along and is supplied here, not by the source: a
    // source hands over SQL and cannot say whose tables to read it against.
    expect(queried[0]).toEqual(["SELECT 1", 50, "acme-rows:local"]);
  });

  it("exposes nothing beyond the one analytics operation", () => {
    const host = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-rows:local",
      sourceType: "acme-rows",
      gateway: gatewaySpy().gateway,
      declaresAnalytics: true,
    });
    // The client this wraps can search every document and delete a whole
    // provider's. None of that reaches a source.
    expect(Object.keys(host.analytics!).sort()).toEqual(["query"]);
    expect((host as unknown as Record<string, unknown>).gateway).toBeUndefined();
    expect((host as unknown as Record<string, unknown>).config).toBeUndefined();
  });
});

describe("audio routing", () => {
  it("defaults to excluding audio types", () => {
    const host = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-mail:local",
      sourceType: "acme-mail",
      declaresAnalytics: false,
    });
    expect(host.includeAudioTypes).toBe(false);
  });

  it("is not offered to a provider context, which has no source to route for", () => {
    // Transcription and the audio allow-list are decided per source, so an
    // account-scoped host that carried them would be answering for whichever
    // of its sources happened to ask first.
    const host = buildProviderHost(inputs("/cfg")) as unknown as Record<string, unknown>;
    expect(host.includeAudioTypes).toBeUndefined();
    expect(host.transcribeAudio).toBeUndefined();
  });

  it("carries the routing the collector decided", () => {
    const transcribeAudio = vi.fn();
    const host = buildSourceHost({
      ...inputs("/cfg"),
      transcribeAudio,
      includeAudioTypes: false,
      sourceId: "acme-chat:local",
      sourceType: "acme-chat",
      declaresAnalytics: false,
    });
    // A conversational source transcribes inline and does not widen its
    // attachment allow-list; the two are mutually exclusive by construction.
    expect(host.transcribeAudio).toBe(transcribeAudio);
    expect(host.includeAudioTypes).toBe(false);
  });
});

describe("a provider context", () => {
  it("has no analytics access at all", () => {
    const host = buildProviderHost(inputs("/cfg"));
    expect((host as unknown as Record<string, unknown>).analytics).toBeUndefined();
  });

  it("shares the account directory with every source under it", () => {
    const provider = buildProviderHost(inputs("/cfg"));
    const source = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-mail:person@example.com",
      sourceType: "acme-mail",
      declaresAnalytics: false,
    });
    expect(source.stateDir).toBe(provider.stateDir);
  });
});

describe("document previews", () => {
  function outboxSpy() {
    const sinks: Array<{ sourceId: string; providerId: string }> = [];
    const outbox = {
      sinkFor: (source: { sourceId: string; providerId: string }) => {
        sinks.push(source);
        return { offer: () => Promise.resolve("deferred" as const) };
      },
    };
    return { outbox, sinks };
  }

  it("lends a sink, bound to the source, only to a source that declares previews", () => {
    const { outbox, sinks } = outboxSpy();
    const declared = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-photos:person@example.com",
      sourceType: "acme-photos",
      declaresAnalytics: false,
      providerId: "acme:person@example.com",
      previewOutbox: outbox,
      declaresPreviews: true,
    });
    expect(declared.previews).toBeDefined();
    expect(sinks).toEqual([
      { sourceId: "acme-photos:person@example.com", providerId: "acme:person@example.com" },
    ]);

    const undeclared = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-mail:person@example.com",
      sourceType: "acme-mail",
      declaresAnalytics: false,
      previewOutbox: outbox,
      declaresPreviews: false,
    });
    expect(undeclared.previews).toBeUndefined();
    expect(sinks).toHaveLength(1);
  });

  it("lends pictures while they are declared, and a renderer only while copies are saved", () => {
    const desks: Array<{ sourceId: string; saving: KeptCopies; ledgerPath: string }> = [];
    const pictures = { consider: () => Promise.resolve(false), isDescribed: () => false };
    const renderPicture = () => Promise.resolve(null);
    const outbox = {
      ...outboxSpy().outbox,
      picturesFor: (source: { sourceId: string; saving: KeptCopies; ledgerPath: string }) => {
        desks.push(source);
        return pictures as unknown as PictureDesk;
      },
      renderPicture,
    };
    const host = (declaresPreviews: boolean, declaresPictures: boolean | "if-kept") =>
      buildSourceHost({
        ...inputs("/cfg"),
        sourceId: "acme-mail:person@example.com",
        sourceType: "acme-mail",
        declaresAnalytics: false,
        previewOutbox: outbox,
        declaresPreviews,
        declaresPictures,
      });

    const saving = host(true, true);
    expect(saving.pictures).toBe(pictures);
    expect(saving.renderPicture).toBe(renderPicture);

    // Switched off by the owner: still told which pictures have a document.
    const switchedOff = host(false, true);
    expect(switchedOff.pictures).toBe(pictures);
    expect(switchedOff.renderPicture).toBeUndefined();
    expect(switchedOff.previews).toBeUndefined();
    expect(desks.map((desk) => desk.saving)).toEqual([
      { pictures: true, stills: false },
      { pictures: false, stills: false },
    ]);
    expect(desks[0]!.ledgerPath).toBe(
      join("/cfg", "acme", "person@example.com", "pictures-acme-mail.db"),
    );

    // Without Image Understanding a source makes its own previews by itself.
    expect(host(true, "if-kept").renderPicture).toBeUndefined();

    const undeclared = host(false, false);
    expect(undeclared.pictures).toBeUndefined();
    expect(undeclared.renderPicture).toBeUndefined();
    expect(desks).toHaveLength(2);
  });

  it("are saved by a declaring source unless its settings switch them off", () => {
    expect(sourceSavesPreviews(true, undefined)).toBe(true);
    expect(sourceSavesPreviews(true, {})).toBe(true);
    expect(sourceSavesPreviews(true, { documentPreviews: true })).toBe(true);
    expect(sourceSavesPreviews(true, { documentPreviews: false })).toBe(false);
    expect(sourceSavesPreviews(false, { documentPreviews: true })).toBe(false);
    expect(sourceSavesPreviews(undefined, undefined)).toBe(false);
  });

  it("is absent without an outbox, and never offered to a provider context", () => {
    const host = buildSourceHost({
      ...inputs("/cfg"),
      sourceId: "acme-photos:person@example.com",
      sourceType: "acme-photos",
      declaresAnalytics: false,
      declaresPreviews: true,
    });
    expect(host.previews).toBeUndefined();
    const provider = buildProviderHost(inputs("/cfg"));
    expect((provider as unknown as Record<string, unknown>).previews).toBeUndefined();
  });
});

describe("known document ID presence", () => {
  it("binds provider/source, exposes only requested IDs and bounds each query", async () => {
    const configDir = tempConfigDir();
    try {
      const checkExistingExternalIds = vi.fn(async () => ["canonical", "unrequested"]);
      const host = buildSourceHost({
        ...inputs(configDir),
        sourceId: "acme-mail:person@example.com",
        sourceType: "acme-mail",
        providerId: "acme:person@example.com",
        declaresAnalytics: false,
        gateway: { checkExistingExternalIds } as unknown as GatewayClient,
      });
      expect(await host.checkExistingExternalIds!(["canonical", "canonical", "missing"])).toEqual([
        "canonical",
      ]);
      expect(checkExistingExternalIds).toHaveBeenCalledWith(
        "acme:person@example.com",
        "acme-mail:person@example.com",
        ["canonical", "missing"],
      );
      expect(await host.checkExistingExternalIds!([])).toEqual([]);
      await expect(
        host.checkExistingExternalIds!(Array.from({ length: 501 }, (_, i) => `id-${i}`)),
      ).rejects.toThrow("500");
      expect(checkExistingExternalIds).toHaveBeenCalledOnce();
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});

it("version proof is source-bound, bounded and keeps an immutable import policy", async () => {
  const configDir = tempConfigDir();
  try {
    const policy = { maxAge: "1d" };
    const checkExistingDocumentVersions = vi.fn(async (): Promise<string[] | undefined> => [
      "canonical",
      "unrequested",
    ]);
    const host = buildSourceHost({
      ...inputs(configDir),
      sourceId: "acme-mail:person@example.com",
      sourceType: "acme-mail",
      declaresAnalytics: false,
      importPolicy: policy,
      gateway: { checkExistingDocumentVersions } as unknown as GatewayClient,
    });
    policy.maxAge = "2d";
    expect(host.importPolicy).toEqual({ maxAge: "1d" });
    expect(Object.isFrozen(host.importPolicy)).toBe(true);
    const version = { externalId: "canonical", contentHash: "expected-version" };
    expect(await host.checkExistingDocumentVersions!([version, version])).toEqual(["canonical"]);
    expect(checkExistingDocumentVersions).toHaveBeenCalledWith(
      "acme:person@example.com",
      "acme-mail:person@example.com",
      [version],
    );
    checkExistingDocumentVersions.mockResolvedValueOnce(undefined);
    expect(await host.checkExistingDocumentVersions!([version])).toBeUndefined();
    await expect(
      host.checkExistingDocumentVersions!([
        version,
        { ...version, contentHash: "another-version" },
      ]),
    ).rejects.toThrow("Conflicting");
    await expect(
      host.checkExistingDocumentVersions!(Array.from({ length: 501 }, () => version)),
    ).rejects.toThrow("500");
    expect(checkExistingDocumentVersions).toHaveBeenCalledTimes(2);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});
