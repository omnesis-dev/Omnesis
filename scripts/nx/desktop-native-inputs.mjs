// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Shared HTTP handlers, schemas, response builders and route registration.
 * Several features register their routes outside the main HTTP directory. */
export function isGatewayHttpContract(path) {
  // Both Swift apps consume the iOS copy. Every generated copy has a
  // byte-for-byte parity check against the same producer.
  if (
    path === "packages/core/src/wire-fixtures.ts" ||
    /^(?:ios\/Tests\/OmnesisTests\/|android\/core-transport\/src\/test\/resources\/)?wire-fixtures\/(?:sync-status-page|merge-suggestions)\.json$/.test(
      path,
    )
  )
    return true;
  if (
    !path.startsWith("packages/gateway/src/") ||
    !path.endsWith(".ts") ||
    path.endsWith(".test.ts")
  )
    return false;
  return (
    path.startsWith("packages/gateway/src/http/") ||
    path === "packages/gateway/src/server.ts" ||
    /(?:^|[-/])(?:http|routes?)\.ts$/.test(path)
  );
}

/** Gateway API and authority producers exercised by the desktop's Darwin fixtures. */
export function isDesktopNativeContract(path) {
  if (/\.test\.[cm]?[jt]sx?$/.test(path)) return false;
  return (
    /^packages\/core\/src\/(?:source-permissions|sync-remediation|node-command|managed-runtime-bootstrap|worker-entry|managed-data-authority|managed-key-recovery|managed-background|managed-background-rebind|managed-background-nearby|codex-paths)\.ts$/.test(
      path,
    ) ||
    /^packages\/agent\/src\/codex-[^/]+\.ts$/.test(path) ||
    /^packages\/cli\/src\/desktop\/(?:protocol|desktop-state|codex-keyring)\.ts$/.test(path) ||
    isGatewayHttpContract(path)
  );
}
