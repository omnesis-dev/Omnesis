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
      dependencies: { "@openai/codex": "0.172.0" },
    },
    "node_modules/@openai/codex": {
      version: "0.172.0",
      resolved: "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0.tgz",
      integrity:
        "sha512-yHf/6wbw4Zvha2M2ylDhDrU9FgfKLYgV6xSzSjlz3gxQNsiVLkXo+fPGwBqvP0A5geLtZs9wAbq+1v7+ZVWJ0g==",
      license: "Apache-2.0",
      bin: { codex: "bin/codex.js" },
      engines: { node: ">=16" },
      optionalDependencies: {
        "@openai/codex-darwin-arm64": "npm:@openai/codex@0.172.0-darwin-arm64",
        "@openai/codex-darwin-x64": "npm:@openai/codex@0.172.0-darwin-x64",
        "@openai/codex-linux-arm64": "npm:@openai/codex@0.172.0-linux-arm64",
        "@openai/codex-linux-x64": "npm:@openai/codex@0.172.0-linux-x64",
        "@openai/codex-win32-arm64": "npm:@openai/codex@0.172.0-win32-arm64",
        "@openai/codex-win32-x64": "npm:@openai/codex@0.172.0-win32-x64",
      },
    },
    "node_modules/@openai/codex-darwin-arm64": platform(
      "0.172.0-darwin-arm64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-darwin-arm64.tgz",
      "sha512-B239wE7pGeOmjylfqLymDIwuL4QgQR7pQZc5phHpZ3t8UVkno9AS3dNPEprm7AzZHw3kf2I6Uf+uOFfjGegELQ==",
      "darwin",
      "arm64",
    ),
    "node_modules/@openai/codex-darwin-x64": platform(
      "0.172.0-darwin-x64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-darwin-x64.tgz",
      "sha512-hrL9NQwH9E0WqK8Yofqe6fipE1XDSXx/C2fwSOagXdTRcjYXOrfQ9fSCKaKZXr/xm43ATdsRSjGGAn8IJhGmhA==",
      "darwin",
      "x64",
    ),
    "node_modules/@openai/codex-linux-arm64": platform(
      "0.172.0-linux-arm64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-linux-arm64.tgz",
      "sha512-qLH5VdeTkPlknWgKkU11IlGMyyxKXp9vcj65libT3Zp4P3Kt7gEbK4YDXlDBqWtA09+fGnIUpWERs6BaNo86DA==",
      "linux",
      "arm64",
    ),
    "node_modules/@openai/codex-linux-x64": platform(
      "0.172.0-linux-x64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-linux-x64.tgz",
      "sha512-YJq6Wz3PFXV5LZ0OQc3/o+gpM3pLmQ/8n8uM2zF/m0O/8zED+uSPT8Ln1KGRrqR8Q6eon9YdWlhueAunVTZ+eg==",
      "linux",
      "x64",
    ),
    "node_modules/@openai/codex-win32-arm64": platform(
      "0.172.0-win32-arm64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-win32-arm64.tgz",
      "sha512-lO+hS8rLV3xS5ZZZCBVfPTAqpI1VENId12qhzZ1jNPUBSzKQBOGKs+GHNplak1RHXXXpgK9UHkPQ3A2IvQ8lJg==",
      "win32",
      "arm64",
    ),
    "node_modules/@openai/codex-win32-x64": platform(
      "0.172.0-win32-x64",
      "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-win32-x64.tgz",
      "sha512-48pULjlTwpBZ/TfbOnpnmloHaTQAYELbaiKHEX7qmrtLFIcnPigaNN3omyetPdAuvrRXrmNFRlKfvQme19ZmRA==",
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
