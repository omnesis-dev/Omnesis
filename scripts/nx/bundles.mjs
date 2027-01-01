// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDesktopNativeContract, isGatewayHttpContract } from "./desktop-native-inputs.mjs";

const e2eRoot = "packages/collector/src/e2e";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import picomatch from "picomatch";

export const bundles = {
  "desktop-account": { kind: "e2e", tests: ["desktop-account.e2e.test.ts"] },
  "desktop-pages": {
    kind: "e2e",
    tests: ["desktop-pages.e2e.test.ts", "desktop-sign-in.e2e.test.ts"],
  },
  "desktop-runtime": {
    kind: "e2e",
    tests: [
      "desktop-runtime.e2e.test.ts",
      "desktop-restore.e2e.test.ts",
      "desktop-held-update.e2e.test.ts",
      "released-collector-current-gateway.e2e.test.ts",
      "released-gateway-current-collector.e2e.test.ts",
    ],
  },
  "source-lifecycle": {
    kind: "e2e",
    tests: [
      "*lifecycle*.e2e.test.ts",
      "multi-*.e2e.test.ts",
      "source-*.e2e.test.ts",
      "older-pictures-described.e2e.test.ts",
      "older-pictures-interrupted.e2e.test.ts",
      "*lease*.e2e.test.ts",
      "*replica*.e2e.test.ts",
      "*replicated*.e2e.test.ts",
      "*partitioned*.e2e.test.ts",
      "*handoff*.e2e.test.ts",
      "device-*.e2e.test.ts",
      "phone-cursor-authority.e2e.test.ts",
      "phone-analytics-accounts.e2e.test.ts",
      "things-multi-device.e2e.test.ts",
      "needs-auth-reminder.e2e.test.ts",
      "permission-remediation.e2e.test.ts",
      "self-identity-registry.e2e.test.ts",
      "snapshot-absence*.e2e.test.ts",
      "sync-tombstone-cascade.e2e.test.ts",
      "structured-claims.e2e.test.ts",
      "state-migration.e2e.test.ts",
      "keyed-migrations-upgrade.e2e.test.ts",
      "storage-management.e2e.test.ts",
      "storage-resume.e2e.test.ts",
      "auth-challenge.e2e.test.ts",
      "old-collector-wire.e2e.test.ts",
      "managed-upgrade-compat.e2e.test.ts",
      "new-collector-old-gateway.e2e.test.ts",
    ],
  },
  "search-graph": {
    kind: "e2e",
    tests: [
      "*search*.e2e.test.ts",
      "image-captions.e2e.test.ts",
      "image-captions-bad-server.e2e.test.ts",
      "image-understanding-lab.e2e.test.ts",
      "image-captions-interrupted.e2e.test.ts",
      "shared-pictures.e2e.test.ts",
      "same-picture-links.e2e.test.ts",
      "older-pictures-described.e2e.test.ts",
      "golden-corpus.e2e.test.ts",
      "adjacency-retrieval.e2e.test.ts",
      "*graph*.e2e.test.ts",
      "*link*.e2e.test.ts",
      "*identity*.e2e.test.ts",
      "people-*.e2e.test.ts",
      "merge-*.e2e.test.ts",
      "near-dup*.e2e.test.ts",
      "temporal-*.e2e.test.ts",
      "embed*.e2e.test.ts",
      "lexical-*.e2e.test.ts",
      "*-keyword-*.e2e.test.ts",
    ],
  },
  "agent-brain-watch": {
    kind: "e2e",
    tests: [
      "agent-*.e2e.test.ts",
      "*-agent.e2e.test.ts",
      "brain-*.e2e.test.ts",
      "transcript-publication.e2e.test.ts",
      "decision-*.e2e.test.ts",
      "briefs-*.e2e.test.ts",
      "interactive-memory.e2e.test.ts",
      "omnesis-chat.e2e.test.ts",
      "operator-instructions.e2e.test.ts",
      "task-conversation.e2e.test.ts",
      "replay-scenarios.e2e.test.ts",
      "mcp-*.e2e.test.ts",
      // Source filters: what an external agent may read under a filter, and
      // the per-account details and lists it is decided by.
      "filter-*.e2e.test.ts",
      "watch-*.e2e.test.ts",
      "japan-trip-deep-research.e2e.test.ts",
    ],
  },
  "browser-capture": {
    kind: "e2e",
    tests: ["browser-*.e2e.test.ts"],
  },
  portal: {
    kind: "e2e",
    tests: ["portal.e2e.test.ts"],
  },
  // Gateways set up in different ways, each offering pairing addresses the
  // suite then really uses.
  "pairing-addresses": {
    kind: "e2e",
    tests: ["pairing-addresses-*.e2e.test.ts"],
  },
  "ingestion-providers": {
    kind: "e2e",
    tests: [
      "apple-*.e2e.test.ts",
      "bank-bridges.e2e.test.ts",
      "coinbase.e2e.test.ts",
      "finance.e2e.test.ts",
      "github-source.e2e.test.ts",
      "granola.e2e.test.ts",
      "immich-*.e2e.test.ts",
      "local-files-deletions.e2e.test.ts",
      "local-files-pictures.e2e.test.ts",
      "maildir.e2e.test.ts",
      "onedrive.e2e.test.ts",
      "outlook-calendar.e2e.test.ts",
      "plaid.e2e.test.ts",
      "telegram-*.e2e.test.ts",
      "slack-*.e2e.test.ts",
      "quo-*.e2e.test.ts",
      "kondo-*.e2e.test.ts",
      "beeper-*.e2e.test.ts",
      "whatsapp-*.e2e.test.ts",
      "attachments.e2e.test.ts",
      "ocr.e2e.test.ts",
      "pipeline.e2e.test.ts",
      "synth-*.e2e.test.ts",
      "transcribe.e2e.test.ts",
      "transcription-vocabulary.e2e.test.ts",
      "voice-notes.e2e.test.ts",
      "share-notes.e2e.test.ts",
      "shared-pictures.e2e.test.ts",
      "same-picture-links.e2e.test.ts",
      "recordings.e2e.test.ts",
      "mobile-source-modes.e2e.test.ts",
      "local-transcripts-multi-device.e2e.test.ts",
      "packages/providers/**/*.e2e.test.ts",
    ],
  },
  "security-notifications": {
    kind: "e2e",
    tests: [
      "answer-boundary.e2e.test.ts",
      "answer-live-transcript.e2e.test.ts",
      "approval-hook.e2e.test.ts",
      "approval-hook-watches.e2e.test.ts",
      "notification-queue.e2e.test.ts",
      "push-transport-selection.e2e.test.ts",
      "relay-push.e2e.test.ts",
      "cloud-relay.e2e.test.ts",
      "cloud-relay-failclosed.e2e.test.ts",
      "cloud-relay-recovery.e2e.test.ts",
      "cloud-relay-proxy-protocol.e2e.test.ts",
      "account-enrollment-*.e2e.test.ts",
      "account-deletion.e2e.test.ts",
      "relay-address-pairing.e2e.test.ts",
      "relay-probe-backoff.e2e.test.ts",
      "content-protection-upgrade.e2e.test.ts",
      "secure-storage*.e2e.test.ts",
      "sidecar-encryption.e2e.test.ts",
      "tofu.e2e.test.ts",
      "reverse-proxy.e2e.test.ts",
      "cloudflare-access.e2e.test.ts",
      "mobile-permission-health.e2e.test.ts",
      "restart-durability.e2e.test.ts",
    ],
  },
  // The gateway's own Tailscale device on a private test tailnet; needs Go.
  "tailscale-embed": {
    kind: "e2e",
    tests: ["tailscale-embed*.e2e.test.ts"],
  },
  "gateway-core": {
    kind: "e2e",
    tests: [
      "access-connections.e2e.test.ts",
      "advanced.e2e.test.ts",
      "analytics-row-key.e2e.test.ts",
      "cli.e2e.test.ts",
      "collector-parent-shutdown.e2e.test.ts",
      "windows-process-snapshot.e2e.test.ts",
      "sources-add-cli.e2e.test.ts",
      "sign-in-several-accounts.e2e.test.ts",
      "declared-edges.e2e.test.ts",
      "fleet-update.e2e.test.ts",
      "fleet-update-agent-restart.e2e.test.ts",
      "portal-fleet-host-update.e2e.test.ts",
      "harness-plugin-conformance.e2e.test.ts",
      "websocket.e2e.test.ts",
      "phone-region.e2e.test.ts",
      "scheduler-heartbeat.e2e.test.ts",
      "gateway-startup.e2e.test.ts",
      "sign-in-return.e2e.test.ts",
      "sign-in-cli.e2e.test.ts",
      "gateway-lifecycle.e2e.test.ts",
      "cut-off-upload.e2e.test.ts",
      "installation-telemetry.e2e.test.ts",
      "backup-history-disk-floor.e2e.test.ts",
      "backup-chat-catalog.e2e.test.ts",
      "restore-preserved-history.e2e.test.ts",
      "packages/gateway/**/*.e2e.test.ts",
      "packages/cli/**/*.e2e.test.ts",
    ],
  },
  "ios-logic": { kind: "native", nativeKind: "ios-logic" },
  "macos-logic": { kind: "native", nativeKind: "macos-logic" },
  "macos-test": { kind: "native", nativeKind: "macos-test" },
  "macos-build": { kind: "native", nativeKind: "macos-build" },
  "ios-snapshot": { kind: "native", nativeKind: "ios-snapshot" },
  "android-logic": { kind: "native", nativeKind: "android-logic" },
  "android-render": { kind: "native", nativeKind: "android-render" },
  "ios-build": { kind: "native", nativeKind: "ios-build" },
  "android-build": { kind: "native", nativeKind: "android-build" },
  "ios-e2e": { kind: "native", nativeKind: "ios-e2e" },
  "android-e2e": { kind: "native", nativeKind: "android-e2e" },
};

export const allE2EBundles = Object.keys(bundles).filter((name) => bundles[name].kind === "e2e");
export const allNativeBundles = Object.keys(bundles).filter(
  (name) => bundles[name].kind === "native",
);

export function repositoryE2ETests() {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*e2e.test.ts"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter(Boolean)
    .filter(existsSync)
    .sort();
}

export function bundleTestArgs(name, candidates = repositoryE2ETests()) {
  const patterns = (bundles[name]?.tests ?? []).map((pattern) =>
    pattern.includes("/") ? pattern : `${e2eRoot}/${pattern}`,
  );
  const match = picomatch(patterns);
  return candidates.filter(match);
}

export function uncoveredE2ETests() {
  const candidates = repositoryE2ETests();
  const covered = new Set(allE2EBundles.flatMap((name) => bundleTestArgs(name, candidates)));
  return candidates.filter((file) => !covered.has(file));
}

const nativeBridgeBundles = new Map([
  ["scripts/macos-logic.sh", "macos-logic"],
  ["scripts/macos-test.sh", "macos-test"],
  ["scripts/ios-logic.sh", "ios-logic"],
  ["scripts/ios-snapshot.sh", "ios-snapshot"],
  ["scripts/run-ios-e2e.sh", "ios-e2e"],
  ["scripts/android-logic.sh", "android-logic"],
  ["scripts/android-render.sh", "android-render"],
  ["scripts/run-android-e2e.sh", "android-e2e"],
  ["scripts/ci/android-sign-in-e2e.sh", "android-e2e"],
]);

// Words that name the gateway wire the iOS and Android apps decode: routes,
// DTOs, the device WebSocket, pairing and the protocol gates. They match whole
// path segments or words of a file name, so `views`, `browse` or `workflows`
// is not `ws`.
const nativeWireWords = new Set([
  "ws",
  "http",
  "protocol",
  "protocols",
  "dto",
  "dtos",
  "pairing",
  "device",
  "devices",
  "route",
  "routes",
  "wire",
  "compat",
]);
// Wire contracts whose names carry none of those words: push payloads, the
// tool-card table, cross-device auth-flow events and share receipts.
const nativeWireFiles =
  /^packages\/(?:core\/src\/(?:push\/|agent-tool-cards\.ts$)|gateway\/src\/(?:auth-flows\.ts$|shares\/service\.ts$))/;

/**
 * Whether a change can alter what a native client decodes. The portal is not a
 * native client, and a test-only change cannot break a client's decoding.
 */
function isNativeWire(path) {
  if (isGatewayHttpContract(path)) return true;
  if (!/^packages\/(?:core|types|gateway-client|gateway)\//.test(path)) return false;
  if (path.startsWith("packages/gateway/portal/") || /\.test\.[cm]?[jt]sx?$/.test(path))
    return false;
  return (
    nativeWireFiles.test(path) ||
    path
      .split("/")
      .slice(2)
      .some((segment) => segment.split(/[-_.]/).some((word) => nativeWireWords.has(word)))
  );
}

/** The gateway's own Tailscale device: its helper, gateway module, routes, CLI and tests. */
function isTailscaleEmbed(path) {
  return (
    path.startsWith("packages/tailnet-helper/") ||
    path.startsWith("packages/gateway/src/tailscale-embed") ||
    path === "packages/gateway/src/http/routes/tailscale.ts" ||
    path === "packages/core/src/tailscale-embed-wire.ts" ||
    /^packages\/cli\/src\/(?:commands\/)?tailscale/.test(path) ||
    /^packages\/collector\/src\/e2e\/(?:tailnet-harness\.ts|fixture-pki\.ts|tailscale-embed)/.test(
      path,
    ) ||
    path.startsWith("scripts/tailnet-test/") ||
    path.startsWith("scripts/tailnet-helper/")
  );
}

// Exact desktop runtime factory inputs; unrelated tooling does not reserve a Mac.
const desktopRuntimeBuildInputs = new Set(
  [
    "analytics-build.json",
    "analytics-native-fixture.mjs",
    "analytics-notices.mjs",
    "analytics-sources.mjs",
    "arguments.mjs",
    "assemble-app.mjs",
    "bridge-probe.mjs",
    "build-analytics.mjs",
    "codex-notices.mjs",
    "distribute.mjs",
    "native-dependency-assets.mjs",
    "native-check.mjs",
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
  ].map((path) => `scripts/desktop/${path}`),
);

const areas = [
  { test: (p) => p.startsWith("packages/cloud-relay/"), bundles: ["security-notifications"] },
  { test: isTailscaleEmbed, bundles: ["tailscale-embed"] },
  {
    // The test PKI and the account-enrollment harness serve the relay's suites too.
    test: (p) =>
      /^packages\/collector\/src\/e2e\/(?:fixture-pki|account-enrollment-harness)\.ts$/.test(p),
    bundles: ["security-notifications"],
  },
  {
    test: (p) =>
      /packages\/(?:core|platform|types|config|source-sdk|gateway-client)\/src\//.test(p),
    bundles: ["gateway-core"],
  },
  { test: (p) => p.startsWith("ios/"), bundles: ["ios-logic"] },
  {
    test: (p) =>
      p.startsWith("packages/cli/src/desktop/") ||
      p === "packages/cli/src/commands/desktop.ts" ||
      p.startsWith("packages/collector/src/e2e/desktop-runtime") ||
      p.startsWith("packages/collector/src/e2e/desktop-restore") ||
      p.startsWith("packages/collector/src/e2e/desktop-held-update") ||
      p.startsWith("packages/collector/src/e2e/desktop-account") ||
      p.startsWith("scripts/desktop/test-account") ||
      p === "scripts/desktop/account-test.Dockerfile",
    bundles: ["desktop-runtime", "desktop-account"],
  },
  {
    test: (p) =>
      p.startsWith("scripts/desktop/test-released-peer-container") ||
      p === "packages/collector/src/e2e/released-peer-fixture.ts" ||
      p === "packages/collector/src/e2e/released-collector-current-gateway.e2e.test.ts" ||
      p === "packages/collector/src/e2e/released-gateway-current-collector.e2e.test.ts",
    bundles: ["desktop-runtime"],
  },
  {
    // The Linux and Windows applications check every answer they read from the gateway.
    test: (p) =>
      (p.startsWith("packages/desktop-ui/src/") && !p.endsWith(".test.ts")) || isNativeWire(p),
    bundles: ["desktop-pages"],
  },
  {
    test: (p) => p.startsWith("desktop/src/Omnesis.Desktop.MacOS/"),
    bundles: ["macos-logic", "macos-test"],
  },
  { test: isDesktopNativeContract, bundles: ["macos-logic", "macos-test"] },
  {
    test: (p) =>
      /^scripts\/desktop\/(?:native-check(?:\.test)?|prepare-node-test-fixture|node-test-fixture\.test)\.mjs$/.test(
        p,
      ),
    bundles: ["macos-logic", "macos-test"],
  },
  {
    test: (p) => desktopRuntimeBuildInputs.has(p),
    bundles: ["macos-build"],
  },
  {
    test: (p) => p.startsWith("ios/") && /(?:UI|View|Screen|Snapshot|Preview)/.test(p),
    bundles: ["ios-snapshot"],
  },
  {
    test: (p) =>
      p.startsWith("ios/") &&
      /(?:project\.yml|\.xcconfig|Info\.plist|Package\.swift|GatewayLiveE2E)/.test(p),
    bundles: ["ios-build", "ios-e2e"],
  },
  {
    test: (p) => /^ios\/Sources\/(?:Omnesis\/Share\/|OmnesisShareExtension\/)/.test(p),
    bundles: ["ios-snapshot", "ios-e2e"],
  },
  {
    test: (p) => /^ios\/UITests\/(?:ShareSender|ShareJourneyTests)\//.test(p),
    bundles: ["ios-e2e"],
  },
  { test: (p) => p.startsWith("android/"), bundles: ["android-logic"] },
  {
    test: (p) => p.startsWith("android/app/src/main/kotlin/dev/omnesis/android/share/"),
    bundles: ["android-render", "android-e2e"],
  },
  {
    test: (p) => p.startsWith("android/") && /(?:ui|screen|compose|screenshot)/i.test(p),
    bundles: ["android-render"],
  },
  {
    test: (p) =>
      p.startsWith("android/") &&
      /(?:build\.gradle|settings\.gradle|AndroidManifest|androidTest)/.test(p),
    bundles: ["android-build", "android-e2e"],
  },
  {
    // Both live lanes boot their gateway beside this fixture and pair through this helper.
    test: (p) =>
      p.startsWith("packages/collector/src/e2e/native-live-") ||
      /^scripts\/ci\/native-(?:live-fixture\.sh|e2e-pair\.mjs)$/.test(p),
    bundles: ["ios-e2e", "android-e2e"],
  },
  {
    test: (p) => /^android\/(?:.*\/transport\/e2e|sign-in-tests)\//.test(p),
    bundles: ["android-e2e"],
  },
  { test: (p) => p.startsWith("extension/"), bundles: ["browser-capture"] },
  {
    // Which addresses are offered to a device or an agent, and what is said of each.
    test: (p) =>
      p.startsWith("packages/gateway/src/remote-access/") ||
      p.startsWith("packages/gateway/src/tls-lifecycle/") ||
      /^packages\/gateway\/src\/access\/(?:agent-addresses|served-by-gateway|oauth-urls)\./.test(
        p,
      ) ||
      /^packages\/gateway\/src\/http\/(?:services\/PairingQrService|routes\/admin\/(?:devices|pairing))\./.test(
        p,
      ) ||
      /^packages\/gateway\/portal\/js\/views\/(?:devices\.|access\/(?:agent-location|client-setup|connect-dialog|public-address)\.)/.test(
        p,
      ) ||
      /^packages\/cli\/src\/commands\/(?:pair|devices|phone-pairing)\./.test(p) ||
      /^packages\/collector\/src\/e2e\/(?:pairing-address-checks|fictional-internet|fake-host-tailscale)\./.test(
        p,
      ),
    bundles: ["pairing-addresses"],
  },
  {
    test: (p) =>
      p.startsWith("packages/gateway/portal/") ||
      p.startsWith("packages/gateway/src/share-links/") ||
      isGatewayHttpContract(p),
    bundles: ["portal"],
  },
  {
    test: isNativeWire,
    bundles: ["ios-logic", "android-logic", "ios-e2e", "android-e2e"],
  },
  {
    test: (p) =>
      p.startsWith("packages/") &&
      !isTailscaleEmbed(p) &&
      /(?:search|embed|indexer|search-index|ranking|people|identity|graph|link|temporal|near-dup|caption|previews)/.test(
        p,
      ),
    bundles: ["search-graph"],
  },
  {
    // The subscription runtime services admit and run agent turns, though their
    // paths name no agent.
    test: (p) =>
      (p.startsWith("packages/") && /(?:brain|brief|watch|agent|mcp|memory|replay)/.test(p)) ||
      /^packages\/gateway\/src\/models\/(?:codex|claude-code)-/.test(p),
    bundles: ["agent-brain-watch"],
  },
  {
    test: (p) =>
      p.startsWith("packages/") &&
      /(?:notification|push|privacy|permission|auth|security|secret|encrypt|tofu|approval-hook)/.test(
        p,
      ),
    bundles: ["security-notifications"],
  },
  {
    test: (p) => p.startsWith("packages/providers/") || p.startsWith("packages/providers-synth/"),
    bundles: ["ingestion-providers", "source-lifecycle"],
  },
  {
    // The share and OCR round trips live in ingestion, even when a parser,
    // upload route or receipt change doesn't touch a collector.
    test: (p) =>
      p.startsWith("packages/attachments/src/") ||
      /^packages\/gateway\/src\/(?:shares\/|share-links\/|http\/(?:routes\/shares|schemas\/notes)\.ts$)/.test(
        p,
      ),
    bundles: ["ingestion-providers"],
  },
  {
    // The gateway's own audio intake: recorded conversations, transcription and
    // voice notes, whose E2E suites sit in the ingestion bundle.
    test: (p) =>
      /^packages\/gateway\/src\/.*(?:recordings|transcrib|transcription|voice-notes)/.test(p),
    bundles: ["ingestion-providers"],
  },
  {
    test: (p) =>
      p.startsWith("packages/") &&
      /(?:source|sync|collector|device|lease|replica|membership|ownership|cursor|snapshot)/.test(p),
    bundles: ["source-lifecycle"],
  },
  {
    test: (p) =>
      (p.startsWith("packages/gateway/") && !p.startsWith("packages/gateway/portal/")) ||
      p.startsWith("packages/collector/") ||
      p.startsWith("packages/cli/"),
    bundles: ["gateway-core"],
  },
];

export function behavioralBundles(files) {
  const selected = new Set();
  for (const file of files) {
    // Narrative and repository-maintenance text can mention a subsystem without
    // changing it. Do not turn docs/brain.md into a Brain E2E request merely
    // because the path contains the word "brain".
    if (
      /^(?:docs|website|\.claude|\.agents|\.changeset)\//.test(file) ||
      /(?:^|\/)(?:CHANGELOG|README)\.md$/.test(file) ||
      /^(?:AGENTS|CLAUDE|README|CONTRIBUTING|ARCHITECTURE|SECURITY|SUPPORT|CODE_OF_CONDUCT|CHANGELOG|CLA|LICENSE|THIRD_PARTY_NOTICES|TRADEMARKS|TELEMETRY)\.md$/.test(
        file,
      )
    )
      continue;
    const nativeBundle = nativeBridgeBundles.get(file);
    if (nativeBundle) {
      selected.add(nativeBundle);
      continue;
    }
    // A changed E2E suite runs in the bundle that owns it, whatever its path says.
    if (file.endsWith(".e2e.test.ts"))
      for (const name of allE2EBundles) if (bundleTestArgs(name, [file]).length) selected.add(name);
    for (const area of areas)
      if (area.test(file)) area.bundles.forEach((name) => selected.add(name));
  }
  return [...selected].sort();
}
