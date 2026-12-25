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
  readdir,
  readFile,
  rm,
  statfs,
  symlink,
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
    const directory = join(fixture.root, "runtime", epoch);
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

/** Substitute native binding and EX authorization; stopping, ownership leases, copying and verification stay real. */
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
      const {desktopRuntimeEpoch}=await import(${JSON.stringify(desktopModule("update-state"))});
      const {validateDesktopBackgroundHandoff}=await import(${JSON.stringify(desktopModule("background-rebind-policy"))});
      const {withDesktopInstallLease}=await import(${JSON.stringify(desktopModule("bootstrap"))});
      const coordinator=new DesktopCoordinator(profile,{
        // Source launches have no registered Mac helper. Supply its binding only
        // during the handoff and leave snapshot verification to the real policy.
        backgroundHandoff:async(actual,signal)=>{
          const state=await readDesktopUpdateState(actual);
          const epoch=desktopRuntimeEpoch();
          if(!state||epoch!==state.candidateEpoch||!["installer-opened","quiesced"].includes(state.phase))return null;
          const binding={version:1,scope:{format:1,...expected},epoch:state.oldEpoch,
            pid:123,birth:{seconds:"1",microseconds:"2"},origin:{state:"verified"}};
          return withDesktopInstallLease(actual,signal,()=>validateDesktopBackgroundHandoff(actual,epoch,binding,signal));
        },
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

/** Exercise the receiver against the original on-disk protocol. This is a fixture,
 * not evidence of a signed sender. Only a linked library can finish the first claim. */
async function seedLegacyHandoff(
  fixture: DesktopRuntimeFixture,
  pair: HeldRuntimePair,
  linked: boolean,
) {
  const operationId = randomUUID();
  await fixture.script(`
    const {withDesktopInstallLease}=await import(${JSON.stringify(desktopModule("bootstrap"))});
    const {acquireDesktopRuntimeLeases}=await import(${JSON.stringify(desktopModule("runtime-leases"))});
    const {desktopRootIdentity}=await import(${JSON.stringify(desktopModule("retirement"))});
    const {createDesktopUpdateSnapshot}=await import(${JSON.stringify(desktopModule("update-snapshot"))});
    const {writeDesktopUpdateState}=await import(${JSON.stringify(desktopModule("update-state"))});
    const {writeDesktopActiveRuntime}=await import(${JSON.stringify(desktopModule("update-active"))});
    const signal=AbortSignal.timeout(45000);
    await withDesktopInstallLease(profile,signal,async()=>{
      const root=await desktopRootIdentity(profile);
      const leases=await acquireDesktopRuntimeLeases(profile,{expectedRoot:root,signal});
      try {
        const operationId=${JSON.stringify(operationId)};
        const backup=await createDesktopUpdateSnapshot(profile,{operationId,leases,signal});
        const candidateEpoch=${JSON.stringify(pair.previous.epoch)}, candidateVersion=${JSON.stringify(pair.metadata.productVersion)};
        const oldEpoch='a'.repeat(64), oldVersion='0.10.3';
        await writeDesktopActiveRuntime(profile,${linked}?oldEpoch:candidateEpoch,${linked}?oldVersion:candidateVersion);
        await writeDesktopUpdateState(profile,{
          format:1,owner:'omnesis-desktop',instance:profile.instance,secretService:profile.secretService,
          operationId,phase:${linked}?'installer-opened':'complete',mode:'home',source:'official-release',
          oldEpoch,candidateEpoch,oldVersion,candidateVersion,artifactSha256:'b'.repeat(64),root,backup
        });
      } finally { leases.release(); }
    });
  `);
  return operationId;
}

async function leaveLegacyCommands(fixture: DesktopRuntimeFixture, previous: FixtureRuntime) {
  const dir = join(
    fixture.profile.configDir,
    "codex-home",
    "tmp",
    "arg0-macos",
    "codex-arg0ABC123",
  );
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const command = join(
    previous.directory,
    "node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex",
  );
  for (const name of ["apply_patch", "applypatch"]) await symlink(command, join(dir, name));
}

/** One real portable update; the linked-account container supplies the separate complete-ready proof. */
export async function proveHeldDesktopUpdate(
  fixture: DesktopRuntimeFixture,
  options: { linkedReady: boolean; sourceId?: string },
): Promise<void> {
  expect(await fixture.command("stop")).toMatchObject({ phase: "waiting" });
  const runtimes = await prepareRuntimes(fixture);
  await installUpdateBridge(fixture);
  const legacyId = await seedLegacyHandoff(fixture, runtimes, options.linkedReady);
  await fixture.useOwnedNodeExecutable(runtimes.previous.node);
  expect(await fixture.command("connect")).toMatchObject({
    phase: options.linkedReady ? "ready" : "accountRequired",
    encrypted: true,
  });
  if (options.linkedReady) {
    const status = await fixture.command("updateStatus");
    expect(status).toMatchObject({ phase: "candidate-started", recovery: "snapshot" });
    expect(
      await fixture.command("updateFinish", { confirmationId: status.confirmationId }),
    ).toMatchObject({ phase: "complete", recovery: "snapshot" });
  }
  const legacy = await updateState(fixture);
  expect(legacy).toMatchObject({
    operationId: legacyId,
    phase: "complete",
    backup: expect.any(Object),
  });
  expect(legacy).not.toHaveProperty("handoffVersion");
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
  const snapshots = async () =>
    (await readdir(join(fixture.profile.configDir, "backups")))
      .filter((name) => name.startsWith("desktop-update-"))
      .sort();
  const prior = await snapshots();
  expect(prior).toContain("desktop-update-" + legacyId);
  await leaveLegacyCommands(fixture, runtimes.previous);
  await fixture.useOwnedNodeExecutable(runtimes.candidate.node);
  expect(await fixture.command("connect")).toMatchObject({ phase: "waiting", pending: "update" });
  await expect(fixture.request("/health")).rejects.toThrow();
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
      observed: { mainDbVersion: number };
    };
    expect(observed.mode).toBe("home");
    expect(observed.observed.mainDbVersion).toBe(before.schema);
    expect(observed).not.toHaveProperty("backupBytes");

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
          phase: "quiesced",
          handoffVersion: 2,
          backup: null,
        });
        activated = true;
        return { opened: true };
      }
      throw new Error(`Unexpected held-update native interaction: ${interaction.kind}`);
    };
    const result = await fixture.interactiveCommand("updateApplyCurrent", {}, native);
    expect(result.phase).toBe(options.linkedReady ? "complete" : "candidate-started");
    expect(activated).toBe(true);
    expect(stages).toEqual(["verify", "prepare", "pause", "switch", "start", "finish"]);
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
      handoffVersion: 2,
      backup: null,
    });
    const backup = JSON.parse(
      await fixture.script(`
    const {lstat}=await import('node:fs/promises');
    const {readDesktopActiveRuntime}=await import(${JSON.stringify(desktopModule("update-active"))});
    const {readDesktopUpdateState}=await import(${JSON.stringify(desktopModule("update-state"))});
    const {desktopUpdateSnapshotPath}=await import(${JSON.stringify(desktopModule("update-snapshot"))});
    const state=await readDesktopUpdateState(profile);
    const path=desktopUpdateSnapshotPath(profile,state.operationId);
    const exists=await lstat(path).then(()=>true,error=>{if(error.code==="ENOENT")return false;throw error;});
    const active=await readDesktopActiveRuntime(profile);
    process.stdout.write(JSON.stringify({epoch:active?.epoch,exists}));
  `),
    ) as { epoch: string; exists: boolean };
    expect(backup.epoch).toBe(runtimes.candidate.epoch);
    expect(backup.exists).toBe(false);
    expect(await snapshots()).toEqual(prior);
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
