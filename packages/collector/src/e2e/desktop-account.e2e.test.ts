// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { hostedGatewayHostname } from "@omnesis/cloud-relay";
import { localAcmeAuthority } from "../../../cloud-relay/test/acme-authority.js";
import {
  EnrollmentWorld,
  EnrollmentGateway,
  connectGatewayBySignIn,
  PasskeyBrowser,
  RELAY_HOST,
  SCT_EXTENSION_LINE,
  createUnlinkedAccount,
  signInOnThisMachine,
  clickFirst,
  connectThisGateway,
  type PasskeySession,
} from "./account-enrollment-harness.js";
import { closeEnrollmentFixture } from "./enrollment-fixture-cleanup.js";
import { readDesktopStartupObservations } from "./desktop-node-adapter.js";
import {
  DEFAULT_SYSTEM,
  DesktopRuntimeFixture,
  followAccountPages,
} from "./desktop-runtime-fixture.js";
import {
  installDesktopAccountBridge,
  readDesktopPrepareProgress,
} from "./desktop-account-bridge.js";
import {
  installDesktopLanFixture,
  exerciseDesktopLan,
  expectDesktopLanClosed,
} from "./desktop-account-lan-fixture.js";
import { startDesktopAccountDns } from "./desktop-account-dns.js";
import {
  desktopAccountFailureCode,
  desktopAccountProgress,
  joinedRequest,
  protectedSourceGateway,
} from "./desktop-account-mixed-fixture.js";
import { addRestoreMaildirSource } from "./desktop-restore-fixture.js";
import { proveHeldDesktopUpdate } from "./desktop-held-update-fixture.js";
import { waitForCondition } from "./multi-collector-harness.js";
import {
  accountHome,
  sourceAccountHome,
  homeRoster,
  assertHomeRosterUnchanged,
  assertUnprepared,
  createAccountJoinedFixture,
  connectExactAccountHome,
  joinedRoleMetadata,
  expectAccountPresence,
  whileAccountHomeStopped,
} from "./desktop-account-multihome-fixture.js";

const execute = promisify(execFile);
const nonce = process.env.OMNESIS_DESKTOP_ACCOUNT_CONTAINER_NONCE;
/** Dedicated container lane: its source runtime uses the packaged fixed system trust policy. */
describe.skipIf(!nonce)("actual desktop account onboarding and owned collection", () => {
  let directory: string, previousResolver: string | undefined;
  let world: EnrollmentWorld, browser: PasskeyBrowser, owner: PasskeySession;
  let home: DesktopRuntimeFixture;
  let joined: DesktopRuntimeFixture | undefined;
  let sourceGateway: EnrollmentGateway | undefined;
  let dns: Awaited<ReturnType<typeof startDesktopAccountDns>>;
  let authority: Awaited<ReturnType<typeof localAcmeAuthority>>;
  let gatewayHostname: string | undefined;
  let linkedReady = false;
  // The launcher mounts only the qualified runtime at this fixed, read-only path.
  const installedCli =
    process.env.OMNESIS_DESKTOP_ACCOUNT_HEADLESS === "1"
      ? "/run/omnesis-headless/bin/omnesis"
      : undefined;
  const additionalJoined: DesktopRuntimeFixture[] = [];
  const trustFiles = [
    "/usr/local/share/ca-certificates/omnesis-desktop-relay.crt",
    "/usr/local/share/ca-certificates/omnesis-desktop-acme.crt",
  ];
  let isolated = false;

  beforeAll(async () => {
    // Never modify a host resolver or trust store: only the runner's exact private mount authorizes this container.
    const receipt = JSON.parse(await readFile("/run/desktop-account-container.json", "utf8"));
    if (
      process.platform !== "linux" ||
      process.getuid?.() !== 0 ||
      receipt.format !== 1 ||
      receipt.owner !== "omnesis-desktop-account-e2e" ||
      receipt.nonce !== nonce ||
      receipt.hostname !== hostname() ||
      hostname() !== `omnesis-desktop-e2e-${nonce}`
    )
      throw new Error("The account fixture requires its dedicated disposable container");
    isolated = true;
    directory = await mkdtemp("/tmp/omnesis-desktop-account-");
    world = await EnrollmentWorld.create(directory, { signupPolicy: "open" });
    await mkdir(join(directory, "acme"));
    authority = await localAcmeAuthority(
      join(directory, "acme"),
      () => {
        if (!gatewayHostname) throw new Error("The gateway has not claimed its fixture hostname");
        return gatewayHostname;
      },
      world.dnsRecords,
      { leafExtensions: [SCT_EXTENSION_LINE] },
    );
    await writeFile(trustFiles[0]!, world.pki.caCert);
    await writeFile(trustFiles[1]!, authority.root);
    await execute("/usr/sbin/update-ca-certificates", []);
    dns = await startDesktopAccountDns(world.dnsApiUrl().replace(/\/client\/v4$/u, ""), 53);
    previousResolver = await readFile("/etc/resolv.conf", "utf8");
    await writeFile(
      "/etc/resolv.conf",
      "nameserver 127.0.0.1\noptions ndots:0 timeout:1 attempts:1\n",
    );
    browser = await PasskeyBrowser.launch(world);
    owner = await browser.session();
    await createUnlinkedAccount(world, owner);
    const acmeRoot = join(directory, "private-acme-root.pem");
    await writeFile(acmeRoot, authority.root, { mode: 0o600 });
    home = await DesktopRuntimeFixture.create({
      prepareInstall: false,
      systemTrustRuntime: true,
      startupObservation: true,
      relayUrl: world.relayOrigin,
    });
    await installDesktopLanFixture(home);
    await installDesktopAccountBridge(home, {
      OMNESIS_ACME_DIRECTORY_URL: authority.directoryUrl,
      OMNESIS_ACME_CA_FILE: acmeRoot,
      OMNESIS_ACME_TERMS_ACCEPTED: "1",
    });
  }, 180_000);

  afterAll(async () => {
    try {
      await closeEnrollmentFixture(directory, [
        ...additionalJoined.map((fixture) => () => fixture.close()),
        () => joined?.close(),
        () => sourceGateway?.close(),
        () => home?.close(),
        () => browser?.close(),
        () => authority?.close(),
        () => world?.close(),
      ]);
    } finally {
      await dns?.close();
      if (isolated) {
        if (previousResolver !== undefined) await writeFile("/etc/resolv.conf", previousResolver);
        for (const path of trustFiles) await rm(path, { force: true });
        await execute("/usr/sbin/update-ca-certificates", []);
      }
    }
    expect(dns?.productionQueries.size ?? 0).toBe(0);
  }, 180_000);

  test("a fresh app discovers no home, claims its own encrypted library and links the real account", async () => {
    expect(
      await home.interactiveCommand(
        "connect",
        undefined,
        async (interaction) => {
          throw new Error(`A fresh app unexpectedly asked ${interaction.kind}`);
        },
        followAccountPages(async (url, interaction) => {
          expect(interaction).toMatchObject({ stage: "signIn", intent: "find" });
          expect(new URL(url).origin).toBe(world.relayOrigin);
          await signInOnThisMachine(owner, url);
        }),
      ),
    ).toMatchObject({ phase: "chooseHome" });
    expect(
      await home.command("prepare", { mode: "home" }).catch(async (error: unknown) => {
        // Capture only finite observations before afterAll retires the owned fixture.
        try {
          process.stderr.write(
            `Desktop prepare observations: ${JSON.stringify(await readDesktopPrepareProgress(home.root))}\n`,
          );
          process.stderr.write(
            `Desktop startup observations: ${JSON.stringify(await readDesktopStartupObservations(join(home.root, "node-runtime")))}\n`,
          );
        } catch {
          // Diagnostic availability never replaces the original command failure.
        }
        throw error;
      }),
    ).toMatchObject({
      phase: "accountRequired",
      mode: "home",
      encrypted: true,
    });
    await expectDesktopLanClosed(home);
    const stages: unknown[] = [];
    const openPage = followAccountPages(async (destination, interaction) => {
      expect(interaction).toMatchObject({ stage: "signIn", intent: "existing" });
      const pending = (await home.request("/admin/cloud-relay")) as { gatewayId: string };
      gatewayHostname = hostedGatewayHostname(pending.gatewayId, RELAY_HOST);
      // Desktop opens the real direct authorize URL, not the printed-code entry page.
      expect(new URL(destination).origin).toBe(world.relayOrigin);
      try {
        await owner.page.goto(destination);
      } catch {
        throw new Error("The owned account browser destination could not be opened");
      }
      await clickFirst(owner.page, ["Sign in with Passkey", "Verify with Passkey"]);
      await connectThisGateway(owner.page);
    });
    const linked = await home.interactiveCommand(
      "connect",
      { intent: "existing", termsAccepted: true },
      async (interaction) => {
        throw new Error(`Connecting an account unexpectedly asked ${interaction.kind}`);
      },
      async (interaction) => {
        if (interaction.kind === "accountConnect") stages.push(interaction.stage);
        await openPage(interaction);
      },
    );
    // The app is told the account connected before the command returns.
    expect(stages.at(-1)).toBe("done");
    if (linked.phase !== "ready") {
      let progress: unknown = "unavailable";
      try {
        const text = await readFile(join(home.root, "account-progress.json"), "utf8");
        if (text.length > 4096) throw new Error("The safe fixture progress exceeded its bound");
        const recorded = JSON.parse(text) as Record<string, unknown>;
        // Revalidate the persisted finite projection before including it in a test failure.
        const error = (value: unknown) => (value === "none" ? undefined : value);
        progress = desktopAccountProgress({
          account: { linked: recorded.linked },
          connect: {
            state: recorded.connect,
            step: recorded.step,
            error: error(recorded.connectError),
          },
          enrollment: { state: recorded.enrollment, error: error(recorded.enrollmentError) },
          tunnel: { state: recorded.tunnel, lastError: error(recorded.tunnelError) },
          certificate: { state: recorded.certificate, lastError: error(recorded.certificateError) },
        });
      } catch {
        /* Never print a raw filesystem or JSON error. */
      }
      throw new Error(
        `Account fixture refused: ${JSON.stringify({ failure: desktopAccountFailureCode(linked.message), progress })}`,
      );
    }
    expect(linked).toMatchObject({ phase: "ready", mode: "home", encrypted: true });
    expect(await home.request("/health")).toMatchObject({ status: "ok" });
    expect(await home.request("/whoami")).toMatchObject({
      storageProtection: { version: 1, atRest: "encrypted" },
    });
    expect(await home.request("/admin/cloud-relay")).toMatchObject({ account: { linked: true } });
    linkedReady = true;
  }, 300_000);

  test("a linked managed home serves the same paired phone directly and through the relay after LAN withdrawal", async () => {
    if (!linkedReady || !gatewayHostname) throw new Error("The home was not linked");
    await exerciseDesktopLan(home, world, gatewayHostname, authority.root);
  }, 90_000);

  test("the account-gated owned collector ingests a real source and survives actual daemon restart", async () => {
    if (!linkedReady) throw new Error("The account setup did not complete");
    const vault = join(home.root, "invented-vault");
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    await writeFile(join(vault, "Fixture.md"), "# Fixture\n\ninvented-desktop-source-marker\n");
    let deviceId: string | null = null;
    await waitForCondition(
      async () => {
        deviceId = await home.collectorDeviceId();
        return deviceId !== null;
      },
      90_000,
      "the actual owned collector pairs",
    );
    let accountId: string | undefined;
    await waitForCondition(
      async () => {
        try {
          const resolved = (await home.request("/admin/sources/resolve-account", {
            method: "POST",
            body: { deviceId, descriptorId: "obsidian-notes", params: { vaultPath: vault } },
          })) as { accountId: string };
          accountId = resolved.accountId;
          return typeof accountId === "string";
        } catch {
          return false;
        }
      },
      90_000,
      "the owned collector resolves its selected source",
    );
    await home.request("/admin/sources/add", {
      method: "POST",
      body: {
        deviceId,
        descriptorId: "obsidian-notes",
        accountIds: [accountId],
        params: { vaultPath: vault },
      },
    });
    const path = "/documents/search?q=invented-desktop-source-marker&limit=10";
    let documentId: string | undefined;
    await waitForCondition(
      async () => {
        const result = (await home.request(path)) as { results: Array<{ id: string }> };
        documentId = result.results[0]?.id;
        return typeof documentId === "string";
      },
      90_000,
      "the real source commits its document",
    );
    expect(await home.command("stop")).toMatchObject({ phase: "waiting" });
    expect(await home.plaintextFiles("invented-desktop-source-marker")).toEqual([]);
    for (const marker of [
      ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
      ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" "),
      ["-----BEGIN EC", "PRIVATE KEY-----"].join(" "),
    ])
      expect(await home.plaintextFiles(marker)).toEqual([]);
    expect(await home.command("connect")).toMatchObject({ phase: "ready", encrypted: true });
    expect(
      ((await home.request(path)) as { results: Array<{ id: string }> }).results.map(
        ({ id }) => id,
      ),
    ).toContain(documentId);
    expect(await home.collectorDeviceId()).toBe(deviceId);
  }, 240_000);

  test("a first sign-in confirms one named home before installation, and a separate library requires another decision", async () => {
    if (!linkedReady) throw new Error("The account setup did not complete");
    const managed = await accountHome(home, world.dataPort);
    const before = await homeRoster(managed);
    const fixture = await createAccountJoinedFixture(world.relayOrigin, additionalJoined);
    const state = await fixture.interactiveCommand(
      "connect",
      { intent: "existing" },
      async (interaction) => {
        expect(interaction).toMatchObject({
          kind: "chooseGateway",
          canCreateSeparate: true,
          choices: [{ id: managed.id, name: expect.any(String), online: true }],
        });
        await assertUnprepared(fixture);
        return "createSeparate";
      },
      followAccountPages(async (url) => {
        expect(new URL(url).origin).toBe(world.relayOrigin);
        await signInOnThisMachine(owner, url);
      }),
    );
    expect(state).toMatchObject({ phase: "chooseHome", separateLibrary: true });
    await assertUnprepared(fixture);
    await assertHomeRosterUnchanged(managed, before);
  }, 120_000);

  test("a headless Linux collector pairs by code and syncs directly to the managed home", async () => {
    if (!linkedReady) throw new Error("The real account home was not linked");
    const sourceId = await addRestoreMaildirSource(home, { pairing: "code", installedCli });
    const sources = (await home.request("/admin/sources")) as {
      items: Array<{ id: string; deviceId: string; enabled: boolean }>;
    };
    const source = sources.items.find((row) => row.id === sourceId);
    expect(source?.enabled).toBe(true);
    expect(source?.deviceId).not.toBe(await home.collectorDeviceId());
    const devices = (await home.request("/admin/devices")) as {
      items: Array<{ id: string; kind: string; capabilities?: { platform?: string } }>;
    };
    expect(devices.items.find((row) => row.id === source?.deviceId)).toMatchObject({
      kind: "collector",
      capabilities: { platform: "linux" },
    });
    const found = (await home.request(
      "/documents/search?q=Invented%20mail%20content&limit=10",
    )) as { results: Array<{ source_id: string }> };
    expect(found.results.some((row) => row.source_id === sourceId)).toBe(true);
    const homeState = await home.command("status");
    expect({
      phase: homeState.phase,
      mode: homeState.mode,
      encrypted: homeState.encrypted,
    }).toEqual({
      phase: "ready",
      mode: "home",
      encrypted: true,
    });
  }, 180_000);

  test("a Desktop joined collector enrolls and collects directly into a protected headless Linux gateway", async () => {
    if (!linkedReady) throw new Error("The real fixture account was not established");
    sourceGateway = await EnrollmentGateway.start(world, "source-linux", {
      ...protectedSourceGateway(home),
      installedCli,
    });
    expect(await sourceGateway.json("/whoami")).toMatchObject({
      storageProtection: { version: 1, atRest: "encrypted" },
    });
    expect(await connectGatewayBySignIn(sourceGateway, owner, "existing")).toMatchObject({
      account: { linked: true },
    });
    joined = await DesktopRuntimeFixture.create({
      prepareInstall: false,
      systemTrustRuntime: true,
      relayUrl: world.relayOrigin,
    });
    await installDesktopAccountBridge(joined, {});
    const gateway = sourceGateway;
    let comparisons = 0,
      signIns = 0;
    const signIn = followAccountPages(async (url) => {
      signIns++;
      expect(new URL(url).origin).toBe(world.relayOrigin);
      await signInOnThisMachine(owner, url);
    });
    const state = await joined.interactiveCommand(
      "connect",
      undefined,
      async (interaction) => {
        if (interaction.kind === "chooseGateway") {
          expect(interaction.choices).toEqual(
            expect.arrayContaining([expect.objectContaining({ id: gateway.gatewayId })]),
          );
          return gateway.gatewayId;
        }
        if (interaction.kind === "compareCode") {
          let held: Awaited<ReturnType<typeof gateway.pendingRequests>>[number] | undefined;
          await waitForCondition(
            async () => {
              held = (await gateway.pendingRequests()).find(
                (request) =>
                  request.status === "pending" && request.verificationCode === interaction.code,
              );
              return held !== undefined;
            },
            20_000,
            "the exact joined role's code comparison",
          );
          await gateway.decide(held!.requestId, true, undefined, held!.companion !== undefined);
          comparisons++;
          return "approve";
        }
        throw new Error("Unexpected mixed-install enrollment interaction");
      },
      signIn,
    );
    expect({ phase: state.phase, mode: state.mode, encrypted: state.encrypted }).toEqual({
      phase: "ready",
      mode: "joined",
      encrypted: true,
    });
    // This gateway takes the app and its collector with one sign-in and one approval.
    expect({ signIns, comparisons }).toEqual({ signIns: 1, comparisons: 1 });
    const connection = state.connection as { deviceId: string; collectorDeviceId: string };
    expect(connection.collectorDeviceId).not.toBe(connection.deviceId);
    expect(await joinedRequest(joined, "/whoami")).toMatchObject({ deviceId: connection.deviceId });
    const vault = join(joined.root, "mixed-source-vault");
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    await writeFile(
      join(vault, "Interoperability.md"),
      "# Interoperability\n\nfictional-mixed-install-content\n",
    );
    await waitForCondition(
      async () =>
        (await gateway.devices()).some(
          (device) => device.id === connection.collectorDeviceId && device.online,
        ),
      30_000,
      "the joined collector's real authenticated connection",
    );
    const resolved = (await joinedRequest(joined, "/admin/sources/resolve-account", {
      method: "POST",
      body: {
        deviceId: connection.collectorDeviceId,
        descriptorId: "obsidian-notes",
        params: { vaultPath: vault },
      },
    })) as { accountId: string };
    expect(typeof resolved.accountId).toBe("string");
    const added = (await joinedRequest(joined, "/admin/sources/add", {
      method: "POST",
      body: {
        deviceId: connection.collectorDeviceId,
        descriptorId: "obsidian-notes",
        accountIds: [resolved.accountId],
        params: { vaultPath: vault },
      },
    })) as { sourceIds: string[] };
    expect(added.sourceIds).toEqual([`obsidian-notes:${resolved.accountId}`]);
    const query = "/documents/search?q=fictional-mixed-install-content&limit=10";
    await waitForCondition(
      async () => {
        const result = (await joinedRequest(joined!, query)) as { results: Array<{ id: string }> };
        return result.results.length === 1;
      },
      30_000,
      "the joined real reader's document in the central source gateway",
    );
    expect(
      await lstat(join(joined.profile.configDir, "omnesis.db")).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      }),
    ).toBeNull();
    expect(
      JSON.parse(await readFile(join(joined.profile.configDir, "desktop-install.json"), "utf8")),
    ).toMatchObject({ mode: "joined" });
    expect(await joined.command("stop")).toMatchObject({ phase: "waiting", mode: "joined" });
    expect(await gateway.json("/health")).toMatchObject({ status: "ok" });
    expect(await gateway.json("/whoami")).toMatchObject({
      storageProtection: { atRest: "encrypted" },
    });
    const originalHome = await home.command("status");
    expect({ phase: originalHome.phase, mode: originalHome.mode }).toEqual({
      phase: "ready",
      mode: "home",
    });
  }, 300_000);

  test("a two-home account chooses one home once and grants both roles only at that home", async () => {
    if (!linkedReady || !sourceGateway)
      throw new Error("The two real account homes were not established");
    const managed = await accountHome(home, world.dataPort),
      source = sourceAccountHome(sourceGateway);
    const untouched = await homeRoster(source);
    const fixture = await createAccountJoinedFixture(world.relayOrigin, additionalJoined);
    await connectExactAccountHome(fixture, owner, world.relayOrigin, [managed, source], managed);
    await assertHomeRosterUnchanged(source, untouched);
    expect(await fixture.command("stop")).toMatchObject({ phase: "waiting", mode: "joined" });
    expect(await sourceGateway.json("/health")).toMatchObject({ status: "ok" });
    expect(await sourceGateway.json("/whoami")).toMatchObject({
      storageProtection: { atRest: "encrypted" },
    });
    const current = await home.command("status");
    expect({ phase: current.phase, mode: current.mode }).toEqual({ phase: "ready", mode: "home" });
  }, 180_000);

  test("an offline selected home never falls back to its sibling and explicit retry preserves that home", async () => {
    if (!linkedReady || !sourceGateway || !joined)
      throw new Error("The two real account homes and joined client were not established");
    const gateway = sourceGateway,
      existingJoined = joined;
    const managed = await accountHome(home, world.dataPort),
      source = sourceAccountHome(gateway);
    const managedBefore = await homeRoster(managed),
      sourceBefore = await homeRoster(source);
    const existingIdentity = await joinedRoleMetadata(existingJoined);
    const fixture = await createAccountJoinedFixture(world.relayOrigin, additionalJoined);
    await whileAccountHomeStopped(gateway, async () => {
      await expectAccountPresence(owner, world.relayOrigin, [managed, source], source);
      const unavailable = await existingJoined.command("status");
      expect({
        phase: unavailable.phase,
        mode: unavailable.mode,
        noConnection: unavailable.connection === undefined,
      }).toEqual({ phase: "waiting", mode: "joined", noConnection: true });
      expect(await joinedRoleMetadata(existingJoined)).toEqual(existingIdentity);
      await connectExactAccountHome(
        fixture,
        owner,
        world.relayOrigin,
        [managed, source],
        source,
        true,
      );
      await assertHomeRosterUnchanged(managed, managedBefore);
      const healthy = await home.command("status");
      expect({ phase: healthy.phase, mode: healthy.mode }).toEqual({
        phase: "ready",
        mode: "home",
      });
    });
    expect(await gateway.json("/health")).toMatchObject({ status: "ok" });
    expect(await gateway.json("/whoami")).toMatchObject({
      storageProtection: { atRest: "encrypted" },
    });
    await assertHomeRosterUnchanged(source, sourceBefore);
    await connectExactAccountHome(fixture, owner, world.relayOrigin, [managed, source], source);
    await assertHomeRosterUnchanged(managed, managedBefore);
    const enrollmentRequested = async () => {
      throw new Error("An approved same-home session unexpectedly requested another enrollment");
    };
    const resumed = await existingJoined.interactiveCommand(
      "connect",
      undefined,
      enrollmentRequested,
      followAccountPages(enrollmentRequested),
    );
    expect({ phase: resumed.phase, mode: resumed.mode }).toEqual({
      phase: "ready",
      mode: "joined",
    });
    expect(await joinedRoleMetadata(existingJoined)).toEqual(existingIdentity);
    expect(await joinedRequest(existingJoined, "/whoami")).toMatchObject({
      deviceId: existingIdentity.interactive!.deviceId,
    });
    expect(await fixture.command("stop")).toMatchObject({ phase: "waiting", mode: "joined" });
    expect(await existingJoined.command("stop")).toMatchObject({
      phase: "waiting",
      mode: "joined",
    });
    expect(await gateway.json("/health")).toMatchObject({ status: "ok" });
    expect(await gateway.json("/whoami")).toMatchObject({
      storageProtection: { atRest: "encrypted" },
    });
    const current = await home.command("status");
    expect({ phase: current.phase, mode: current.mode }).toEqual({ phase: "ready", mode: "home" });
  }, 300_000);
  test("explicit account sign-in repairs a revoked joined interactive grant without replacing collection or library data", async () => {
    if (!linkedReady || !sourceGateway)
      throw new Error("The two real account homes were not established");
    const managed = await accountHome(home, world.dataPort),
      sibling = sourceAccountHome(sourceGateway);
    const siblingBefore = await homeRoster(sibling);
    const fixture = await createAccountJoinedFixture(world.relayOrigin, additionalJoined);
    await connectExactAccountHome(fixture, owner, world.relayOrigin, [managed, sibling], managed);
    const before = await joinedRoleMetadata(fixture);
    expect(before.interactive).not.toBeNull();
    expect(before.collector).not.toBeNull();
    // Hash semantic secret material, allowing encrypted nonces and routing hints to refresh.
    const authorityDigests = async () =>
      JSON.parse(
        await fixture.script(`
      const {createHash,createPrivateKey}=await import('node:crypto');
      const {lstat,realpath}=await import('node:fs/promises');
      const {join}=await import('node:path');
      const {readSecretTextFile}=await import('@omnesis/core');
      const {readPairedDeviceFile}=await import('@omnesis/cloud-relay');
      const options={configDir:profile.configDir,service:profile.secretService,backend:secretBackend};
      const exact=async name=>{
        const path=join(profile.configDir,'cloud-relay',name),info=await lstat(path);
        if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||(info.mode&63)!==0||info.uid!==process.getuid()||info.size>65536||await realpath(path)!==path)
          throw new Error('The exact fixture authority file is not private and owned');
        return path;
      };
      const result={};
      for(const [label,name] of [['interactiveKey','cli.key'],['collectorKey','collector.key']]){
        const pem=await readSecretTextFile(await exact(name),options);
        if(typeof pem!=='string'||!pem)throw new Error('The retained fixture key is missing');
        const der=createPrivateKey(pem).export({type:'pkcs8',format:'der'});
        try{result[label]=createHash('sha256').update(der).digest('hex');}finally{der.fill(0);}
      }
      const pair=await readPairedDeviceFile(await exact('collector-device.json'),options);
      if(pair.kind!=='collector'||typeof pair.token!=='string'||!pair.token)throw new Error('The retained collector grant is missing');
      const token=Buffer.from(pair.token);
      try{result.collectorGrant=createHash('sha256').update(token).digest('hex');}finally{token.fill(0);}
      process.stdout.write(JSON.stringify(result));
    `),
      ) as { interactiveKey: string; collectorKey: string; collectorGrant: string };
    const authorityBefore = await authorityDigests();
    const interactiveId = before.interactive!.deviceId,
      collectorId = before.collector!.deviceId;
    const declaration = JSON.parse(
      await readFile(join(home.profile.configDir, "managed-installation.json"), "utf8"),
    ) as { owns: Array<{ kind: string; id?: string }> };
    const protectedDevices = declaration.owns
      .filter((item) => item.kind === "device")
      .map((item) => item.id);
    expect(protectedDevices.length).toBe(2);
    expect(protectedDevices).not.toContain(interactiveId);
    expect(protectedDevices).not.toContain(collectorId);

    const vault = join(fixture.root, "reconnect-vault");
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    await writeFile(join(vault, "Retained.md"), "# Retained\n\nfictional-reconnect-orbit-marker\n");
    const resolved = (await home.request("/admin/sources/resolve-account", {
      method: "POST",
      body: { deviceId: collectorId, descriptorId: "obsidian-notes", params: { vaultPath: vault } },
    })) as { accountId: string };
    const sourceId = `obsidian-notes:${resolved.accountId}`;
    expect(
      await home.request("/admin/sources/add", {
        method: "POST",
        body: {
          deviceId: collectorId,
          descriptorId: "obsidian-notes",
          accountIds: [resolved.accountId],
          params: { vaultPath: vault },
        },
      }),
    ).toMatchObject({ sourceIds: [sourceId] });
    const query = "/documents/search?q=fictional-reconnect-orbit-marker&limit=10";
    let documentId: string | undefined;
    await waitForCondition(
      async () => {
        const found = (await home.request(query)) as {
          results: Array<{ id: string; source_id: string }>;
        };
        const exact = found.results.filter((item) => item.source_id === sourceId);
        expect(exact.length).toBeLessThanOrEqual(1);
        documentId = exact[0]?.id;
        return documentId !== undefined;
      },
      30_000,
      "the exact joined collector's source commits its retained document",
    );
    // Pause through the ordinary API so cursor equality is meaningful while account approval takes time.
    await home.request(`/admin/sources/${encodeURIComponent(sourceId)}`, {
      method: "PATCH",
      body: { enabled: false },
    });
    await waitForCondition(
      async () => {
        const status = (await home.request(
          `/admin/sync/status/${encodeURIComponent(sourceId)}`,
        )) as { state: string };
        return status.state === "paused";
      },
      20_000,
      "the retained source pauses without resetting its cursor",
    );
    const cursor = async () => {
      const result = (await home.request("/sql", {
        method: "POST",
        body: {
          sql: `SELECT device_id,cursor,last_synced_at FROM sync_state WHERE source_id = '${sourceId.replaceAll("'", "''")}' ORDER BY device_id`,
        },
      })) as { rows: Array<[string, string, string | null]> };
      return result.rows;
    };
    const cursorBefore = await cursor();
    expect(cursorBefore.length).toBeGreaterThan(0);
    expect(cursorBefore.some((row) => row[1] !== "{}" && row[2] !== null)).toBe(true);

    // The exact saved encrypted grant must work before revocation and return 401 afterward.
    const savedGrantStatus = async () =>
      Number(
        await fixture.script(`
      const {join}=await import('node:path');
      const {readPairedDeviceFile,createRelayClientProxy}=await import('@omnesis/cloud-relay');
      const pair=await readPairedDeviceFile(join(profile.configDir,'cloud-relay','cli-device.json'),{
        configDir:profile.configDir,service:profile.secretService,backend:secretBackend
      });
      // Use the production pinned transport without adaptive preflight, so the actual HTTP 401 is observable.
      const proxy=createRelayClientProxy({gatewayUrl:pair.gatewayUrl,gatewayCa:pair.gatewayCertificate,
        gatewayFingerprint:pair.gatewayFingerprint,tlsSpkiFingerprint:pair.tlsSpkiFingerprint,expectedGatewayToken:pair.token});
      let status;
      try{
        await new Promise((resolve,reject)=>{proxy.server.once('error',reject);proxy.server.listen(0,'127.0.0.1',resolve);});
        const address=proxy.server.address();
        if(!address||typeof address==='string')throw new Error('The owned fixture proxy did not bind');
        const response=await fetch('http://127.0.0.1:'+address.port+'/whoami',{
          headers:{authorization:'Bearer '+pair.token},signal:AbortSignal.timeout(15000),redirect:'error'
        });
        status=response.status;
        await response.body?.cancel();
      }finally{await proxy.close();}
      process.stdout.write(String(status));
    `),
      );
    expect(await savedGrantStatus()).toBe(200);
    expect(
      await home.request(`/admin/devices/${encodeURIComponent(interactiveId)}`, {
        method: "DELETE",
      }),
    ).toMatchObject({ ok: true });
    expect(await savedGrantStatus()).toBe(401);
    const revokedRoster = await homeRoster(managed);
    let automaticInteractions = 0;
    const noInteraction = async () => {
      automaticInteractions++;
      throw new Error("Automatic reconnect unexpectedly requested interactive authorization");
    };
    let automatic: Record<string, unknown> | undefined, automaticFailure: unknown;
    try {
      automatic = await fixture.interactiveCommand(
        "connect",
        undefined,
        noInteraction,
        followAccountPages(noInteraction),
      );
    } catch (error) {
      automaticFailure = error;
    }
    const authorityAfterAutomatic = await authorityDigests();
    // A failed automatic result cannot prevent exercising the person's explicit sign-in action.
    await assertHomeRosterUnchanged(managed, revokedRoster);
    expect(await joinedRoleMetadata(fixture)).toEqual(before);

    let signIns = 0,
      comparisons = 0;
    let repaired: Record<string, unknown> | undefined, explicitFailure: unknown;
    try {
      repaired = await fixture.interactiveCommand(
        "connect",
        { intent: "existing" },
        async (interaction) => {
          if (interaction.kind !== "compareCode")
            throw new Error("Repair must keep the reviewed home and only request its approval");
          let requestId: string | undefined;
          await waitForCondition(
            async () => {
              const pending = (await home.request("/admin/cloud-pairing/requests")) as {
                items: Array<{ requestId: string; status: string; verificationCode: string }>;
              };
              const matching = pending.items.filter(
                (item) => item.status === "pending" && item.verificationCode === interaction.code,
              );
              expect(matching.length).toBeLessThanOrEqual(1);
              requestId = matching[0]?.requestId;
              return requestId !== undefined;
            },
            20_000,
            "the revoked interactive device's exact fresh approval",
          );
          await home.request("/admin/cloud-pairing/decision", {
            method: "POST",
            body: { requestId, approve: true },
          });
          comparisons++;
          return "approve";
        },
        followAccountPages(async (url) => {
          signIns++;
          expect(new URL(url).origin).toBe(world.relayOrigin);
          await signInOnThisMachine(owner, url);
        }),
      );
    } catch (error) {
      explicitFailure = error;
    }
    // Preserve unrelated fixture failures rather than classifying them as missing product repair.
    const bridgeRefused = (error: unknown) =>
      error instanceof Error && error.message === "The desktop bridge refused the fixture command";
    if (automaticFailure !== undefined && !bridgeRefused(automaticFailure)) throw automaticFailure;
    if (explicitFailure !== undefined && !bridgeRefused(explicitFailure)) throw explicitFailure;
    if (explicitFailure !== undefined || repaired?.phase !== "ready") {
      const stillRefused = await savedGrantStatus();
      if (
        stillRefused === 401 &&
        signIns === 0 &&
        comparisons === 0 &&
        automaticInteractions === 0
      ) {
        await assertHomeRosterUnchanged(managed, revokedRoster);
        expect(await joinedRoleMetadata(fixture)).toEqual(before);
        expect(await home.request("/health")).toMatchObject({ status: "ok" });
        throw new Error("JOINED_INTERACTIVE_REAUTHORIZATION_NOT_OFFERED", {
          cause:
            explicitFailure ??
            automaticFailure ??
            new Error("Explicit account sign-in returned an unready state"),
        });
      }
      if (explicitFailure !== undefined) throw explicitFailure;
      throw new Error("Explicit account sign-in did not restore the reviewed connection", {
        cause: automaticFailure,
      });
    }
    // Once explicit repair succeeds, require automatic reconnect to have stayed a normal noninteractive result.
    if (automaticFailure !== undefined) throw automaticFailure;
    expect(automaticInteractions).toBe(0);
    expect(automatic?.connection).toBeUndefined();
    expect(automatic?.phase).not.toBe("ready");
    expect({ phase: repaired.phase, mode: repaired.mode, encrypted: repaired.encrypted }).toEqual({
      phase: "ready",
      mode: "joined",
      encrypted: true,
    });
    expect(signIns).toBe(1);
    expect(comparisons).toBe(1);
    expect(authorityAfterAutomatic).toEqual(authorityBefore);
    expect(await authorityDigests()).toEqual(authorityBefore);
    const after = await joinedRoleMetadata(fixture);
    expect(after.interactive).toEqual(before.interactive);
    expect(after.collector).toEqual(before.collector);
    expect(await savedGrantStatus()).toBe(200);
    expect(await joinedRequest(fixture, "/whoami")).toMatchObject({ deviceId: interactiveId });
    expect(await cursor()).toEqual(cursorBefore);
    const retainedSources = (await home.request("/admin/sources")) as {
      items: Array<{ id: string; deviceId: string; enabled: boolean }>;
    };
    expect(retainedSources.items.find((item) => item.id === sourceId)).toMatchObject({
      id: sourceId,
      deviceId: collectorId,
      enabled: false,
    });
    const retained = (await home.request(query)) as {
      results: Array<{ id: string; source_id: string }>;
    };
    expect(retained.results).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: documentId, source_id: sourceId })]),
    );
    await assertHomeRosterUnchanged(sibling, siblingBefore);
    expect(await fixture.command("stop")).toMatchObject({ phase: "waiting", mode: "joined" });
  }, 240_000);

  // The app prepares and switches code itself only on macOS.
  test.skipIf(DEFAULT_SYSTEM !== "darwin")(
    "a linked home finishes a legacy handoff, replaces the app without another snapshot and keeps syncing",
    async () => {
      if (!linkedReady) throw new Error("The real fixture account was not established");
      const sources = (await home.request("/admin/sources")) as {
        items: Array<{ id: string; deviceId: string }>;
      };
      const sourceId = sources.items.find((row) => row.id.startsWith("maildir:"))?.id;
      if (!sourceId) throw new Error("The independently paired fixture source was not established");
      const collector = await home.collectorDeviceId();
      expect(collector).toBeTruthy();
      const vault = sources.items.find(
        (row) => row.id.startsWith("obsidian-notes:") && row.deviceId === collector,
      );
      if (!vault) throw new Error("The owned collector's vault was not established");
      await proveHeldDesktopUpdate(home, { linkedReady: true, sourceId });
      expect(await home.collectorDeviceId()).toBe(collector);
      await waitForCondition(
        async () => {
          const devices = (await home.request("/admin/devices")) as {
            items: Array<{ id: string; online: boolean }>;
          };
          return devices.items.some((row) => row.id === collector && row.online);
        },
        60_000,
        "the original collector reconnects after the second handoff",
      );
      await writeFile(join(home.root, "invented-vault", "After.md"), "indigoorchardverification", {
        flag: "wx",
      });
      await home.request(`/admin/sources/${encodeURIComponent(vault.id)}/sync`, { method: "POST" });
      await waitForCondition(
        async () => {
          const found = (await home.request(
            "/documents/search?q=indigoorchardverification&limit=10",
          )) as { results: Array<{ source_id: string }> };
          return found.results.some((row) => row.source_id === vault.id);
        },
        60_000,
        "the upgraded gateway can search a note written after the collector resumed",
      );
    },
    360_000,
  );
});
