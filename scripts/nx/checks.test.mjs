// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile, execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  allE2EBundles,
  behavioralBundles,
  bundleTestArgs,
  repositoryE2ETests,
} from "./bundles.mjs";
import { assertTreeFingerprint, treeFingerprint } from "./tree-state.mjs";
import {
  AffectedProjects,
  buildPlan,
  jsonCommand,
  nxInvocation,
  releasePlanning,
} from "./checks.mjs";

const originalCwd = process.cwd();
const roots = [];
afterEach(() => {
  vi.unstubAllEnvs();
  process.chdir(originalCwd);
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "omnesis-nx-tree-"));
  roots.push(root);
  process.chdir(root);
  execFileSync("git", ["init", "-q", "-b", "main"]);
  execFileSync("git", ["config", "user.email", "maya.reeves@example.com"]);
  execFileSync("git", ["config", "user.name", "fixture-author"]);
  writeFileSync("kept.ts", "one\n");
  writeFileSync("deleted.ts", "gone\n");
  writeFileSync("renamed.ts", "rename\n");
  execFileSync("git", ["add", "."]);
  execFileSync("git", ["commit", "-qm", "fixture"]);
  return root;
}

function buildFixturePlan(files) {
  return buildPlan({ base: "HEAD", files });
}
// Plans of one tree share one Nx project graph; stop its child once the file is done.
afterAll(releasePlanning);

describe("Nx change selection", () => {
  test("desktop restore integration and its fixture select the actual restore E2E", () => {
    const restored = "packages/collector/src/e2e/desktop-restore.e2e.test.ts";
    const runtime = "packages/collector/src/e2e/desktop-runtime.e2e.test.ts";
    for (const file of [restored, "packages/collector/src/e2e/desktop-restore-fixture.ts"]) {
      expect(behavioralBundles([file])).toContain("desktop-runtime");
    }
    expect(bundleTestArgs("desktop-runtime", [runtime, restored])).toEqual([runtime, restored]);
  });

  test("held-library update coverage selects the real desktop runtime bundle", () => {
    const held = "packages/collector/src/e2e/desktop-held-update.e2e.test.ts";
    for (const file of [held, "packages/collector/src/e2e/desktop-held-update-fixture.ts"]) {
      expect(behavioralBundles([file])).toContain("desktop-runtime");
    }
    expect(bundleTestArgs("desktop-runtime", [held])).toEqual([held]);
  });

  test("released peer ownership and fixture inputs select the existing desktop runtime bundle", () => {
    const released = "packages/collector/src/e2e/released-collector-current-gateway.e2e.test.ts";
    const reverse = "packages/collector/src/e2e/released-gateway-current-collector.e2e.test.ts";
    const runtime = "packages/collector/src/e2e/desktop-runtime.e2e.test.ts";
    const restored = "packages/collector/src/e2e/desktop-restore.e2e.test.ts";
    for (const file of [
      released,
      reverse,
      "packages/collector/src/e2e/released-peer-fixture.ts",
      "scripts/desktop/test-released-peer-container.mjs",
      "scripts/desktop/test-released-peer-container.test.mjs",
      "packages/cli/src/desktop/coordinator.ts",
    ]) {
      expect(behavioralBundles([file])).toContain("desktop-runtime");
    }
    expect(bundleTestArgs("desktop-runtime", [runtime, restored, released, reverse])).toEqual([
      runtime,
      restored,
      released,
      reverse,
    ]);
    expect(behavioralBundles(["scripts/desktop/test-released-peer-container.mjs"])).not.toContain(
      "desktop-account",
    );
  });

  test("gateway bootstrap changes select startup and ownership lifecycle coverage", () => {
    for (const input of [
      "packages/gateway/src/index.ts",
      "packages/gateway/src/runtime.ts",
      "packages/gateway/src/startup/server.ts",
    ]) {
      expect(behavioralBundles([input])).toContain("gateway-core");
    }
    const startup = "packages/collector/src/e2e/gateway-startup.e2e.test.ts";
    const ownership = "packages/collector/src/e2e/gateway-lifecycle.e2e.test.ts";
    expect(bundleTestArgs("gateway-core", [startup, ownership])).toEqual([startup, ownership]);
  });

  test("native process ownership changes include the bounded Windows exit probe", () => {
    const probe = "packages/collector/src/e2e/windows-process-snapshot.e2e.test.ts";
    for (const input of [
      "packages/platform/src/native/windows-process-source.ts",
      "packages/core/src/windows-process-tree.ts",
    ]) {
      expect(behavioralBundles([input])).toContain("gateway-core");
    }
    expect(bundleTestArgs("gateway-core", [probe])).toEqual([probe]);
  });

  test("maps representative product areas to behavioral bundles", () => {
    expect(behavioralBundles(["packages/providers/google/src/index.ts"])).toEqual([
      "ingestion-providers",
      "source-lifecycle",
    ]);
    expect(behavioralBundles(["packages/gateway/src/search/hybrid.ts"])).toContain("search-graph");
    expect(behavioralBundles(["packages/config/src/config-schema.ts"])).toContain("gateway-core");
    expect(behavioralBundles(["packages/platform/src/windows-job.ts"])).toContain("gateway-core");
    expect(behavioralBundles(["packages/gateway/portal/js/view.ts"])).toEqual(["portal"]);
    expect(behavioralBundles(["ios/Sources/Omnesis/App.swift"])).toEqual(["ios-logic"]);
    expect(behavioralBundles(["ios/Sources/Omnesis/UI/SettingsView.swift"])).toEqual([
      "ios-logic",
      "ios-snapshot",
    ]);
    expect(behavioralBundles(["ios/Sources/Omnesis/UI/Agent/AgentView.swift"])).toEqual([
      "ios-logic",
      "ios-snapshot",
    ]);
    expect(behavioralBundles(["docs/brain.md", "website/docs/search.html"])).toEqual([]);
  });

  test("a changed E2E suite selects the bundle that owns it", () => {
    expect(behavioralBundles(["packages/collector/src/e2e/recordings.e2e.test.ts"])).toContain(
      "ingestion-providers",
    );
    expect(
      behavioralBundles(["packages/providers/example/src/example-sync.e2e.test.ts"]),
    ).toContain("ingestion-providers");
    expect(behavioralBundles(["packages/collector/src/e2e/portal.e2e.test.ts"])).toContain(
      "portal",
    );
  });

  test("what decides or words a pairing address selects the suites that pair at it", () => {
    for (const file of [
      "packages/collector/src/e2e/pairing-addresses-home.e2e.test.ts",
      "packages/collector/src/e2e/pairing-address-checks.ts",
      "packages/collector/src/e2e/fictional-internet.ts",
      "packages/gateway/src/remote-access/serve-address.ts",
      "packages/gateway/src/tls-lifecycle/browser-trust.ts",
      "packages/gateway/src/access/agent-addresses.ts",
      "packages/gateway/src/http/services/PairingQrService.ts",
      "packages/gateway/portal/js/views/devices.js",
      "packages/gateway/portal/js/views/access/client-setup.js",
      "packages/cli/src/commands/phone-pairing.ts",
    ])
      expect(behavioralBundles([file]), file).toContain("pairing-addresses");
    expect(behavioralBundles(["packages/gateway/portal/js/app.js"])).toEqual(["portal"]);
    expect(
      bundleTestArgs("pairing-addresses").filter((file) => file.includes("pairing-addresses-")),
    ).toHaveLength(4);
  });

  test("approval hook changes select the signed disclosure and callback E2E suite", () => {
    const suite = "packages/collector/src/e2e/approval-hook.e2e.test.ts";
    for (const file of [
      suite,
      "packages/gateway/src/privacy/approval-hook.ts",
      "packages/gateway/src/http/routes/approval-hook.ts",
      "packages/gateway/portal/js/views/access/approval-hook-entry.js",
    ])
      expect(behavioralBundles([file]), file).toContain("security-notifications");
    expect(bundleTestArgs("security-notifications", [suite])).toEqual([suite]);
  });

  test("share inputs select the real intake and image privacy checks", () => {
    for (const path of [
      "packages/attachments/src/formats/parser.ts",
      "packages/gateway/src/shares/service.ts",
      "packages/gateway/src/share-links/media.ts",
      "packages/gateway/src/http/routes/shares.ts",
      "packages/gateway/src/http/schemas/notes.ts",
    ])
      expect(behavioralBundles([path]), path).toContain("ingestion-providers");
    expect(behavioralBundles(["packages/gateway/src/share-links/render.ts"])).toContain("portal");
    expect(behavioralBundles(["packages/gateway/src/shares/service.ts"])).toEqual(
      expect.arrayContaining(["ios-e2e", "android-e2e"]),
    );
    for (const target of ["ShareSender", "ShareJourneyTests"])
      expect(behavioralBundles([`ios/UITests/${target}/Fixture.swift`])).toContain("ios-e2e");
    for (const file of ["ocr", "share-notes"]) {
      const suite = `packages/collector/src/e2e/${file}.e2e.test.ts`;
      expect(bundleTestArgs("ingestion-providers", [suite])).toEqual([suite]);
    }
    expect(behavioralBundles(["ios/Sources/Omnesis/Share/ShareImage.swift"])).toEqual(
      expect.arrayContaining(["ios-snapshot", "ios-e2e"]),
    );
    expect(
      behavioralBundles(["android/app/src/main/kotlin/dev/omnesis/android/share/ImageReview.kt"]),
    ).toEqual(expect.arrayContaining(["android-render", "android-e2e"]));
  });

  test("the gateway's audio intake selects the ingestion bundle", () => {
    for (const file of [
      "packages/gateway/src/http/routes/recordings.ts",
      "packages/gateway/src/recordings/service.ts",
      "packages/gateway/src/transcribe/queue.ts",
      "packages/gateway/src/http/routes/transcription-vocabulary.ts",
      "packages/gateway/src/http/routes/voice-notes.ts",
    ])
      expect(behavioralBundles([file])).toContain("ingestion-providers");
    for (const file of [
      "packages/gateway/src/brain/transcripts.ts",
      "packages/gateway/src/observability/flight-recorder.ts",
      "packages/gateway/src/brain/record-check/check.ts",
    ])
      expect(behavioralBundles([file])).not.toContain("ingestion-providers");
  });

  test("the subscription runtime services select the agent bundle", () => {
    for (const file of [
      "packages/gateway/src/models/codex-runtime-service.ts",
      "packages/gateway/src/models/claude-code-service.ts",
    ])
      expect(behavioralBundles([file])).toContain("agent-brain-watch");
    expect(behavioralBundles(["packages/gateway/src/models/routes.ts"])).not.toContain(
      "agent-brain-watch",
    );
  });

  test("selects the native client bundles for the gateway wire the apps decode", () => {
    const native = (file) =>
      behavioralBundles([file]).filter((name) => /^(?:ios|android)-/.test(name));
    const clients = ["android-e2e", "android-logic", "ios-e2e", "ios-logic"];
    for (const file of [
      "packages/gateway/src/http/routes/agent.ts",
      "packages/gateway/src/ws.ts",
      "packages/gateway/src/brain/tasks/http.ts",
      "packages/gateway/src/realtime/route.ts",
      "packages/gateway-client/src/gateway-ws-client.ts",
      "packages/core/src/pairing-protocol.ts",
      "packages/core/src/wire-fixtures.ts",
      "packages/core/src/agent-tool-cards.ts",
      "packages/core/src/push/message.ts",
      "packages/gateway/src/auth-flows.ts",
    ])
      expect(native(file), file).toEqual(clients);
    // Words that merely contain a wire word, the portal, and tests are not the wire.
    for (const file of [
      "packages/gateway/portal/js/views/agent.js",
      "packages/gateway/src/http/routes/agent.test.ts",
      "packages/gateway/src/brain/tasks/views.ts",
      "packages/gateway/src/search/browse.ts",
      "packages/gateway/src/brain/cognition/workflows.ts",
      "packages/gateway/src/import-flows.ts",
      "packages/gateway/src/sources/omnesis-notes/browser-note.ts",
    ])
      expect(native(file), file).toEqual([]);
  });

  test("runs both live lanes for what they boot their gateway with", () => {
    for (const file of [
      "packages/collector/src/e2e/native-live-fixture.ts",
      "packages/collector/src/e2e/native-live-collectors.ts",
      "scripts/ci/native-live-fixture.sh",
      "scripts/ci/native-e2e-pair.mjs",
    ])
      expect(behavioralBundles([file]), file).toEqual(
        expect.arrayContaining(["android-e2e", "ios-e2e"]),
      );
    expect(
      behavioralBundles([
        "android/core-transport/src/test/kotlin/dev/omnesis/android/transport/e2e/WatchesLiveE2ETest.kt",
      ]),
    ).toContain("android-e2e");
  });

  test("runs each native bridge in its native lane without unrelated backend E2E", () => {
    const bridges = {
      "scripts/macos-logic.sh": "macos-logic",
      "scripts/macos-test.sh": "macos-test",
      "scripts/ios-logic.sh": "ios-logic",
      "scripts/ios-snapshot.sh": "ios-snapshot",
      "scripts/run-ios-e2e.sh": "ios-e2e",
      "scripts/android-logic.sh": "android-logic",
      "scripts/android-render.sh": "android-render",
      "scripts/run-android-e2e.sh": "android-e2e",
      "scripts/ci/android-sign-in-e2e.sh": "android-e2e",
    };
    for (const [file, bundle] of Object.entries(bridges)) {
      expect(behavioralBundles([file])).toEqual([bundle]);
    }
    expect(behavioralBundles(["packages/collector/src/snapshot-absence.ts"])).toContain(
      "source-lifecycle",
    );
  });

  test("planner and E2E launcher edits select only workspace script checks", async () => {
    const plan = await buildFixturePlan([
      "scripts/nx/checks.mjs",
      "scripts/nx/bundles.mjs",
      "scripts/run-e2e.mjs",
      "scripts/release/check-product-version.mjs",
    ]);
    expect(plan.affectedProjects).toEqual(["omnesis-workspace"]);
    expect(plan.bundles).toEqual([]);
    expect(plan.fallback).toBeNull();
    expect(plan.tasks).toEqual([
      "omnesis-workspace:nx-guards",
      "omnesis-workspace:nx-lint",
      "omnesis-workspace:nx-unit",
      "omnesis-workspace:nx-typecheck",
    ]);
  });

  test("plugin marketplace edits run the workspace plugin checks", async () => {
    for (const file of [
      ".claude-plugin/marketplace.json",
      ".agents/plugins/marketplace.json",
      ".github/plugin/marketplace.json",
    ]) {
      const plan = await buildFixturePlan([file]);
      expect(plan.fallback).toBeNull();
      expect(plan.tasks).toContain("omnesis-workspace:nx-unit");
    }
    const withPortal = await buildFixturePlan([
      "packages/gateway/portal/js/views/access/connect-dialog.js",
      ".agents/plugins/marketplace.json",
    ]);
    expect(withPortal.tasks).toContain("omnesis-workspace:nx-unit");
  });

  test("version-only native release inputs request metadata validation without device tests", async () => {
    const plan = await buildFixturePlan([
      "android/app/build.gradle.kts",
      "ios/project.yml",
      "ios/Info.plist",
    ]);
    expect(plan.selectionFiles).toEqual([]);
    expect(plan.bundles).toEqual([]);
    expect(plan.tasks).toEqual(["omnesis-workspace:nx-guards", "release-metadata"]);
  });

  test("narrative release files do not request behavioral bundles", async () => {
    expect(
      behavioralBundles([
        ".changeset/example.md",
        "packages/agent/CHANGELOG.md",
        "packages/watch/README.md",
        "TELEMETRY.md",
      ]),
    ).toEqual([]);
    process.chdir(originalCwd);
    const changeset = await buildFixturePlan([".changeset/example.md"]);
    expect(changeset.fallback).toBeNull();
    expect(changeset.bundles).toEqual([]);
    process.chdir(originalCwd);
    const telemetry = await buildFixturePlan(["TELEMETRY.md"]);
    expect(telemetry.fallback).toBeNull();
    expect(telemetry.bundles).toEqual([]);
  });

  test("global and workspace-owned inputs retain their script validation", async () => {
    process.chdir(originalCwd);
    const broad = await buildFixturePlan(["nx.json"]);
    expect(broad.affectedProjects).toEqual([]);
    expect(broad.tasks).toEqual(
      expect.arrayContaining([
        "omnesis-workspace:nx-unit-all",
        "omnesis-workspace:nx-typecheck-all",
      ]),
    );
    expect(broad.tasks.some((task) => /@omnesis\/.+:nx-unit$/.test(task))).toBe(false);
    expect((await buildFixturePlan(["website/index.html"])).affectedProjects).toEqual([
      "omnesis-workspace",
    ]);
    expect((await buildFixturePlan(["docs/brain.md"])).bundles).toEqual([]);
    const unmapped = await buildFixturePlan(["packages/new-area/src/index.ts"]);
    expect(unmapped.fallback).toMatchObject({
      reason: "unsupported paths",
      paths: ["packages/new-area/src/index.ts"],
    });
    expect(unmapped.tasks).toContain("omnesis-workspace:nx-unit-all");
  });

  test("plans repository lint once instead of once per affected project", async () => {
    process.chdir(originalCwd);
    const plan = await buildFixturePlan(["packages/core/src/index.ts"]);
    expect(plan.tasks.filter((task) => task.endsWith(":nx-lint"))).toEqual([
      "omnesis-workspace:nx-lint",
    ]);
  });

  test("desktop source is known and selects only desktop native checks", async () => {
    process.chdir(originalCwd);
    const plan = await buildFixturePlan([
      "desktop/src/Omnesis.Desktop.MacOS/Sources/OmnesisDesktop/AskView.swift",
    ]);
    expect(plan.fallback).toBeNull();
    expect(plan.bundles).toEqual(["macos-logic", "macos-test"]);
    expect(plan.tasks).toEqual(
      expect.arrayContaining([
        "omnesis-workspace:nx-bundle-macos-logic",
        "omnesis-workspace:nx-bundle-macos-test",
      ]),
    );
    expect(plan.bundles.some((name) => /^(?:ios|android)-/.test(name))).toBe(false);
  });

  test("shared tooling runs broad Linux coverage while native checks follow actual paths", async () => {
    process.chdir(originalCwd);
    const shared = await buildFixturePlan(["knip.json"]);
    expect(shared.tasks).toContain("omnesis-workspace:nx-unit-all");
    expect(shared.bundles.some((name) => /^(?:ios|macos|android)-/.test(name))).toBe(false);
    const desktop = await buildFixturePlan([
      "knip.json",
      "desktop/src/Omnesis.Desktop.MacOS/Sources/OmnesisDesktop/AskView.swift",
    ]);
    expect(desktop.bundles.filter((name) => /^(?:ios|macos|android)-/.test(name))).toEqual([
      "macos-logic",
      "macos-test",
    ]);
  });

  test.each(["prepare-node-test-fixture.mjs", "node-test-fixture.test.mjs"])(
    "the real process fixture producer selects native logic and application checks: %s",
    async (filename) => {
      process.chdir(originalCwd);
      const plan = await buildFixturePlan([`scripts/desktop/${filename}`]);
      expect(plan.bundles).toEqual(["macos-logic", "macos-test"]);
    },
  );

  test("exact desktop runtime factory inputs select the native build without global lane expansion", async () => {
    for (const name of [
      "analytics-build.json",
      "analytics-native-fixture.mjs",
      "analytics-notices.mjs",
      "analytics-sources.mjs",
      "arguments.mjs",
      "assemble-app.mjs",
      "build-analytics.mjs",
      "codex-notices.mjs",
      "distribute.mjs",
      "native-dependency-assets.mjs",
      "native-inventory.mjs",
      "native-package.mjs",
      "node-entitlements.plist",
      "node-runtime.json",
      "node-runtime.mjs",
      "package-fixture-extract.mjs",
      "package-fixture.mjs",
      "pinned-extensions.mjs",
      "prepare-runtime.mjs",
      "qualify-analytics.mjs",
      "release-application.mjs",
      "release-build.mjs",
      "runtime-assets.mjs",
      "smoke-runtime.mjs",
      "stage-analytics.mjs",
      "update-metadata.mjs",
      "licenses/codex/LICENSE",
      "licenses/codex/NOTICE",
    ])
      expect(behavioralBundles([`scripts/desktop/${name}`])).toEqual(["macos-build"]);
    for (const path of [
      "scripts/desktop/native-dependency-assets.test.mjs",
      "scripts/desktop/build-analytics.test.mjs",
      "scripts/desktop/README.md",
      "scripts/desktop/unrelated-helper.mjs",
      "scripts/unrelated.mjs",
      "packages/core/src/unrelated.ts",
      "packages/gateway/src/http/routes/search.ts",
      "package-lock.json",
    ])
      expect(behavioralBundles([path])).not.toContain("macos-build");
    process.chdir(originalCwd);
    const plan = await buildFixturePlan(["scripts/desktop/native-dependency-assets.mjs"]);
    expect(plan.bundles).toEqual(["macos-build"]);
    expect(plan.tasks).toContain("omnesis-workspace:nx-bundle-macos-build");
  });

  test("the production native bridge selects logic, application and build paths", () => {
    expect(behavioralBundles(["scripts/desktop/native-check.mjs"])).toEqual([
      "macos-build",
      "macos-logic",
      "macos-test",
    ]);
    expect(behavioralBundles(["scripts/desktop/native-check.test.mjs"])).toEqual([
      "macos-logic",
      "macos-test",
    ]);
  });

  test("a file another project's unit config tests or measures selects that project", async () => {
    process.chdir(originalCwd);
    const covered = await buildFixturePlan(["packages/gateway/src/http/step-up.ts"]);
    expect(covered.affectedProjects).toContain("@omnesis/cloud-relay");
    expect(covered.tasks).toContain("@omnesis/cloud-relay:nx-unit");
    expect(covered.taskReasons["@omnesis/cloud-relay:nx-unit"]).toBe(
      "unit config tests or measures packages/gateway/src/http/step-up.ts",
    );

    // The portal-only narrowing keeps a project that reaches the changed file.
    const portal = await buildFixturePlan(["packages/gateway/portal/js/lib/gateway-passkey.js"]);
    expect(portal.affectedProjects).toEqual(["@omnesis/cloud-relay", "omnesis-portal"]);
    // A glob in the config reaches the files it matches.
    expect(
      (await buildFixturePlan(["packages/gateway/portal/js/components/cloud-pairing-login.js"]))
        .affectedProjects,
    ).toContain("@omnesis/cloud-relay");

    const unrelated = await buildFixturePlan(["packages/gateway/src/runtime.ts"]);
    expect(unrelated.affectedProjects).toContain("@omnesis/gateway");
    expect(unrelated.affectedProjects).not.toContain("@omnesis/cloud-relay");
  });

  test("offline evaluations follow the owner context, model dispatch and their own fixtures", async () => {
    process.chdir(originalCwd);
    for (const file of [
      "packages/gateway/src/brain/knowledge/page-directory.ts",
      "packages/agent/src/backend.ts",
      "evals/brain-life/standing/timeline.mts",
      "evals/universes/sacha-bellamy/_build/memory-standing.test.mjs",
    ]) {
      const plan = await buildFixturePlan([file]);
      expect(plan.tasks, file).toContain("omnesis-evals:nx-unit");
      expect(plan.tasks, file).toContain("omnesis-evals:nx-typecheck");
      expect(plan.tasks, file).not.toContain("omnesis-workspace:nx-unit-all");
    }
  });

  test("representative Nx plans narrow leaf, portal, search and native changes", async () => {
    process.chdir(originalCwd);
    const provider = await buildFixturePlan(["packages/providers/google/src/index.ts"]);
    expect(provider.affectedProjects).toEqual([
      "@omnesis/collector",
      "@omnesis/provider-google",
      "@omnesis/provider-google-synth",
      "omnesis",
    ]);
    expect(provider.bundles).toEqual(["ingestion-providers", "source-lifecycle"]);

    const portal = await buildFixturePlan(["packages/gateway/portal/js/app.js"]);
    expect(portal.affectedProjects).toEqual(["omnesis-portal"]);
    expect(portal.bundles).toEqual(["portal"]);

    expect((await buildFixturePlan(["packages/gateway/src/search/query.ts"])).bundles).toContain(
      "search-graph",
    );
    const ios = await buildFixturePlan(["ios/Sources/Omnesis/UI/SettingsView.swift"]);
    expect(ios.affectedProjects).toEqual(["omnesis-workspace"]);
    expect(ios.bundles).toEqual(["ios-logic", "ios-snapshot"]);
  });

  test("one project graph answers each file set as nx show projects --affected does", async () => {
    process.chdir(originalCwd);
    const files = [
      "packages/providers/google/src/index.ts",
      "packages/gateway/portal/js/app.js",
      "scripts/release/stage.mjs",
      "packages/core/src/not-a-file.ts",
    ];
    const nx = nxInvocation([
      "show",
      "projects",
      "--affected",
      `--files=${files.join(",")}`,
      "--json",
    ]);
    const cli = promisify(execFile)(nx.command, nx.args, {
      encoding: "utf8",
      env: { ...process.env, NX_DAEMON: "false" },
      maxBuffer: 32 * 1024 * 1024,
    });
    const graph = new AffectedProjects();
    try {
      const answers = await Promise.all([files, files.slice(1, 2)].map((set) => graph.query(set)));
      expect(answers[0]).toEqual(JSON.parse((await cli).stdout));
      expect(answers[1]).toEqual(["omnesis-portal", "omnesis-workspace"]);
    } finally {
      graph.close();
    }
  });

  test("every E2E test is reachable from at least one full bundle", () => {
    process.chdir(originalCwd);
    const all = repositoryE2ETests();
    const covered = new Set(allE2EBundles.flatMap((name) => bundleTestArgs(name)));
    expect(all.filter((file) => !covered.has(file))).toEqual([]);
  });

  test("bundle discovery includes untracked tests and excludes deleted tests", () => {
    fixture();
    mkdirSync("packages/collector/src/e2e", { recursive: true });
    const deleted = "packages/collector/src/e2e/browser-deleted.e2e.test.ts";
    const added = "packages/collector/src/e2e/browser-added.e2e.test.ts";
    writeFileSync(deleted, "deleted\n");
    execFileSync("git", ["add", deleted]);
    execFileSync("git", ["commit", "-qm", "add fixture e2e"]);
    rmSync(deleted);
    writeFileSync(added, "added\n");
    expect(bundleTestArgs("browser-capture")).toContain(added);
    expect(bundleTestArgs("browser-capture")).not.toContain(deleted);
  });

  test("includes staged, unstaged, untracked, deleted and both rename paths", () => {
    fixture();
    writeFileSync("kept.ts", "two\n");
    writeFileSync("staged.ts", "staged\n");
    execFileSync("git", ["add", "staged.ts"]);
    writeFileSync("untracked.ts", "new\n");
    execFileSync("git", ["rm", "-q", "deleted.ts"]);
    renameSync("renamed.ts", "destination.ts");
    const state = treeFingerprint("main");
    expect(state.files).toEqual(
      expect.arrayContaining([
        "kept.ts",
        "staged.ts",
        "untracked.ts",
        "deleted.ts",
        "renamed.ts",
        "destination.ts",
      ]),
    );
  });

  test.each([false, true])("fingerprints directory skill links (staged: %s)", (staged) => {
    fixture();
    mkdirSync(".agents/skills/review", { recursive: true });
    mkdirSync(".claude/skills", { recursive: true });
    writeFileSync(".agents/skills/review/SKILL.md", "Review the changes.\n");
    const link = ".claude/skills/review";
    symlinkSync("../../.agents/skills/review", link);
    if (staged) execFileSync("git", ["add", "."]);
    const planned = treeFingerprint("main");
    expect(planned.files).toContain(link);
    expect(() => assertTreeFingerprint("main", planned.fingerprint)).not.toThrow();

    writeFileSync(".agents/skills/review/SKILL.md", "Review all the changes.\n");
    expect(() => assertTreeFingerprint("main", planned.fingerprint)).toThrow(
      /changed after planning/,
    );
  });

  test("rejects retargeted dangling links before following their targets", () => {
    fixture();
    symlinkSync("missing-skill", "review");
    const planned = treeFingerprint("main");
    rmSync("review");
    symlinkSync("other-missing-skill", "review");
    expect(() => assertTreeFingerprint("main", planned.fingerprint)).toThrow(
      /changed after planning/,
    );
  });

  test("fingerprints deleted children when a directory is replaced by a file", () => {
    fixture();
    mkdirSync("old-directory");
    writeFileSync("old-directory/removed.md", "Removed content.\n");
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "directory fixture"]);
    rmSync("old-directory", { recursive: true });
    writeFileSync("old-directory", "Replacement file.\n");
    const planned = treeFingerprint("main");
    expect(planned.files).toContain("old-directory/removed.md");
    expect(() => assertTreeFingerprint("main", planned.fingerprint)).not.toThrow();
  });

  test("rejects evidence after a queued checkout changes", () => {
    fixture();
    writeFileSync("kept.ts", "planned\n");
    const planned = treeFingerprint("main");
    writeFileSync("kept.ts", "changed while queued\n");
    expect(() => assertTreeFingerprint("main", planned.fingerprint)).toThrow(
      /changed after planning/,
    );
  });

  test("a full-run fingerprint needs only HEAD and dirty state", () => {
    fixture();
    writeFileSync("kept.ts", "full dirty input\n");
    const state = treeFingerprint("HEAD");
    expect(state.mergeBase).toMatch(/^[0-9a-f]{40}$/);
    expect(state.files).toContain("kept.ts");
  });

  // Windows does not deliver catchable POSIX SIGTERM to a Node child.
  // Owned Windows job cancellation and descendant joining have portable tests.
  test.skipIf(process.platform === "win32")(
    "the POSIX Nx parent forwards cancellation and exits after child cleanup",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "omnesis-nx-cancel-"));
      roots.push(root);
      const ready = join(root, "ready");
      const terminated = join(root, "terminated");
      const childScript = join(root, "child.mjs");
      const parentScript = join(root, "parent.mjs");
      writeFileSync(
        childScript,
        `import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(ready)}, "ready");
process.on("SIGTERM", () => { fs.writeFileSync(${JSON.stringify(terminated)}, "terminated"); process.exit(0); });
setInterval(() => {}, 1000);
`,
      );
      writeFileSync(
        parentScript,
        `import { execute } from ${JSON.stringify(pathToFileURL(join(originalCwd, "scripts/nx/checks.mjs")).href)};
try { process.exitCode = await execute(process.execPath, [${JSON.stringify(childScript)}]); }
catch { process.exitCode = 1; }
`,
      );
      const parent = spawn(process.execPath, [parentScript], {
        cwd: originalCwd,
        stdio: "ignore",
      });
      for (let attempt = 0; attempt < 100 && !existsSync(ready); attempt += 1) await sleep(20);
      expect(existsSync(ready)).toBe(true);
      parent.kill("SIGTERM");
      const exit = await new Promise((resolve, reject) => {
        parent.once("error", reject);
        parent.once("exit", (code, signal) => resolve({ code, signal }));
      });
      expect(exit).toEqual({ code: 1, signal: null });
      expect(readFileSync(terminated, "utf8")).toBe("terminated");
    },
  );

  test.each([false, true])(
    "the Android render validation bundle verifies tracked goldens (inherited plan: %s)",
    (inheritedPlan) => {
      if (inheritedPlan) {
        vi.stubEnv("OMNESIS_TREE_BASE", "HEAD");
        vi.stubEnv("OMNESIS_TREE_FINGERPRINT", "fixture-parent-fingerprint");
        vi.stubEnv("OMNESIS_TREE_HEAD", "fixture-parent-head");
        vi.stubEnv("OMNESIS_NATIVE_TREE_FINGERPRINT", "fixture-parent-native-fingerprint");
      }
      const root = mkdtempSync(join(tmpdir(), "omnesis-nx-native-"));
      roots.push(root);
      const output = join(root, "args.json");
      const dispatcher = join(root, "native-dispatcher.mjs");
      writeFileSync(
        dispatcher,
        `#!/usr/bin/env node
import fs from "node:fs";
fs.writeFileSync(process.env.OMNESIS_ARGS_OUTPUT, JSON.stringify(process.argv.slice(2)));
`,
      );
      chmodSync(dispatcher, 0o755);

      execFileSync(process.execPath, ["scripts/nx/run-bundle.mjs", "android-render"], {
        cwd: originalCwd,
        env: {
          ...process.env,
          // This stub verifies argv independently of the enclosing managed plan.
          OMNESIS_TREE_BASE: "",
          OMNESIS_TREE_FINGERPRINT: "",
          OMNESIS_TREE_HEAD: "",
          OMNESIS_NATIVE_TREE_FINGERPRINT: "",
          OMNESIS_ARGS_OUTPUT: output,
          OMNESIS_NATIVE_DISPATCHER: dispatcher,
        },
      });

      expect(JSON.parse(readFileSync(output, "utf8"))).toEqual([
        "run",
        "--host",
        "auto",
        "--kind",
        "android-render",
        "--checkout",
        originalCwd,
        "--",
        "--verify",
      ]);
    },
  );
});

describe("Nx query failures", () => {
  beforeEach(() => vi.stubEnv("FORCE_COLOR", "0"));
  /** A command that behaves as `script` says, with `runs` counting its starts. */
  function command(script) {
    const root = mkdtempSync(join(tmpdir(), "omnesis-nx-query-"));
    roots.push(root);
    const count = join(root, "runs");
    writeFileSync(count, "");
    const path = join(root, "query.mjs");
    writeFileSync(
      path,
      `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
appendFileSync(${JSON.stringify(count)}, "x");
const run = readFileSync(${JSON.stringify(count)}, "utf8").length;
${script}
`,
    );
    chmodSync(path, 0o755);
    return { path, runs: () => readFileSync(count, "utf8").length };
  }

  /** What `fn` throws, with stderr held back from the test output. */
  function failure(fn) {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      fn();
    } catch (error) {
      return error;
    }
    throw new Error("expected the query to fail");
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("a process that dies without a word gets one more try, and the log keeps how it ended", () => {
    const query = command(`
if (run === 1) process.kill(process.pid, "SIGKILL");
console.log(JSON.stringify(["alpha"]));
`);
    const warned = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    expect(jsonCommand(query.path, ["show"])).toEqual(["alpha"]);

    expect(query.runs()).toBe(2);
    const warning = warned.mock.calls.map(([text]) => String(text)).join("");
    if (process.platform === "win32") expect(warning).toMatch(/show exited [1-9]\d*/u);
    else expect(warning).toContain(`${query.path} show was killed by SIGKILL`);
    expect(warning).toContain("Trying once more.");
  });

  test("a second silent death fails, naming how it ended on the first line", () => {
    const query = command(`process.exit(7);`);

    const error = failure(() => jsonCommand(query.path, ["show"]));

    expect(query.runs()).toBe(2);
    expect(error.message.split("\n")[0]).toBe(`${query.path} show exited 7`);
  });

  test("what a failure printed on stdout reaches the error", () => {
    const query = command(`
console.log("The current directory is not part of a workspace.");
process.exit(1);
`);

    const error = failure(() => jsonCommand(query.path, ["show"]));

    expect(error.message).toContain("stdout:\nThe current directory is not part of a workspace.");
  });

  test("a failure the command explains on stderr is not tried again", () => {
    const query = command(`
console.error("Failed to process project graph.");
process.exit(1);
`);

    const error = failure(() => jsonCommand(query.path, ["show"]));

    expect(query.runs()).toBe(1);
    expect(error.message).toContain("stderr:\nFailed to process project graph.");
  });

  test("a command that cannot start says so and is not tried again", () => {
    const missing = join(tmpdir(), "omnesis-nx-query-missing", "nx");

    const error = failure(() => jsonCommand(missing, ["show"]));

    expect(error.message).toContain(`${missing} show could not run:`);
    expect(error.message).toContain("ENOENT");
    expect(process.stderr.write).not.toHaveBeenCalledWith(
      expect.stringContaining("Trying once more."),
    );
  });

  /** A stand-in for the affected-projects child that names one project per file. */
  const answering = `
process.on("disconnect", () => process.exit(0));
process.on("message", ({ id, files }) => process.send({ id, projects: files.map((file) => "owner:" + file) }));
process.send({ ready: true });
`;

  test("an affected child that dies without a word is started once more", async () => {
    const query = command(`if (run === 1) process.kill(process.pid, "SIGKILL");\n${answering}`);
    const warned = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const graph = new AffectedProjects(query.path);
    try {
      expect(await graph.query(["kept.ts"])).toEqual(["owner:kept.ts"]);
      expect(await graph.query(["renamed.ts"])).toEqual(["owner:renamed.ts"]);
    } finally {
      graph.close();
    }
    expect(query.runs()).toBe(2);
    const warning = warned.mock.calls.map(([text]) => String(text)).join("");
    if (process.platform === "win32") expect(warning).toMatch(/exited [1-9]\d*/u);
    else expect(warning).toContain(`${query.path} was killed by SIGKILL`);
    expect(warning).toContain("Trying once more.");
  });

  test("a second silent death of the affected child fails its queries", async () => {
    const query = command(`process.exit(7);`);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const graph = new AffectedProjects(query.path);
    const error = await graph.query(["kept.ts"]).catch((failure) => failure);
    expect(query.runs()).toBe(2);
    expect(error.message.split("\n")[0]).toBe(`${process.execPath} ${query.path} exited 7`);
    await expect(graph.query(["kept.ts"])).rejects.toBe(error);
  });

  test("an affected child that explains its failure on stderr is not started again", async () => {
    const query = command(`console.error("Failed to process project graph."); process.exit(1);`);
    const graph = new AffectedProjects(query.path);
    const error = await graph.query(["kept.ts"]).catch((failure) => failure);
    expect(query.runs()).toBe(1);
    expect(error.message).toContain("stderr:\nFailed to process project graph.");
  });

  test("output that is not JSON is not tried again", () => {
    const query = command(`console.log("not json");`);

    const error = failure(() => jsonCommand(query.path, ["show"]));

    expect(error).toBeInstanceOf(SyntaxError);
    expect(query.runs()).toBe(1);
  });
});
