// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import { addRestoreMaildirSource } from "./desktop-restore-fixture.js";
import { waitForCondition } from "./multi-collector-harness.js";
import type { DesktopRuntimeFixture, FixtureInteraction } from "./desktop-runtime-fixture.js";

const desktopModule = (name: string) =>
  new URL(`../../../cli/src/desktop/${name}.ts`, import.meta.url).href;
const gatewayModule = (name: string) =>
  new URL(`../../../gateway/src/${name}.ts`, import.meta.url).href;
const chatId = "held_update_history";
const chatMarker = "Invented chat retained across the held update.";

interface FixtureRuntime {
  epoch: string;
  node: string;
  directory: string;
  bytes: number;
}
interface HeldRuntimePair {
  previous: FixtureRuntime;
  candidate: FixtureRuntime;
  metadata: { productVersion: string; [key: string]: unknown };
}

/** Real executable paths and inert metadata; native signature assessment remains a substituted OS boundary. */
async function prepareRuntimes(fixture: DesktopRuntimeFixture): Promise<HeldRuntimePair> {
  const metadata = JSON.parse(
    await fixture.script(`
      const {GATEWAY_COMPAT}=await import(${JSON.stringify(gatewayModule("compat"))});
      process.stdout.write(JSON.stringify({format:1,bundleIdentifier:'dev.omnesis.desktop',
        productVersion:GATEWAY_COMPAT.productVersion,architecture:process.arch,compat:GATEWAY_COMPAT}));
    `),
  ) as HeldRuntimePair["metadata"];
  const runtime = async (kind: "previous" | "candidate"): Promise<FixtureRuntime> => {
    const manifest = JSON.stringify({ owner: "held-update-fixture", kind, metadata });
    const epoch = createHash("sha256").update(manifest).digest("hex");
    const directory = join(fixture.root, "owned-runtime", epoch);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const node = join(directory, "node");
    await copyFile(process.execPath, node, constants.COPYFILE_EXCL);
    await chmod(node, 0o700);
    await writeFile(join(directory, "fixture-runtime.json"), manifest, { mode: 0o600, flag: "wx" });
    const update = JSON.stringify(metadata);
    await writeFile(join(directory, "desktop-update.json"), update, { mode: 0o600, flag: "wx" });
    return {
      epoch,
      directory,
      node,
      bytes: (await lstat(node)).size + Buffer.byteLength(manifest) + Buffer.byteLength(update),
    };
  };
  return { previous: await runtime("previous"), candidate: await runtime("candidate"), metadata };
}

/** Only native EX authorization is substituted; stopping, ownership leases, copying and verification stay real. */
async function installUpdateBridge(fixture: DesktopRuntimeFixture): Promise<void> {
  const entry = join(fixture.root, "held-update-bridge.mjs");
  await writeFile(
    entry,
    `
      const {initializeDesktopEnvironment}=await import(${JSON.stringify(desktopModule("environment"))});
      const profile=initializeDesktopEnvironment();
      const expected=${JSON.stringify(fixture.profile)};
      if(profile.configDir!==expected.configDir||profile.instance!==expected.instance||profile.secretService!==expected.secretService)
        throw new Error('The held-update fixture scope changed');
      process.argv.splice(2,process.argv.length-2,'desktop','bridge');
      await import(${JSON.stringify(new URL("../../../cli/src/load-env.ts", import.meta.url).href)});
      const {DesktopCoordinator}=await import(${JSON.stringify(desktopModule("coordinator"))});
      const {runDesktopProtocol}=await import(${JSON.stringify(desktopModule("protocol"))});
      const {finishDesktopUpdateSnapshot,finishDesktopUpdateRollback}=await import(${JSON.stringify(desktopModule("update-data-operation"))});
      const {readDesktopUpdateState}=await import(${JSON.stringify(desktopModule("update-state"))});
      const coordinator=new DesktopCoordinator(profile,{
        relayUrl:()=>${JSON.stringify(fixture.relayUrl)},
        updateDataOperation:async(actual,id,purpose,signal)=>{
          if(actual.configDir!==profile.configDir||actual.instance!==profile.instance||actual.secretService!==profile.secretService)
            throw new Error('The fixture data operation selected another library');
          const state=await readDesktopUpdateState(actual);
          if(!state||state.operationId!==id)throw new Error('The fixture data operation selected another update');
          const finish=purpose==='update-snapshot'?finishDesktopUpdateSnapshot:finishDesktopUpdateRollback;
          return finish(actual,id,signal,{authorize:(scope,action,operationId)=>{
            if(scope.configDir!==profile.configDir||scope.instance!==profile.instance||scope.secretService!==profile.secretService||action!==purpose||operationId!==id)
              throw new Error('The fixture native EX authority changed');
          }});
        },
      });
      const controller=new AbortController();
      const abort=()=>controller.abort();
      process.once('SIGINT',abort);process.once('SIGTERM',abort);
      try{await runDesktopProtocol({input:process.stdin,output:process.stdout,signal:controller.signal,
        handle:(request,context)=>coordinator.handle(request,context)});}
      finally{process.off('SIGINT',abort);process.off('SIGTERM',abort);await coordinator.close();}
    `,
    { mode: 0o600, flag: "wx" },
  );
  await fixture.useOwnedBridgeEntry(entry);
}

async function seedChat(fixture: DesktopRuntimeFixture): Promise<void> {
  await fixture.script(`
    const {join}=await import('node:path');
    const {FsConversationStore}=await import(${JSON.stringify(gatewayModule("agent/conversation-store"))});
    const history=new FsConversationStore(join(profile.configDir,'conversations'),undefined,undefined,
      {configDir:profile.configDir,service:profile.secretService,backend:'macos-keychain'});
    try{await history.save({id:${JSON.stringify(chatId)},callerId:'invented-caller',backend:'invented-backend',model:'invented-model',
      title:'Fictional held-update chat',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',pinned:false,
      messages:[{role:'user',parts:[{kind:'text',text:${JSON.stringify(chatMarker)}}]}]});}
    finally{await history.close();}
  `);
}

interface StoppedLibrary {
  root: { device: string; inode: string };
  keyDigest: string;
  cursors: Array<{ source_id: string; device_id: string; cursor: string; last_synced_at: string }>;
  schema: number;
}
async function stoppedLibrary(
  fixture: DesktopRuntimeFixture,
  sourceId: string,
): Promise<StoppedLibrary> {
  return JSON.parse(
    await fixture.script(`
      const {join}=await import('node:path');
      const {createHash}=await import('node:crypto');
      const {readStorageKey,readInstallRootKey}=await import('@omnesis/core');
      const {desktopRootIdentity}=await import(${JSON.stringify(desktopModule("retirement"))});
      const {openEncryptedSqlite}=await import(${JSON.stringify(gatewayModule("sqlite-encryption"))});
      const options={configDir:profile.configDir,service:profile.secretService,backend:'macos-keychain'};
      const key=await readStorageKey('main-db',options),rootKey=await readInstallRootKey(options);
      if(!key||!rootKey)throw new Error('The existing fixture library key is unavailable');
      const db=openEncryptedSqlite(join(profile.configDir,'omnesis.db'),{readonly:true,fileMustExist:true,key,migratePlaintext:false});
      try{process.stdout.write(JSON.stringify({root:await desktopRootIdentity(profile),
        keyDigest:createHash('sha256').update(rootKey).digest('hex'),schema:db.pragma('user_version',{simple:true}),
        cursors:db.prepare('SELECT source_id,device_id,cursor,last_synced_at FROM sync_state WHERE source_id=? ORDER BY device_id').all(${JSON.stringify(sourceId)})}));}
      finally{db.close();key.fill(0);}
    `),
  ) as StoppedLibrary;
}

async function updateState(fixture: DesktopRuntimeFixture) {
  return JSON.parse(
    await fixture.script(`
      const {readDesktopUpdateState}=await import(${JSON.stringify(desktopModule("update-state"))});
      process.stdout.write(JSON.stringify(await readDesktopUpdateState(profile)));
    `),
  ) as {
    operationId: string;
    phase: string;
    oldEpoch: string;
    candidateEpoch: string;
    backup: { manifestSha256: string; bytes: number } | null;
  } | null;
}

/** A normal-sized exported archive costs metadata only; its bytes must never enter the recovery copy. */
async function excludedExport(fixture: DesktopRuntimeFixture): Promise<() => Promise<void>> {
  const filesystem = await statfs(fixture.profile.configDir, { bigint: true });
  const sparseFilesystems = new Set([0xef53n, 0x58465342n, 0x9123683en, 0x1021994n, 0x794c7630n]);
  const bytes = 256 * 1024 ** 2;
  if (
    !sparseFilesystems.has(filesystem.type) ||
    filesystem.bsize <= 0n ||
    filesystem.bavail * filesystem.bsize < 64n * 1024n ** 2n
  )
    throw new Error(
      "The held-update fixture requires a local sparse filesystem with free headroom",
    );
  const directory = join(fixture.profile.configDir, "exports");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "held-update-fixture.bin");
  const file = await open(path, "wx", 0o600);
  try {
    try {
      await file.truncate(bytes);
      const info = await file.stat({ bigint: true });
      if (info.size !== BigInt(bytes) || info.blocks * 512n > 64n * 1024n)
        throw new Error("The held-update export fixture allocated unexpected disk space");
    } finally {
      await file.close();
    }
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
  return async () => {
    await rm(path, { force: true });
  };
}

/** One real portable update; the linked-account container supplies the separate complete-ready proof. */
export async function proveHeldDesktopUpdate(
  fixture: DesktopRuntimeFixture,
  options: { linkedReady: boolean; sourceId?: string },
): Promise<void> {
  expect(await fixture.command("stop")).toMatchObject({ phase: "waiting" });
  const runtimes = await prepareRuntimes(fixture);
  await fixture.useOwnedNodeExecutable(runtimes.previous.node);
  expect(await fixture.command("connect")).toMatchObject({
    phase: options.linkedReady ? "ready" : "accountRequired",
    encrypted: true,
  });
  const sourceId = options.sourceId ?? (await addRestoreMaildirSource(fixture));
  const identity = await fixture.request("/whoami");
  const search = "/documents/search?q=Invented%20mail%20content&limit=20";
  const documents = (await fixture.request(search)) as {
    results: Array<{ id: string; source_id: string }>;
  };
  const documentIds = documents.results
    .filter((row) => row.source_id === sourceId)
    .map((row) => row.id)
    .sort();
  expect(documentIds.length).toBeGreaterThan(0);
  expect(await fixture.command("stop")).toMatchObject({ phase: "waiting" });
  await seedChat(fixture);
  const before = await stoppedLibrary(fixture, sourceId);
  expect(before.cursors.length).toBeGreaterThan(0);
  expect(
    before.cursors.some((row) => row.cursor.includes('"generation"') && row.last_synced_at),
  ).toBe(true);
  await fixture.useOwnedNodeExecutable(runtimes.candidate.node);
  expect(await fixture.command("connect")).toMatchObject({ phase: "waiting", pending: "update" });
  await expect(fixture.request("/health")).rejects.toThrow();
  const inventory = JSON.parse(
    await fixture.script(`
    const {measureDesktopUpdateSnapshot}=await import(${JSON.stringify(desktopModule("update-snapshot"))});
    process.stdout.write(JSON.stringify(await measureDesktopUpdateSnapshot(profile,new AbortController().signal)));
  `),
  ) as { bytes: number; entries: number };
  const removeExport = await excludedExport(fixture);
  try {
    // This stable production call is deliberately first: old code fails on the absent gateway,
    // before the test can reach a command introduced by the one-click implementation.
    const observation = await fixture
      .script(
        `
    const {observeDesktopUpdate}=await import(${JSON.stringify(desktopModule("update-observation"))});
    process.stdout.write(JSON.stringify(await observeDesktopUpdate(profile,${JSON.stringify(runtimes.metadata)},new AbortController().signal)));
  `,
      )
      .catch((cause: unknown) => {
        const stderr =
          typeof cause === "object" &&
          cause !== null &&
          "stderr" in cause &&
          typeof cause.stderr === "string"
            ? cause.stderr
            : "";
        const detail = stderr.includes("ECONNREFUSED")
          ? ": ECONNREFUSED"
          : stderr.includes("Error: The private library is still starting")
            ? ": HELD_UPDATE_OFFLINE_RUNTIME_UNAVAILABLE"
            : "";
        throw new Error(`HELD_UPDATE_OFFLINE_OBSERVATION_REFUSED${detail}`, { cause });
      });
    const observed = JSON.parse(observation) as {
      mode: string;
      backupBytes: number;
      observed: { mainDbVersion: number };
    };
    expect(observed.mode).toBe("home");
    expect(observed.observed.mainDbVersion).toBe(before.schema);
    expect(observed.backupBytes).toBeGreaterThan(0);
    expect(observed.backupBytes, "HELD_UPDATE_EXCLUDED_EXPORT_COUNTED").toBe(inventory.bytes);

    await installUpdateBridge(fixture);
    expect(await fixture.command("updateStatus")).toMatchObject({ phase: "application-replaced" });
    const receiptId = randomUUID();
    const stages: string[] = [];
    let activated = false;
    const native = async (interaction: FixtureInteraction): Promise<unknown> => {
      if (interaction.kind === "desktopUpdateProgress") {
        if (typeof interaction.stage !== "string")
          throw new Error("The update progress stage is missing");
        stages.push(interaction.stage);
        return "continue";
      }
      for (const runtime of [runtimes.previous, runtimes.candidate]) {
        const bytes = await readFile(join(runtime.directory, "fixture-runtime.json"));
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(runtime.epoch);
        expect(
          JSON.parse(await readFile(join(runtime.directory, "desktop-update.json"), "utf8")),
        ).toEqual(runtimes.metadata);
      }
      if (interaction.kind === "verifyCurrentDesktopApplication")
        return {
          verified: true,
          receiptId,
          oldEpoch: runtimes.previous.epoch,
          candidateEpoch: runtimes.candidate.epoch,
          metadata: runtimes.metadata,
          previousMetadata: runtimes.metadata,
          payloadBytes: runtimes.candidate.bytes,
          applicationBytes: runtimes.candidate.bytes,
          oldApplicationBytes: runtimes.previous.bytes,
        };
      expect(interaction).toMatchObject({
        receiptId,
        oldEpoch: runtimes.previous.epoch,
        candidateEpoch: runtimes.candidate.epoch,
      });
      if (interaction.kind === "stageCurrentDesktopApplication") return { ready: true };
      if (interaction.kind === "activateCurrentDesktopApplication") {
        const state = await updateState(fixture);
        expect(state).toMatchObject({
          phase: "backed-up",
          backup: { manifestSha256: expect.any(String) },
        });
        activated = true;
        return { opened: true };
      }
      throw new Error(`Unexpected held-update native interaction: ${interaction.kind}`);
    };
    const result = await fixture.interactiveCommand("updateApplyCurrent", {}, native);
    expect(result.phase).toBe(options.linkedReady ? "complete" : "candidate-started");
    expect(activated).toBe(true);
    expect(stages).toEqual(["verify", "prepare", "backup", "switch", "start", "finish"]);
    expect(await fixture.command("status")).toMatchObject({
      phase: options.linkedReady ? "ready" : "accountRequired",
      encrypted: true,
    });
    expect(await fixture.request("/whoami")).toEqual(identity);
    expect(await fixture.request(`/agent/conversations/${chatId}`)).toMatchObject({
      title: "Fictional held-update chat",
      messages: [{ role: "user", parts: [{ kind: "text", text: chatMarker }] }],
    });
    const afterDocuments = (await fixture.request(search)) as typeof documents;
    expect(
      afterDocuments.results
        .filter((row) => row.source_id === sourceId)
        .map((row) => row.id)
        .sort(),
    ).toEqual(documentIds);
    const sources = (await fixture.request("/admin/sources")) as {
      items: Array<{ id: string; enabled: boolean }>;
    };
    expect(sources.items.find((row) => row.id === sourceId)).toMatchObject({ enabled: true });
    expect(await fixture.command("stop")).toMatchObject({ phase: "waiting" });
    expect(await stoppedLibrary(fixture, sourceId)).toEqual(before);
    const state = await updateState(fixture);
    expect(state).toMatchObject({
      oldEpoch: runtimes.previous.epoch,
      candidateEpoch: runtimes.candidate.epoch,
      backup: { manifestSha256: expect.any(String) },
    });
    expect(state?.backup?.bytes).toBeGreaterThan(0);
    const backup = JSON.parse(
      await fixture.script(`
    const {readFile}=await import('node:fs/promises');
    const {join}=await import('node:path');
    const {readDesktopActiveRuntime}=await import(${JSON.stringify(desktopModule("update-active"))});
    const {readDesktopUpdateState}=await import(${JSON.stringify(desktopModule("update-state"))});
    const {desktopUpdateSnapshotPath,verifyDesktopUpdateSnapshot}=await import(${JSON.stringify(desktopModule("update-snapshot"))});
    const state=await readDesktopUpdateState(profile);
    await verifyDesktopUpdateSnapshot(profile,{operationId:state.operationId,manifestSha256:state.backup.manifestSha256,signal:new AbortController().signal});
    const path=desktopUpdateSnapshotPath(profile,state.operationId);
    const manifest=JSON.parse(await readFile(join(path,'snapshot.json'),'utf8'));
    const active=await readDesktopActiveRuntime(profile);
    process.stdout.write(JSON.stringify({epoch:active?.epoch,paths:manifest.entries.map(row=>row.path)}));
  `),
    ) as { epoch: string; paths: string[] };
    expect(backup.epoch).toBe(runtimes.candidate.epoch);
    expect(backup.paths).toContain("omnesis.db");
    expect(backup.paths.some((path) => path.startsWith(`conversations/${chatId}.`))).toBe(true);
    expect(backup.paths.some((path) => path === "exports" || path.startsWith("exports/"))).toBe(
      false,
    );
    // Do not make the plaintext probe read the logical zeroes in the sparse capacity fixture.
    await removeExport();
    expect(await fixture.plaintextFiles(chatMarker)).toEqual([]);
    expect(await fixture.command("connect")).toMatchObject({
      phase: options.linkedReady ? "ready" : "accountRequired",
      encrypted: true,
    });
    await waitForCondition(
      async () => {
        const found = (await fixture.request(search)) as typeof documents;
        return found.results.some((row) => documentIds.includes(row.id));
      },
      30_000,
      "the updated library remains searchable after another real restart",
    );
  } finally {
    await removeExport();
  }
}
