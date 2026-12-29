// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import {
  desktopProfileForGeneration,
  readDesktopGeneration,
  selectedDesktopDirectory,
} from "./generation.js";
import {
  desktopPlatform,
  desktopPlatformTestEnvironment,
  desktopSecretBackend,
} from "./platform/index.js";

const inheritedCredentialKeys = new Set([
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_USE_ENV_PROXY",
  "NODE_USE_SYSTEM_CA",
  "OPENSSL_CONF",
  "OPENSSL_MODULES",
  "NODE_COMPILE_CACHE",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_AUTH_TOKEN",

  "NODE_PATH",
  "NODE_REPL_EXTERNAL_MODULE",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
]);

export interface DesktopProfile {
  configDir: string;
  /** Local code cache parent, excluded from serialized authority scopes. */
  readonly localSupportDir?: string;
  instance: string;
  secretService: string;
}

/** The native application never adopts the ordinary CLI's mutable state. */
export function desktopProfile(
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): DesktopProfile {
  const anchor = desktopPlatform.supportDirectory(home, env);
  const configDir = selectedDesktopDirectory(anchor);
  const profile = desktopProfileForGeneration(
    configDir,
    readDesktopGeneration(configDir)?.generation,
  );
  if (configDir !== anchor)
    Object.defineProperty(profile, "localSupportDir", { value: dirname(anchor) });
  return profile;
}

/** Guarded env-node/npm shims precede the raw Node binary in complete packaged runtimes. */
export function desktopExecutableDirectories(nodePath: string = process.execPath): string[] {
  const runtime = dirname(nodePath);
  const bin = join(runtime, "bin");
  return existsSync(join(runtime, "runtime-exec")) && existsSync(join(bin, "node"))
    ? [bin, runtime]
    : [runtime];
}

function inheritedAuthority(key: string): boolean {
  return (
    key.startsWith("OMNESIS_") ||
    key.startsWith("DYLD_") ||
    key.endsWith("_API_KEY") ||
    inheritedCredentialKeys.has(key)
  );
}

/** Curated child environments cannot inherit a headless install's credentials or paths. */
export function desktopEnvironment(
  profile: DesktopProfile,
  parent: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  // Windows spells it `Path` and matches names without case, which a copied environment does not.
  const pathName = Object.keys(parent).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const env = Object.fromEntries(
    Object.entries(parent).filter(([key]) => key !== pathName && !inheritedAuthority(key)),
  );
  return {
    ...env,
    PATH: [
      ...new Set(
        [...desktopExecutableDirectories(), ...(parent[pathName] ?? "").split(delimiter)].filter(
          Boolean,
        ),
      ),
    ].join(delimiter),
    OMNESIS_CONFIG_DIR: profile.configDir,
    OMNESIS_SECRET_STORE: desktopSecretBackend,
    OMNESIS_SECRET_SERVICE: profile.secretService,
    OMNESIS_SERVICE_INSTANCE: profile.instance,
    OMNESIS_BIND: "127.0.0.1",
    OMNESIS_REQUIRE_ENCRYPTED_STORAGE: "1",
    OMNESIS_DESKTOP_MANAGED: "1",
    // The gateway port is selected and persisted by the owned runtime. An extra
    // listener must not accidentally claim the headless installation's port.
    OMNESIS_LOCAL_MCP_PORT: "0",
    // Never advertise the loopback listener. Only the owned home gateway can
    // announce its separate private listener after the account is linked.
    OMNESIS_MDNS_DISABLE: "1",
    // Security software and company networks add their own certificate authority to the system
    // store. The macOS application passes the same choice to Node as an argument.
    ...(desktopPlatform.codeOwner === "installer" ? { NODE_USE_SYSTEM_CA: "1" } : {}),
    ...desktopPlatformTestEnvironment,
  };
}

/**
 * Only the fixed data host calls this after verifying the operation it was started for. On macOS
 * the Keychain subprocess needs both FD 7 and its matching context to inherit the lease.
 * Never forward this through the general controller or daemon environment.
 */
export function desktopDataOperationEnvironment(
  profile: DesktopProfile,
  parent: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  if (desktopPlatform.codeOwner === "installer") return desktopEnvironment(profile, parent);
  const context = parent.OMNESIS_DESKTOP_DATA_CONTEXT;
  if (!context) throw new Error("The native data operation context is unavailable");
  return { ...desktopEnvironment(profile, parent), OMNESIS_DESKTOP_DATA_CONTEXT: context };
}

const desktopLogNames = new Set(["bridge.log", "background.log", "gateway.log", "collector.log"]);

/** The native app's private log directory; on macOS it mirrors `DesktopRuntimeEnvironment.logDirectory`. */
export function desktopLogDirectory(
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  return desktopPlatform.logDirectory(home, env);
}

/** Mirrors `DesktopRuntimeEnvironment.isPrivateLog` in the native app. */
export function isDesktopPrivateLog(
  path: string | undefined,
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    path !== undefined &&
    dirname(path) === desktopLogDirectory(home, env) &&
    desktopLogNames.has(basename(path))
  );
}

/** A supervised component logs beside its supervisor, in its own file, when the supervisor has a private log. */
export function desktopComponentLog(
  component: "background" | "gateway" | "collector",
  parent: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): { OMNESIS_LOG_FILE?: string } {
  const log = parent.OMNESIS_LOG_FILE;
  return isDesktopPrivateLog(log, home, parent)
    ? { OMNESIS_LOG_FILE: join(dirname(log!), `${component}.log`) }
    : {};
}

export function initializeDesktopEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): DesktopProfile {
  return isolateDesktopEnvironment(desktopProfile(home, env), env, home);
}

/** The interface alone, for a library whose folder can't be opened. It reads nothing from there. */
export function initializeDesktopInterface(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): void {
  const settings = desktopPlatform.settingsDirectory(home, env);
  isolateDesktopEnvironment(desktopProfileForGeneration(settings), env, home);
}

function isolateDesktopEnvironment(
  profile: DesktopProfile,
  env: NodeJS.ProcessEnv,
  home: string,
): DesktopProfile {
  const isolated = desktopEnvironment(profile, env);
  // The native app names a private log; no other inherited Omnesis setting survives.
  const log = isDesktopPrivateLog(env.OMNESIS_LOG_FILE, home, env)
    ? env.OMNESIS_LOG_FILE
    : undefined;
  for (const key of Object.keys(env)) {
    if (inheritedAuthority(key)) delete env[key];
  }
  Object.assign(env, isolated);
  if (log) env.OMNESIS_LOG_FILE = log;
  return profile;
}
