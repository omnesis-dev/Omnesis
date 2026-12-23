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
      dependencies: { "@openai/codex": "0.179.0" },
    },
    "node_modules/@openai/codex": {
      version: "0.179.0",
      resolved: "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0.tgz",
      integrity:
        "sha512-lLH1ba5CW1xIqlyMLUttVB/zL+TZ+z+2BpBIJ0aczOooIhiNA+XgDpPiG9PMh4XwKAxFBwl5bPeyoiICYVRtgA==",
      license: "Apache-2.0",
      bin: { codex: "bin/codex.js" },
      engines: { node: ">=16" },
      optionalDependencies: {
        "@openai/codex-darwin-arm64": "npm:@openai/codex@0.179.0-darwin-arm64",
        "@openai/codex-darwin-x64": "npm:@openai/codex@0.179.0-darwin-x64",
        "@openai/codex-linux-arm64": "npm:@openai/codex@0.179.0-linux-arm64",
        "@openai/codex-linux-x64": "npm:@openai/codex@0.179.0-linux-x64",
        "@openai/codex-win32-arm64": "npm:@openai/codex@0.179.0-win32-arm64",
        "@openai/codex-win32-x64": "npm:@openai/codex@0.179.0-win32-x64",
      },
    },
    "node_modules/@openai/codex-darwin-arm64": platform(
      "0.179.0-darwin-arm64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-darwin-arm64.tgz",
      "sha512-JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg==",
      "darwin",
      "arm64",
    ),
    "node_modules/@openai/codex-darwin-x64": platform(
      "0.179.0-darwin-x64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-darwin-x64.tgz",
      "sha512-k0UcN5+YNcOD7MsRSP8mhhKRid82/rRrsIRgEmxRv2rm6pek7rOQVFe7uwWyCLpQPQt+H2xpKC+u1oYSHaNSkQ==",
      "darwin",
      "x64",
    ),
    "node_modules/@openai/codex-linux-arm64": platform(
      "0.179.0-linux-arm64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-linux-arm64.tgz",
      "sha512-lC8ru79BqsM45MgS5GD7oRYKucRp7KrKrSPkk9WMecOZPJ2M9HQc/RAHn7kujvevS5UDQG1d+eBAExAvL9jTzg==",
      "linux",
      "arm64",
    ),
    "node_modules/@openai/codex-linux-x64": platform(
      "0.179.0-linux-x64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-linux-x64.tgz",
      "sha512-4+3scHuHLyLkwveuIEifTvBeNJq+P66Y1S/e/b6DhJ07egobs0yjfLqDt4eLgrKHqGjjZOZGPC7D6ExlGWBMqA==",
      "linux",
      "x64",
    ),
    "node_modules/@openai/codex-win32-arm64": platform(
      "0.179.0-win32-arm64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-win32-arm64.tgz",
      "sha512-qD1noukqopmXQG7PXztLkEGFQGVZGck+AsR5wOgyzHL3nmSHzTkD58IEh1eFwHCOuj4fYcTdLDno6lqc1d51hQ==",
      "win32",
      "arm64",
    ),
    "node_modules/@openai/codex-win32-x64": platform(
      "0.179.0-win32-x64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-win32-x64.tgz",
      "sha512-+5PWoSzczP4pq5IiBTSSyQme0kbpYBRYqKbpZ8lxkH3InEa93WlHhYEAJ/yWem1zE2/YboHeF4hgoSC8Aj+mdg==",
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
