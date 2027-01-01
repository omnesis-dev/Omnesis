// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { basename } from "node:path";
import { runCheckCommand } from "../lib/check-process.mjs";
import { ownedProcessCleanupReceipt } from "../../packages/platform/src/owned-process-cleanup.ts";

/** Installation is outside the Windows runtime compatibility contract. */
export const INSTALLER_TEST_EXCLUSIONS = [
  {
    pattern: "packages/cli/src/update/build-heap-install-shell.test.ts",
    reason: "POSIX installer shell parity; portable build policy remains covered",
  },
  {
    pattern: "packages/cli/src/update/source-launcher-install-shell.test.ts",
    reason:
      "POSIX installer/frontdoor execution; portable renderer and Node lock logic remain covered",
  },
  { pattern: "scripts/install-e2e/**", reason: "Installer acceptance harness and its fixtures" },
  { pattern: "scripts/release/install-sh-*.test.mjs", reason: "POSIX shell installer behavior" },
  { pattern: "scripts/release/install-e2e-gate.test.mjs", reason: "Installer release gate" },
  {
    pattern: "scripts/release/installer-cli-contract.test.mjs",
    reason: "Shell installer CLI contract",
  },
  {
    pattern: "scripts/release/hardened-gateway-sh.test.mjs",
    reason: "Linux hardened installer script",
  },
  { pattern: "scripts/release/docker-install-context.test.mjs", reason: "Docker installer layout" },
];

// PRs keep native boundaries and runtime integration coverage. Expensive CLI
// and service decision matrices run in the complete daily/manual unit lane.
export const FOCUSED_UNIT_FILES = [
  "scripts/instance-token.test.mjs",
  "packages/gateway/src/http/routes/admin/managed-installation.test.ts",
  "packages/core/src/source-build-identity.test.ts",
  "packages/cli/src/commands/update.test.ts",
  "scripts/release/stage-runtime.test.mjs",
  "packages/gateway/src/data/migration-import-order.test.ts",
  "packages/providers/whatsapp/src/credential-state.test.ts",
  // OS temporary paths, shell interpreters, file URLs and native private-file assertions.
  "packages/gateway/src/http/routes/admin/sync-now.test.ts",
  "packages/gateway/src/previews/store.test.ts",
  "packages/gateway/src/search/lexical-index-service.test.ts",
  "packages/gateway/src/storage/retention.test.ts",
  "packages/gateway/src/http/routes/document-previews.test.ts",
  "packages/gateway/src/http/routes/web-capture-policy.test.ts",
  "packages/gateway/src/http/services/AnalyticsService.snapshot-binding.test.ts",
  "packages/gateway/src/http/routes/browser-extension-contract.test.ts",
  "packages/core/src/gateway-access.test.ts",
  "packages/providers/apple/src/imessage-preview-ledger.test.ts",
  "packages/providers/slack/src/bridge.test.ts",
  "packages/providers/slack/src/bridge-transport.test.ts",
  "scripts/ci/ios-trust-asset-block.test.mjs",

  "scripts/ci/production-network.test.mjs",
  "scripts/ci/production-dns-proxy.test.mjs",
  "packages/config/src/dotenv-writer.test.ts",
  "packages/config/src/load-dotenv.test.ts",
  "packages/config/src/dotenv-bootstrap.test.ts",
  "packages/core/src/owned-process-cleanup.test.ts",
  "packages/core/src/update-lock-publication.test.ts",
  "scripts/lib/check-process.test.mjs",
  "scripts/run-e2e-status.test.mjs",
  "packages/cli/src/commands/status-json.test.ts",
  "packages/collector/src/owned-process-shutdown.test.ts",
  "packages/collector/src/source-ws-handlers.test.ts",
  "packages/collector/src/source-ws-handlers.auth-begin.test.ts",
  "packages/collector/src/source-ws-handlers.ownership.test.ts",
  "packages/collector/src/source-ws-handlers.physical-ownership.test.ts",
  "packages/collector/src/doctor-deadlines.test.ts",
  "packages/collector/src/e2e/e2e-owned-process.test.ts",
  "packages/collector/src/e2e/portable-tailnet-actor.test.ts",
  "packages/collector/src/e2e/tailnet-machine-env.test.ts",
  "packages/collector/src/e2e/tailnet-fixture-cleanup.test.ts",
  "packages/cli/src/tailscale-join.test.ts",
  "packages/collector/src/e2e/connect-process.test.ts",
  "packages/collector/src/e2e/e2e-buffered-command.test.ts",
  "packages/collector/src/e2e/multi-collector-harness-cleanup.test.ts",
  "packages/collector/src/e2e/synth-harness.test.ts",
  "packages/core/src/config-private-cleanup.test.ts",
  "packages/core/src/secret-file-cache.test.ts",
  "packages/collector/src/auth-subprocess-env.test.ts",
  "packages/gateway/src/tailscale-embed/caller.test.ts",
  "packages/gateway/src/tailscale-embed/helper-binary.test.ts",
  "packages/gateway/src/tailscale-embed/join-requests.test.ts",
  "packages/gateway/src/tailscale-embed/notifier.test.ts",
  "packages/gateway/src/tailscale-embed/protocol.test.ts",
  "packages/gateway/src/tailscale-embed/service.integration.test.ts",
  "packages/gateway/src/tailscale-embed/service.gateway-certificate.test.ts",
  "packages/gateway/src/tailscale-embed/service.ownership.test.ts",
  "packages/gateway/src/tailscale-embed/settings.test.ts",
  "packages/gateway/src/tailscale-embed/socket-server.test.ts",
  "packages/gateway/src/tailscale-embed/supervisor.test.ts",
  "packages/collector/src/auth-process.test.ts",
  "packages/collector/src/auth-subprocess-ownership.test.ts",
  "packages/platform/src/windows-private-owner-rights.windows.test.ts",
  "packages/agent-integration/src/hermes-windows-bridge.test.ts",
  "packages/platform/src/windows-private-repair-streams.windows.test.ts",
  "packages/cloud-relay/src/private-inputs.test.ts",
  "packages/cloud-relay/src/management-ownership-boundaries.test.ts",
  "packages/cloud-relay/src/dns-broker-node.test.ts",
  "packages/cloud-relay/src/dns-broker-registry.test.ts",
  "packages/cloud-relay/src/gateway-integration.test.ts",
  "packages/cloud-relay/src/recovery-authority.test.ts",
  "packages/core/src/update-lock.test.ts",
  "packages/core/src/update-lock-child-join.test.ts",
  "packages/platform/src/windows-storage-directory.windows.test.ts",
  "packages/relay/src/store.windows.test.ts",
  "packages/relay/src/windows-storage.test.ts",
  "packages/relay/src/store.test.ts",
  "packages/relay/src/credentials.test.ts",
  "packages/relay/src/admin.test.ts",
  "packages/relay/src/carriers/carriers.test.ts",
  "packages/cloud-relay/src/google-credentials.test.ts",
  "packages/cloud-relay/src/google-commands.test.ts",
  "packages/cloud-relay/src/paired-device-storage.test.ts",
  "packages/cloud-relay/src/device-key-file.test.ts",
  "packages/cloud-relay/src/runtime.test.ts",
  "packages/cloud-relay/src/runtime-key.test.ts",
  "packages/cloud-relay/src/runtime-acme.test.ts",
  "packages/cli/src/command-display.test.ts",
  "packages/cli/src/commands/connect.integration.test.ts",
  "packages/collector/src/e2e/windows-tree-drain.test.ts",
  "scripts/ci/test-shell.test.mjs",
  "scripts/pii-scan.test.mjs",
  "packages/gateway/src/disk-usage-identity.test.ts",
  "packages/gateway/src/storage/accounting-io.test.ts",
  "packages/gateway/src/storage/physical-accounting.test.ts",
  "packages/gateway/src/workers/search-pool.respawn.test.ts",
  "packages/gateway/src/indexer/usearch-validation.test.ts",
  "packages/core/src/default-config-dir.test.ts",
  "packages/core/src/sqlite-snapshot-races.test.ts",
  "packages/gateway/src/sqlite-windows-wal-recovery.test.ts",
  "packages/gateway/src/near-dupes/NearDupDfStagingWorker.test.ts",
  "packages/gateway/src/near-dupes/cpu-signing-equivalence.test.ts",
  "packages/core/src/sqlite-snapshot.test.ts",
  "packages/core/src/collector-pairing-state.test.ts",
  "evals/briefs/src/deepseek-lane.test.ts",
  "packages/types/src/temporal-vocabulary.test.ts",
  "packages/eval/src/suite.test.ts",
  "packages/cli/src/commands/uninstall.test.ts",
  "packages/cli/src/uninstall/path-containment.test.ts",
  "packages/gateway/src/disk-usage.test.ts",
  "packages/cli/src/update/source-launcher.test.ts",
  "packages/cli/src/update/build-heap.test.ts",
  "packages/providers/whatsapp/src/factory-cleanup.test.ts",
  "packages/agent/src/codex-private-state.test.ts",
  // Managed Codex: the pinned program, its sign-in storage and its isolated policy.
  "packages/agent/src/codex-diagnostics.test.ts",
  "packages/agent/src/codex-managed-auth.test.ts",
  "packages/agent/src/codex-managed-model-catalog.test.ts",
  "packages/agent/src/codex-managed-model-discovery.test.ts",
  "packages/agent/src/codex-managed-native-command.test.ts",
  "packages/agent/src/codex-managed-process.test.ts",
  "packages/core/src/codex-paths.test.ts",
  "packages/core/src/managed-background-nearby-invocation.test.ts",
  "packages/core/src/managed-background-rebind.test.ts",
  "packages/core/src/managed-background.test.ts",
  "packages/core/src/managed-data-authority.test.ts",
  "packages/gateway/src/models/codex-auth-removal.test.ts",
  "packages/gateway/src/models/codex-managed-auth.test.ts",
  "packages/platform/src/windows-private-traversal.windows.test.ts",
  "packages/agent/src/codex-runtime-pool.test.ts",
  "packages/gateway/src/models/codex-generation-supervisor.test.ts",
  "packages/gateway/src/models/claude-code-service.test.ts",
  "packages/gateway/src/models/codex-runtime-updater.test.ts",
  "packages/gateway/src/agent/conversation-store.test.ts",
  "packages/gateway/src/storage/history-cleanup.test.ts",
  "packages/gateway/src/storage/history-cleanup-writer.test.ts",
  "packages/gateway/src/content-protection-history.test.ts",
  "packages/gateway/src/restore/auxiliary-entry.test.ts",
  "packages/gateway/src/restore/conversation-history.test.ts",
  "packages/gateway/src/restore/conversation-process.test.ts",
  "packages/gateway/src/restore/entry-main.test.ts",
  "packages/gateway/src/restore/index.test.ts",
  "packages/gateway/src/restore/process-launcher.test.ts",
  "packages/gateway/src/restore/secret-entry.test.ts",
  "packages/core/src/artifact-stream-reader.test.ts",
  "packages/gateway/src/restore/main-database.test.ts",
  "packages/gateway/src/restore/auxiliary-watch.test.ts",
  "packages/gateway/src/workers/io-worker-async.test.ts",
  "packages/gateway/src/tls.test.ts",
  "packages/gateway/src/tls-lifecycle/service.test.ts",
  "packages/gateway/src/tls-lifecycle/persistence.test.ts",
  "packages/gateway/src/owned-process-shutdown-fence.test.ts",
  "packages/core/src/backup-layout.test.ts",
  "packages/gateway/src/privacy/policy-store.test.ts",
  "packages/gateway/src/instructions/store.test.ts",
  "packages/gateway/src/http/routes/instructions.test.ts",
  "packages/gateway/src/data/repositories/TokenRepository.test.ts",
  "packages/gateway/src/models/codex-runtime-installer.test.ts",
  "packages/gateway/src/http/routes/push.test.ts",
  "packages/gateway/src/http/services/PushAdminService.test.ts",
  "packages/gateway/src/workers/worker-module-graph.test.ts",
  "packages/gateway/src/observability/stall-monitor.test.ts",
  "packages/gateway/src/observability/flight-recorder.test.ts",
  "packages/core/src/subpath/subpath.test.ts",
  "packages/gateway/src/config-store.test.ts",
  "packages/collector/src/source-host-builder.test.ts",
  "packages/collector/src/auth-subprocess-session.test.ts",
  "packages/cloud-relay/src/client-defaults.test.ts",
  "packages/cloud-relay/src/google-desktop.test.ts",
  "packages/cloud-relay/src/gateway-key-client.test.ts",
  "packages/cloud-relay/src/key-routes.test.ts",
  "packages/cloud-relay/src/server-recovery.test.ts",
  "packages/cloud-relay/src/relay-dos-limits.test.ts",
  "packages/watch/src/runtime/adversarial.test.ts",
  "packages/platform/src/windows-private-copy.test.ts",
  "packages/near-dupes/src/runner/runner.boundary.test.ts",
  "packages/near-dupes/src/runner/runner.test.ts",
  "packages/near-dupes/src/paths.test.ts",
  "packages/collector/src/service-restart.test.ts",
  "packages/collector/src/event-loop-watchdog.test.ts",
  "packages/collector/src/windows-process-probe.test.ts",
  "packages/collector/src/freshness-probe.test.ts",
  "packages/near-dupes/src/store/repository.paths.test.ts",
  "packages/near-dupes/src/filters/annotate.boundary.test.ts",
  "packages/near-dupes/src/filters/annotate.test.ts",
  "packages/gateway/portal/js/views/portal-entities.test.ts",
  "packages/gateway/src/transcribe/audio-decode.test.ts",
  "packages/gateway/src/http/client-error.test.ts",
  "packages/core/src/owned-child-process.test.ts",
  "packages/gateway/src/transcribe/whisper-transcriber.test.ts",
  "packages/gateway/src/transcribe/whisper-transcriber.ownership.test.ts",
  "packages/gateway/src/transcribe/whisper-worker-protocol.test.ts",
  "packages/gateway/src/transcribe/whisper-worker-process.physical.test.ts",
  "packages/gateway/src/transcribe/transcribe-service.test.ts",
  "packages/gateway/src/transcribe/transcribe-service.ownership.test.ts",
  "packages/core/src/tls-material.test.ts",
  "packages/core/src/tls-distrust.test.ts",
  "packages/core/src/storage-readiness.test.ts",
  "packages/core/src/secret-store.test.ts",
  "packages/agent-integration/src/harness-update-process.windows.test.ts",
  "packages/core/src/gateway-lock.test.ts",
  "packages/core/src/gateway-lock-unreadable.windows.test.ts",
  "packages/core/src/atomic-write.test.ts",
  "packages/core/src/encrypted-artifact-publication.test.ts",
  "packages/core/src/encrypted-artifact.test.ts",
  "packages/core/src/atomic-write.windows.test.ts",
  "packages/core/src/worker-entry.test.ts",
  "packages/core/src/node-command.test.ts",
  "packages/core/src/npm-command.test.ts",
  "packages/core/src/windows-job.test.ts",
  "packages/platform/src/windows-job-stream.test.ts",
  "packages/platform/src/windows-job-control.test.ts",
  "packages/platform/src/windows-job-control.windows.test.ts",
  "packages/platform/src/windows-job-member-handles.windows.test.ts",
  "packages/platform/src/windows-owned-process.test.ts",
  "packages/platform/src/native/windows-job-source.test.ts",
  "packages/platform/src/windows-worker-cache.test.ts",
  "packages/platform/src/windows-powershell.test.ts",
  "packages/platform/src/windows-nearby-services.test.ts",
  "packages/core/src/nearby-services.windows.test.ts",
  "packages/platform/src/windows-process.test.ts",
  "packages/platform/src/windows-process.windows.test.ts",
  "packages/platform/src/windows-regular-file.test.ts",
  "packages/platform/src/windows-regular-file.windows.test.ts",
  "packages/platform/src/windows-worker-cache.windows.test.ts",
  "packages/core/src/windows-private-file.test.ts",
  "packages/platform/src/windows-private-file-protocol.test.ts",
  "packages/platform/src/windows-private-cleanup.test.ts",
  "packages/platform/src/windows-private-copy.windows.test.ts",
  "packages/platform/src/windows-private-read-stream.test.ts",
  "packages/platform/src/windows-private-read.windows.test.ts",
  "packages/core/src/windows-private-stream.test.ts",
  "packages/core/src/secret-store-files.test.ts",
  "packages/core/src/secret-store.windows.test.ts",
  "packages/core/src/config-secrets.windows.test.ts",
  "packages/core/src/secret-file.windows.test.ts",
  "packages/core/src/doctor/windows-permissions.test.ts",
  "packages/core/src/doctor/windows-permissions.windows.test.ts",
  "packages/core/src/private-scratch.test.ts",
  "packages/core/src/sqlite-snapshot-windows-retry.test.ts",
  "packages/core/src/private-scratch.windows.test.ts",
  "packages/core/src/parent-shutdown.test.ts",
  "packages/core/src/windows-process-tree.test.ts",
  "packages/core/src/child-termination.test.ts",
  "packages/agent-integration/src/credentials.test.ts",
  "packages/agent-integration/src/hermes-windows-bridge.test.ts",
  "packages/agent/src/codex-private-state.windows.test.ts",
  "packages/cli/src/harness-restart.windows.test.ts",
  "packages/cli/src/commands/devices-pair-code.test.ts",
  "packages/cli/src/commands/devices-pair-code-windows-read.test.ts",
  "packages/agent-integration/src/credentials.windows.test.ts",
  "packages/agent-integration/src/windows-files.test.ts",
  "packages/agent-integration/src/windows-commands.test.ts",
  "packages/config/src/load-dotenv.test.ts",
  "packages/config/src/dotenv-bootstrap.test.ts",
  "packages/source-sdk/src/path-probe-node.test.ts",
  "packages/source-sdk/src/testing/file-permissions.test.ts",
  "packages/source-sdk/src/node-path-boundary.test.ts",
  "packages/source-sdk/src/node-path-boundary-aliases.test.ts",
  "packages/source-sdk/src/local-agent-sessions.test.ts",
  "packages/source-sdk/src/local-agent-session-file-close.test.ts",
  "packages/collector/src/e2e/gateway-env.test.ts",
  "packages/collector/src/e2e/subprocess-reaper.test.ts",
  "packages/collector/src/e2e/enrollment-browser-fixture.test.ts",
  "packages/collector/src/e2e/enrollment-fixture-cleanup.test.ts",
  "packages/collector/src/e2e/enrollment-terminal-fixture.test.ts",
  "packages/collector/src/e2e/enrollment-terminal-cohort.windows.test.ts",
  "packages/collector/src/file-watcher-manager.test.ts",
  "packages/collector/src/self-update.windows.test.ts",
  "packages/collector/src/source-descriptors.test.ts",
  "packages/gateway-client/src",
  "packages/gateway/src/process-launcher/process-launcher.test.ts",
  "packages/gateway/src/widget-renderers.test.ts",
  "packages/gateway/src/ocr/tesseract-ocr.test.ts",
  "packages/gateway/src/ocr/gguf-ocr.test.ts",
  "packages/gateway/src/ocr/image-prep.test.ts",
  "packages/gateway/src/indexer/usearch-index.test.ts",
  "packages/gateway/src/indexer/usearch-boot-guard.test.ts",
  "packages/gateway/src/indexer/embedder-scheduling.test.ts",
  "packages/gateway/src/search/generation-gate.test.ts",
  "packages/gateway/src/indexer/usearch-read-registry.test.ts",
  "packages/gateway/src/indexer/usearch-sidecar-integration.test.ts",
  "scripts/ci/build-windows-usearch.test.mjs",
  "scripts/ci/build-windows-sqlite.test.mjs",
  "scripts/ci/windows-native-build.test.mjs",
  "scripts/lib/retained-fixture-command.test.mjs",
  "scripts/ci/probe-windows-usearch.test.mjs",
  "packages/agent/src/claude-code-backend.test.ts",
  "packages/cli/src/unknown-flags.test.ts",
  "packages/cli/src/commands/status-no-token.test.ts",
  "packages/cli/src/commands/openclaw-capability-consent.test.ts",
  "packages/cli/src/commands/openclaw-install-record.test.ts",
  "scripts/nx/entrypoints.test.mjs",
  "scripts/ci/source-line-endings.test.mjs",
  "packages/providers/apple/src/imessage-transcript-storage.test.ts",
  "packages/providers/apple/src/imessage-transcript-durability.test.ts",
  "packages/providers/telegram/src/protected-store.test.ts",
  "packages/providers/telegram/src/message-store.test.ts",
  "packages/providers/whatsapp/src/message-store.test.ts",
  "packages/providers/whatsapp/src/import/importer.test.ts",
  "packages/providers/whatsapp/src/import/importer-ownership.test.ts",
  "packages/cli/src/credentials-wizard.test.ts",
  "packages/cli/src/load-env.test.ts",
  "packages/cli/src/commands/devices.test.ts",
  "packages/cli/src/commands/push.test.ts",
  "packages/cli/src/commands/push-setup.test.ts",
  "packages/cli/src/commands/config-target.test.ts",
  "packages/cli/src/service/exec-resolver.test.ts",
  "packages/cli/src/service/hardened.test.ts",
  "packages/cli/src/service/supervisor.test.ts",
  "packages/cli/src/service/unit-audit.test.ts",
  "packages/cli/src/update/service-definitions.test.ts",
  "packages/cli/src/uninstall/keyring-purge.test.ts",
  "packages/cli/src/update/build-tools.test.ts",
  "packages/cli/src/update/continuation.test.ts",
  "packages/cli/src/update/node-gyp-headers.test.ts",
  "packages/providers/obsidian",
  "packages/providers/maildir",
  "packages/providers-synth/maildir",
  "packages/providers/local-files",
  "packages/providers/browser-history/src/paths.test.ts",
  "packages/providers/browser-history/src/arc-windows.test.ts",
  "packages/cloud-relay/src/account-authority-key.test.ts",
  "packages/cloud-relay/src/gateway-binding.test.ts",
  "extension/scripts/panel-template.test.mjs",
  "packages/cloud-relay/src/recovery-artifact-paths.test.ts",
  "packages/cloud-relay/src/certificate-monitor.test.ts",
  "packages/cloud-relay/src/certificate-monitor-poller.test.ts",
  "packages/cloud-relay/src/gateway-certificate-monitor.test.ts",
  "packages/cloud-relay/src/certificate-monitor-crtsh.test.ts",
  "packages/cloud-relay/src/proxy-protocol.test.ts",
  "packages/cloud-relay/src/proxy-protocol-relay.test.ts",
  "packages/cloud-relay/src/cdn-front-relay.test.ts",
  "scripts/release/telemetry-build.test.mjs",
];

export const FOCUSED_E2E_FILES = [
  "packages/collector/src/e2e/collector-parent-shutdown.e2e.test.ts",
  "packages/collector/src/e2e/gateway-lifecycle.e2e.test.ts",
  "packages/collector/src/e2e/synth-pipeline.e2e.test.ts",
  "packages/collector/src/e2e/source-descriptors.e2e.test.ts",
];

/** Optional manual diagnosis uses literal, existing repository E2E files only. */
export function windowsE2EFiles(text, exists = existsSync) {
  if (text === "") return [];
  let files;
  try {
    files = JSON.parse(text);
  } catch {
    throw new Error("Windows E2E files must be a JSON array of repository paths");
  }
  if (!Array.isArray(files) || files.length < 1 || files.length > 16)
    throw new Error("Select between one and sixteen Windows E2E files");
  const selected = new Set();
  for (const file of files) {
    if (
      typeof file !== "string" ||
      !/^packages\/[a-zA-Z0-9._/-]+\.e2e\.test\.ts$/u.test(file) ||
      file.split("/").some((part) => part === "" || part === "." || part === "..") ||
      !exists(file) ||
      selected.has(file)
    )
      throw new Error("Select distinct existing repository E2E test files");
    selected.add(file);
  }
  return [...selected];
}

/** Every entry is argv for Node, never a command interpreted by a shell. */
export function windowsCheckTasks(lane, shard, files = []) {
  if (files.length && (lane !== "e2e" || shard !== undefined))
    throw new Error("Selected Windows E2E files require the unsharded E2E lane");
  if (shard !== undefined && (lane !== "e2e" || !/^[1-4]\/4$/u.test(shard))) {
    throw new Error("Only the E2E lane takes --shard=N/4, with N from 1 to 4");
  }
  switch (lane) {
    case "focused":
      return [
        ["scripts/run-check.mjs", "unit", ...FOCUSED_UNIT_FILES],
        [
          "scripts/run-check.mjs",
          "unit",
          "packages/providers/apple/src/imessage-incremental.test.ts",
          "--testNamePattern=a cycle over several pages lists its ids at the end, even when its last page renders nothing",
        ],
        ["scripts/run-check.mjs", "e2e", ...FOCUSED_E2E_FILES],
      ];
    case "unit":
      return [
        [
          "scripts/run-check.mjs",
          "unit",
          ...INSTALLER_TEST_EXCLUSIONS.flatMap(({ pattern }) => ["--exclude", pattern]),
        ],
        // The generic unit runner keeps the script smoke phase separate.
        ["scripts/run-check.mjs", "smoke"],
      ];
    case "adapters":
      return [
        ["packages/agent-integration/test/openclaw_gateway_probe.mjs"],
        ["scripts/test-hermes.mjs"],
      ];
    case "e2e":
      return [["scripts/run-check.mjs", "e2e", ...files, ...(shard ? [`--shard=${shard}`] : [])]];
    case "portal":
      return [["scripts/run-check.mjs", "portal"]];
    default:
      throw new Error("Expected Windows lane: focused, unit, adapters, e2e, portal");
  }
}

/**
 * Independent suites still run after a failure, and the first failure remains the verdict.
 * Each non-zero status is named here, at the script that owns this log, because a
 * status crossing a Windows job carries no message of its own.
 */
export async function runWindowsCheckTasks(
  tasks,
  { run = runCheckCommand, writeStderr = (text) => process.stderr.write(text) } = {},
) {
  let exitCode = 0;
  for (const task of tasks) {
    const code = await run(process.execPath, task, {
      env: process.env,
    });
    if (code === 0) continue;
    writeStderr(
      `[windows-checks] ${[basename(task[0]), ...task.slice(1, 2)].join(" ")} exited ${code}\n`,
    );
    if (exitCode === 0) exitCode = code;
  }
  return exitCode;
}

async function main(args) {
  const [lane, ...options] = args;
  if (options.some((option) => option !== "--list" && !option.startsWith("--shard="))) {
    throw new Error("Expected --list or --shard=N/4, with N from 1 to 4");
  }
  if (options.filter((option) => option.startsWith("--shard=")).length > 1) {
    throw new Error("Pass one E2E shard");
  }
  const shard = options.find((option) => option.startsWith("--shard="))?.slice("--shard=".length);
  const files = windowsE2EFiles(process.env.OMNESIS_WINDOWS_E2E_FILES ?? "");
  const tasks = windowsCheckTasks(lane, shard, files);
  if (options.includes("--list")) {
    process.stdout.write(`${JSON.stringify(tasks, null, 2)}\n`);
    return 0;
  }
  return runWindowsCheckTasks(tasks);
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      ownedProcessCleanupReceipt(error) !== undefined
        ? "Windows check cleanup remains unconfirmed; review is required.\n"
        : `${error instanceof Error ? error.message : "Windows check failed"}\n`,
    );
    process.exitCode = 1;
  }
}
