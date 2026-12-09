// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A managed installation: another program launches this gateway and depends on parts of its
 * setup. That program declares what it depends on in `managed-installation.json` beside
 * `omnesis.json`, and every client of the gateway (HTTP, portal, CLI) refuses the changes that
 * would leave it broken while every other change stays available.
 *
 * The declaration names owned items, and each kind of item carries one fixed constraint:
 *
 *   - `device`: the device must stay paired. Renaming it, editing its self details, adding
 *     tokens to it or moving the sources it hosts is fine; revoking it, forgetting it, deleting
 *     one of its tokens or commanding it to update itself is refused.
 *   - `account-link`: the Omnesis account link and the relay route it serves must stay up.
 *     Sign-in and enrollment preferences, renewing and reconnecting are fine; unlinking, starting
 *     over, turning the relay off and pointing it at another relay or address are refused.
 *   - `config`: the value at that dotted `omnesis.json` path is fixed.
 *   - `runtime`: the managing program installs, updates, starts, stops and removes this
 *     installation; the CLI's in-place update, service and uninstall commands are refused.
 *
 * An installation without the file is not managed and nothing is refused.
 */

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createLogger } from "./logger.js";
import { assertNever } from "./utils.js";

export const MANAGED_INSTALLATION_FILE = "managed-installation.json";

/** The one machine-readable code every refusal carries. */
export const MANAGED_SETTING_CODE = "MANAGED_SETTING";

const configKey = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/);

const managedItemSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("device"), id: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("account-link") }).strict(),
  z.object({ kind: z.literal("config"), key: configKey }).strict(),
  z.object({ kind: z.literal("runtime") }).strict(),
]);
export type ManagedItem = z.infer<typeof managedItemSchema>;

export const managedInstallationSchema = z
  .object({
    version: z.literal(1),
    /**
     * A stable identifier for the managing program, such as `omnesis-desktop`. Clients that know
     * it show the program's name in their own language; any other client, and any id a client
     * does not know, shows `by` instead.
     */
    managerId: z
      .string()
      .max(64)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .optional(),
    /** Who manages the installation, as a person reads it in English: "the Omnesis app on this Mac". */
    by: z.string().trim().min(1).max(120),
    owns: z.array(managedItemSchema).max(128),
  })
  .strict();
export type ManagedInstallation = z.infer<typeof managedInstallationSchema>;

/** A change a client is about to make, described by what it would do to an owned item. */
export type ManagedChange =
  | { action: "device.revoke" | "device.forget" | "device.token.revoke"; deviceId: string }
  | { action: "device.update"; deviceIds: readonly string[] }
  | {
      action: "account.unlink" | "account.start-over" | "relay.disable";
    }
  | { action: "relay.configure"; fields: readonly string[] }
  | { action: "config.write"; before: unknown; after: unknown }
  | { action: "runtime.update" | "runtime.service" | "runtime.uninstall" };

export interface ManagedRefusal {
  code: typeof MANAGED_SETTING_CODE;
  /** The declaration's `managerId`, when it has one, for a client to name the manager itself. */
  managerId?: string;
  by: string;
  message: string;
}

/** The plain sentence every client shows beside a managed control. */
function managedRefusalMessage(by: string): string {
  return `Managed by ${by} — change it there.`;
}

/** The relay settings a manager's route depends on; the terms acknowledgement is not one. */
const RELAY_ROUTE_FIELDS = new Set(["relayUrl", "publicOrigin", "acmeDirectoryUrl"]);

/** Whether `declaration` lets `change` happen; the refusal when it does not. */
export function managedRefusal(
  declaration: ManagedInstallation | undefined,
  change: ManagedChange,
): ManagedRefusal | undefined {
  if (!declaration) return undefined;
  const owns = declaration.owns;
  const ownsDevice = (id: string) => owns.some((item) => item.kind === "device" && item.id === id);
  const ownsKind = (kind: ManagedItem["kind"]) => owns.some((item) => item.kind === kind);
  let refused = false;
  switch (change.action) {
    case "device.revoke":
    case "device.forget":
    case "device.token.revoke":
      refused = ownsDevice(change.deviceId);
      break;
    case "device.update":
      refused = change.deviceIds.some(ownsDevice);
      break;
    case "account.unlink":
    case "account.start-over":
    case "relay.disable":
      refused = ownsKind("account-link");
      break;
    case "relay.configure":
      refused =
        ownsKind("account-link") && change.fields.some((field) => RELAY_ROUTE_FIELDS.has(field));
      break;
    case "config.write":
      refused = owns.some(
        (item) =>
          item.kind === "config" &&
          !sameValue(valueAt(change.before, item.key), valueAt(change.after, item.key)),
      );
      break;
    case "runtime.update":
    case "runtime.service":
    case "runtime.uninstall":
      refused = ownsKind("runtime");
      break;
    default:
      assertNever(change);
  }
  return refused
    ? {
        code: MANAGED_SETTING_CODE,
        ...(declaration.managerId ? { managerId: declaration.managerId } : {}),
        by: declaration.by,
        message: managedRefusalMessage(declaration.by),
      }
    : undefined;
}

function valueAt(root: unknown, key: string): unknown {
  let value = root;
  for (const part of key.split(".")) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  return value;
}

/** What reading the declaration found. */
export type ManagedInstallationRead =
  | { state: "absent" }
  | { state: "declared"; declaration: ManagedInstallation }
  | { state: "invalid"; declaration: ManagedInstallation; reason: string };

/**
 * A file that exists but cannot be read or parsed still says something manages the
 * installation; it is treated as owning the account link and the runtime, the parts every
 * managing program depends on, until the file is repaired.
 */
const UNREADABLE_DECLARATION: ManagedInstallation = {
  version: 1,
  by: "the app that manages this installation",
  owns: [{ kind: "account-link" }, { kind: "runtime" }],
};

const MAX_DECLARATION_BYTES = 64 * 1024;

export function readManagedInstallation(configDir: string): ManagedInstallationRead {
  const path = join(configDir, MANAGED_INSTALLATION_FILE);
  let text: string;
  try {
    if (statSync(path).size > MAX_DECLARATION_BYTES)
      return { state: "invalid", declaration: UNREADABLE_DECLARATION, reason: "file too large" };
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
    return {
      state: "invalid",
      declaration: UNREADABLE_DECLARATION,
      reason: (error as Error).message,
    };
  }
  try {
    return { state: "declared", declaration: managedInstallationSchema.parse(JSON.parse(text)) };
  } catch (error) {
    return {
      state: "invalid",
      declaration: UNREADABLE_DECLARATION,
      reason:
        error instanceof z.ZodError ? "the declaration does not match its schema" : "not JSON",
    };
  }
}

/**
 * Re-reads the declaration only when the file changed, so a managing program can add the devices
 * it learns about without restarting the gateway, and a hot path pays one `stat`.
 */
export class ManagedInstallationReader {
  private stamp: string | undefined;
  private cached: ManagedInstallationRead = { state: "absent" };

  constructor(
    private readonly configDir: string,
    private readonly onInvalid: (reason: string) => void = () => {},
  ) {}

  read(): ManagedInstallationRead {
    let stamp: string;
    try {
      const stat = statSync(join(this.configDir, MANAGED_INSTALLATION_FILE));
      stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch (error) {
      stamp = (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable";
    }
    if (stamp !== this.stamp) {
      this.cached = readManagedInstallation(this.configDir);
      this.stamp = stamp;
      if (this.cached.state === "invalid") this.onInvalid(this.cached.reason);
    }
    return this.cached;
  }

  declaration(): ManagedInstallation | undefined {
    const read = this.read();
    return read.state === "absent" ? undefined : read.declaration;
  }
}

/**
 * The variable a managing program sets on every process it launches inside the runtime it owns.
 * `runsInManagedRuntime` is the only reader.
 */
const MANAGED_RUNTIME_LAUNCH_ENV = "OMNESIS_DESKTOP_MANAGED";

const runtimeReaders = new Map<string, ManagedInstallationReader>();
const warnedLaunchWithoutDeclaration = new Set<string>();

/**
 * Whether this process runs inside a managed runtime: the installation's declaration says a
 * managing program owns its runtime (a `runtime` item), and that program launched this process
 * (it sets `OMNESIS_DESKTOP_MANAGED=1` on every process it starts).
 *
 * A managed runtime keeps every credential in the operating system's secret store and grants the
 * collector its operating-system access itself. Code running in one therefore keeps the Codex
 * login only in that store, offers no Claude Code login (its login would sit in a plain file),
 * creates the TLS private key in memory, and checks read access again before every read.
 *
 * Both signals are required. The variable alone, set on an ordinary installation, changes
 * nothing; it is logged once and ignored. The declaration alone, read by a process the manager
 * did not launch (a terminal pointed at its configuration directory), does not either.
 *
 * A caller may describe another environment or directory (the environment it hands an SDK it
 * starts). That can only add the managed policy, never remove it: a process the managing program
 * launched stays inside its runtime whatever environment it is asked about, so code inside the
 * runtime cannot step out of the policy by naming a directory without a declaration.
 */
export function runsInManagedRuntime(
  env: NodeJS.ProcessEnv = process.env,
  configDir: string = defaultConfigDir(env),
): boolean {
  return (
    launchedInManagedRuntime(env, configDir) ||
    launchedInManagedRuntime(process.env, defaultConfigDir(process.env))
  );
}

function defaultConfigDir(env: NodeJS.ProcessEnv): string {
  return env.OMNESIS_CONFIG_DIR ?? join(env.HOME ?? homedir(), ".config", "omnesis");
}

function launchedInManagedRuntime(env: NodeJS.ProcessEnv, configDir: string): boolean {
  if (env[MANAGED_RUNTIME_LAUNCH_ENV] !== "1") return false;
  let reader = runtimeReaders.get(configDir);
  if (!reader) {
    reader = new ManagedInstallationReader(configDir);
    runtimeReaders.set(configDir, reader);
  }
  const owned = reader.declaration()?.owns.some((item) => item.kind === "runtime") === true;
  if (!owned && !warnedLaunchWithoutDeclaration.has(configDir)) {
    warnedLaunchWithoutDeclaration.add(configDir);
    createLogger("core:managed-installation").warn(
      `${MANAGED_RUNTIME_LAUNCH_ENV}=1 is ignored: ${join(configDir, MANAGED_INSTALLATION_FILE)} does not declare a managed runtime`,
    );
  }
  return owned;
}
