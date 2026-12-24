// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import * as core from "@omnesis/core";
import { CODEX_RUNTIME_COMPAT } from "@omnesis/agent";
import { CodexRuntimeService } from "./codex-runtime-service.js";

// Exercise the actual auth/policy protocol with a scripted executable, not an installed native image.
// Catalogue/FD authority has separate actual-SDK qualification; these auth cases supply only its OS seams.
vi.mock("@omnesis/agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@omnesis/agent")>();
  return {
    ...actual,
    CodexAppServerRuntime: class extends actual.CodexAppServerRuntime {
      constructor(options: ConstructorParameters<typeof actual.CodexAppServerRuntime>[0]) {
        super({
          ...options,
          resolveManagedCommand: async (info) => info,
          managedCatalogPlatform: {
            invocation: (command, args) => ({ command, args: [...args] }),
            previousSha256: async () => null,
          },
        });
      }
      override async listModels(): Promise<unknown[]> {
        return [
          { model: "fictional-auth-model", displayName: "Fictional auth fixture", hidden: false },
        ];
      }
    },
  };
});

const nativePosix = process.platform === "darwin" || process.platform === "linux";
const platformTestNames = {
  status: nativePosix
    ? "POSIX managed status uses login status without a plaintext auth file"
    : "Windows reports unsupported managed policy without promoting authentication",
  deviceLogin: nativePosix
    ? "POSIX helper exit zero cannot promote plaintext credential login"
    : "Windows refuses unsupported managed login before credential helper startup",
  weakenedPolicy: nativePosix
    ? "POSIX weakened effective policy blocks device login before helper startup"
    : "Windows native policy refusal blocks managed device login before helper startup",
};

function inheritedHomeEnvironment(): NodeJS.ProcessEnv {
  return {
    ...(process.env.HOME === undefined ? {} : { HOME: process.env.HOME }),
    ...(process.env.USERPROFILE === undefined ? {} : { USERPROFILE: process.env.USERPROFILE }),
  };
}

const script = fileURLToPath(
  new URL("../../../agent/src/test-fixtures/fake-codex-app-server.mjs", import.meta.url),
);
const fixtures: Array<{ dir: string; service: CodexRuntimeService }> = [];
async function expectNoOwnedCredentialFile(dir: string): Promise<void> {
  for (const home of core.ownedCodexHomes(dir))
    await expect(readFile(join(home, "auth.json"))).rejects.toMatchObject({ code: "ENOENT" });
}
async function fixture(extraEnv: NodeJS.ProcessEnv = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "omnesis-codex-managed-fixture-")));
  await writeFile(
    join(dir, core.MANAGED_INSTALLATION_FILE),
    JSON.stringify({ version: 1, by: "the example app", owns: [{ kind: "runtime" }] }),
  );
  const service = new CodexRuntimeService({
    configDir: dir,
    command: process.execPath,
    args: [script, "app-server", "--listen", "stdio://"],
    versionArgs: [script, "--version"],
    cliArgsPrefix: [script],
    interactivePoolSize: 1,
    inferencePoolSize: 1,
    backgroundPoolSize: 1,
    env: {
      PATH: process.env.PATH,
      ...inheritedHomeEnvironment(),
      OMNESIS_DESKTOP_MANAGED: "1",
      OMNESIS_SECRET_STORE: "macos-keychain",
      OMNESIS_FAKE_CODEX_VERSION: CODEX_RUNTIME_COMPAT.testedVersion,
      OMNESIS_SERVICE_INSTANCE: "desktop-0000000000000001",
      OMNESIS_CONFIG_DIR: dir,
      OMNESIS_SECRET_SERVICE: "dev.omnesis.desktop." + "a".repeat(64),
      ...extraEnv,
    },
  });
  fixtures.push({ dir, service });
  return { dir, service };
}
afterEach(async () => {
  for (const { dir, service } of fixtures.splice(0)) {
    await service.dispose();
    await rm(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

test(platformTestNames.status, async () => {
  const { dir, service } = await fixture();
  if (nativePosix)
    expect(await service.refresh()).toMatchObject({
      loggedIn: true,
      configured: true,
      status: "ok",
    });
  else
    expect(await service.refresh()).toMatchObject({
      loggedIn: false,
      status: "unreachable",
      reason: expect.stringMatching(/isolated process policy/u),
    });
  await expectNoOwnedCredentialFile(dir);
});

test.each([
  "codex-home",
  "codex-home-pool/inference/0",
  "codex-home/desktop-0000000000000001",
  "codex-home-pool/desktop-0000000000000001/inference/0",
])("legacy credential at %s refuses use without deleting or promoting it", async (relative) => {
  const { dir, service } = await fixture();
  const home = join(dir, relative);
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "auth.json"), "invented earlier credential");
  expect(await service.refresh()).toMatchObject({
    loggedIn: false,
    status: "unreachable",
    reason: expect.stringMatching(/Sign out/i),
    runtime: { supported: true },
  });
  expect(await readFile(join(home, "auth.json"), "utf8")).toBe("invented earlier credential");
});

test(platformTestNames.deviceLogin, async () => {
  const { dir, service } = await fixture({ OMNESIS_FAKE_CODEX_LOGIN_AUTO_COMPLETE: "1" });
  if (!nativePosix) {
    await expect(service.startDeviceLogin()).rejects.toThrow(/isolated process policy/u);
    expect(service.getLoginFlow()).toBeNull();
    await expectNoOwnedCredentialFile(dir);
    return;
  }
  await service.startDeviceLogin();
  await vi.waitFor(() =>
    expect(service.getLoginFlow()).toMatchObject({
      status: "failed",
      reason: expect.stringMatching(/Keychain|system secret store/),
    }),
  );
});

test(platformTestNames.weakenedPolicy, async () => {
  const { service } = await fixture({ OMNESIS_FAKE_CODEX_SCENARIO: "managed-policy-refused" });
  await expect(service.startDeviceLogin()).rejects.toThrow(
    nativePosix ? /strict .* and history/u : /isolated process policy/u,
  );
  expect(service.getLoginFlow()).toBeNull();
  expect(await service.refresh()).toMatchObject({
    loggedIn: false,
    status: "unreachable",
    reason: expect.stringMatching(
      nativePosix ? /strict .* and history/u : /isolated process policy/u,
    ),
  });
});

test("sign-out refuses a remaining scoped Keychain entry and only reports success after verified absence", async () => {
  const { dir, service } = await fixture();
  const accounts = [
    core.codexKeyringAccount(core.codexPaths(dir, "desktop-0000000000000001").home),
    core.codexKeyringAccount(core.codexPaths(dir).home),
  ];
  const absence = vi.spyOn(core, "confirmOsSecretEntriesAbsent").mockResolvedValue(false);
  await expect(service.logout()).rejects.toThrow(/remains in Keychain/);
  expect(absence).toHaveBeenCalledWith(accounts, {
    backend: "macos-keychain",
    service: core.CODEX_KEYRING_SERVICE,
    layout: "keyring-crate",
  });
  absence.mockResolvedValue(true);
  expect(await service.logout()).toMatchObject({ ok: true, status: { loggedIn: false } });
});
