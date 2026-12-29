// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Release-pinned npm lock data for the Codex component runtime. `npm ci`
 * verifies these SRI digests before Omnesis executes either the wrapper or its
 * platform payload. Keep this in lockstep with CODEX_RUNTIME_COMPAT.
 */
export const CODEX_RUNTIME_LOCK = {
  name: "omnesis-codex-runtime",
  version: "0.0.0",
  lockfileVersion: 3,
  requires: true,
  packages: {
    "": {
      name: "omnesis-codex-runtime",
      version: "0.0.0",
      dependencies: { "@openai/codex": "0.180.0" },
    },
    "node_modules/@openai/codex": {
      version: "0.180.0",
      resolved: "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0.tgz",
      integrity:
        "sha512-zzTQhaseqFwVMeOSQmZEsNfdB/WfNwntpu2AQ9LBpolgdCPJswsdPSbjqT4e4jzrUjM/bcNyCtzoVEfk3UUNXA==",
      license: "Apache-2.0",
      bin: { codex: "bin/codex.js" },
      engines: { node: ">=16" },
      optionalDependencies: {
        "@openai/codex-darwin-arm64": "npm:@openai/codex@0.180.0-darwin-arm64",
        "@openai/codex-darwin-x64": "npm:@openai/codex@0.180.0-darwin-x64",
        "@openai/codex-linux-arm64": "npm:@openai/codex@0.180.0-linux-arm64",
        "@openai/codex-linux-x64": "npm:@openai/codex@0.180.0-linux-x64",
        "@openai/codex-win32-arm64": "npm:@openai/codex@0.180.0-win32-arm64",
        "@openai/codex-win32-x64": "npm:@openai/codex@0.180.0-win32-x64",
      },
    },
    "node_modules/@openai/codex-darwin-arm64": platform(
      "0.180.0-darwin-arm64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-arm64.tgz",
      "sha512-19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA==",
      "darwin",
      "arm64",
    ),
    "node_modules/@openai/codex-darwin-x64": platform(
      "0.180.0-darwin-x64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-x64.tgz",
      "sha512-ActayWiZ1sOVQCZkZEMFzRB5eEYi8Baiesav+QLZSkwjH8ZTPMRVVM/9mRkHRXv0LYdsjYrEr8okKSPNiqmHCA==",
      "darwin",
      "x64",
    ),
    "node_modules/@openai/codex-linux-arm64": platform(
      "0.180.0-linux-arm64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-linux-arm64.tgz",
      "sha512-8biBqj5XLrjfB1PKB5/WlZjKUGhQ8koRBVi5CIRwg97ZXlcd039vizJ3gOfr/3z/0sUaI+9Rx8GVEtS+fsQ5sA==",
      "linux",
      "arm64",
    ),
    "node_modules/@openai/codex-linux-x64": platform(
      "0.180.0-linux-x64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-linux-x64.tgz",
      "sha512-J4NDVus5omTCK+onN+a8KFUcXmP2ddc3FB/FPikrGQfIU5eJyMZ/5gu5bvp49+9pbbvx2YwO6VDMqmT+arcyQg==",
      "linux",
      "x64",
    ),
    "node_modules/@openai/codex-win32-arm64": platform(
      "0.180.0-win32-arm64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-arm64.tgz",
      "sha512-Xgm/yL/aXoyP3AGMPKCGf7n0MK6svAjEr9KZCjodbGnhESTLEpxgw13Qotc4swycbqmRVLOTMvArq/jrVOFbcw==",
      "win32",
      "arm64",
    ),
    "node_modules/@openai/codex-win32-x64": platform(
      "0.180.0-win32-x64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-x64.tgz",
      "sha512-d2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q==",
      "win32",
      "x64",
    ),
  },
} as const;

function platform(version: string, resolved: string, integrity: string, os: string, cpu: string) {
  return {
    name: "@openai/codex",
    version,
    resolved,
    integrity,
    cpu: [cpu],
    license: "Apache-2.0",
    optional: true,
    os: [os],
    engines: { node: ">=16" },
  };
}
