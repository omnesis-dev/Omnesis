// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Interactive setup wizard for provider OAuth credentials.
 *
 * Drives the user through the wizard steps declared on a provider's
 * `credentials` spec, collects field values, and POSTs them to the gateway.
 * Same flow whether invoked from `cli creds set <provider>` or auto-launched
 * by `cli add` when a required-credentials provider has none configured.
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import {
  collectorHostname,
  DEFAULT_CONFIG_DIR,
  expandSpecTokens,
  publicBaseUrlFromAdminConfig,
  secretFileWritesEncrypted,
  stepBody,
  stepChoice,
  type SerializedProviderCredentialsSpec,
} from "@omnesis/core";
import { browserInvocation } from "./browser-command.js";
export { browserInvocation } from "./browser-command.js";
import { detectDockerContext, isWithinDir } from "./docker-install.js";
import { c, gatewayJson, withSpinner, GATEWAY_URL } from "./utils.js";

interface CredentialsEntry {
  fileKey: string;
  providerType: string;
  providerName: string;
  spec: SerializedProviderCredentialsSpec;
  configured: boolean;
  /** Accounts the credential broker holds; absent from older collectors. */
  brokeredAccounts?: string[];
}

interface CredentialsStatusResponse {
  deviceId: string;
  hostname: string;
  /** Page<CredentialsEntry> shape — `items` replaces the legacy `entries`. */
  items: CredentialsEntry[];
  pageInfo: { hasMore: boolean; limit: number; nextCursor?: string };
}

/** `GET /admin/config` envelope — only the field the wizard needs. */
interface AdminConfigResponse {
  config?: { gateway?: { publicBaseUrl?: string } };
}

/**
 * Fetch the per-provider credentials status from the gateway.
 * Returns the list of providers that declare a credentials spec, plus the
 * collector's hostname so callers can decide whether to auto-open URLs.
 */
export async function fetchCredentialsStatus(
  deviceId?: string,
): Promise<CredentialsStatusResponse> {
  const qs = deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : "";
  return gatewayJson<CredentialsStatusResponse>(`/admin/credentials${qs}`);
}

/**
 * Resolve the gateway origin a `{gatewayOrigin}` token expands to in the CLI.
 * Prefers the configured `gateway.publicBaseUrl` (an operator may set an
 * externally-reachable URL that differs from where the CLI connects); otherwise
 * falls back to the origin of the gateway URL the CLI itself talks to — which
 * is the host the OAuth callback server runs on. Pure, so the expansion is unit
 * testable without a live gateway.
 *
 * Unlike the portal's `resolveGatewayOrigin` (which falls back to
 * `window.location.origin`), the CLI has no browser origin, so its fallback is
 * `GATEWAY_URL`. Returns "" only if that URL is unparseable.
 */
export function resolveWizardOrigin(config: AdminConfigResponse, gatewayUrl: string): string {
  const publicBaseUrl = publicBaseUrlFromAdminConfig(config);
  if (publicBaseUrl) return publicBaseUrl;
  try {
    return new URL(gatewayUrl).origin;
  } catch {
    return "";
  }
}

/**
 * Fetch the gateway origin for token expansion. Degrades to the CLI's own
 * gateway URL origin if `/admin/config` is unreachable, so the wizard still
 * renders a concrete redirect URL rather than the bare token.
 */
async function fetchWizardOrigin(): Promise<string> {
  let config: AdminConfigResponse = {};
  try {
    config = await gatewayJson<AdminConfigResponse>("/admin/config");
  } catch {
    /* config unreachable — fall back to the CLI's gateway URL origin */
  }
  return resolveWizardOrigin(config, GATEWAY_URL);
}

/**
 * Whether the CLI is running on the same host as the collector. Compares
 * `os.hostname()` here to the collector-reported hostname. When equal we
 * can safely auto-open browser tabs (the OAuth callback server runs on
 * this machine). When unequal we just print URLs.
 */
export function isSameHostAsCollector(reportedHostname?: string): boolean {
  if (!reportedHostname) return false;
  return reportedHostname === collectorHostname();
}

/** The facts of this CLI's host the destination wording depends on. */
export interface WizardHost {
  /** This CLI's own config directory. */
  configDir: string;
  /**
   * The Docker install this CLI runs in: its config directory is bind-mounted
   * at the same absolute path, so a path in it means the same file on the
   * machine the operator is typing on.
   */
  dockerProjectDir: string | null;
  /** Whether a secret this CLI's config directory receives now is encrypted. */
  secretsEncrypted(): Promise<boolean>;
}

export function defaultWizardHost(): WizardHost {
  const configDir = process.env.OMNESIS_CONFIG_DIR ?? DEFAULT_CONFIG_DIR;
  return {
    configDir,
    dockerProjectDir: detectDockerContext(configDir)?.projectDir ?? null,
    secretsEncrypted: () => secretFileWritesEncrypted({ configDir }),
  };
}

/**
 * Where a credential the wizard collects is saved and whether it is encrypted
 * there, in the words the operator reads before pasting it.
 *
 * A collector on this machine shares this CLI's config directory, so the path
 * and the encryption are this CLI's to state. Under Docker the path is the one
 * on the host too — the config directory is mounted at the same absolute
 * path — so it is printed whole and said to be on this machine, rather than as
 * a `~` that would name the container's home. A collector elsewhere keeps its
 * own directory and keyring, which this CLI cannot see.
 */
export async function credentialsDestinationLines(
  input: {
    fileKey: string;
    perAccount: boolean;
    sameHost: boolean;
    host: WizardHost;
  },
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  const { fileKey, perAccount, sameHost, host } = input;
  const inDocker =
    sameHost &&
    host.dockerProjectDir !== null &&
    isWithinDir(host.configDir, host.dockerProjectDir);
  const file = join(host.configDir, `${fileKey}-credentials.json`);

  let where: string;
  if (perAccount) {
    where = "They'll be stored under the account they turn out to belong to, once verified";
  } else if (inDocker) {
    where = `They'll be saved on this machine to ${file}`;
  } else if (sameHost) {
    where = `They'll be saved to ${file}`;
  } else {
    where = "They'll be saved to the collector's config dir";
  }
  // POSIX mode bits do not describe Windows ACL permissions.
  const permissions = platform === "win32" ? "" : " (mode 0600)";
  const lines = [`${where}${permissions}.`];
  if (!sameHost) return lines;
  lines.push(
    (await host.secretsEncrypted())
      ? "Encrypted at rest with this install's keyring."
      : "Not encrypted at rest: this install has no keyring armed. Run `omnesis secure` to encrypt it, with every other secret file.",
  );
  return lines;
}

/** Best-effort; the wizard also prints the URL for manual opening. */
function openInBrowser(url: string): void {
  const invocation = browserInvocation(url);
  try {
    const child = spawn(invocation.command, invocation.args, { stdio: "ignore", detached: true });
    child.on("error", () => {
      /* swallow — fall back to printing the URL */
    });
    child.unref();
  } catch {
    /* swallow */
  }
}

type Choice = SerializedProviderCredentialsSpec["fields"][number];

/** Ask for the value a step hangs on, into `fields`; false when the user cancels. */
async function askChoice(choice: Choice, fields: Record<string, string>): Promise<boolean> {
  const prompts = await import("@clack/prompts");
  const chosen = await prompts.select({
    message: choice.label,
    initialValue: choice.default,
    options: [...(choice.options ?? [])],
  });
  if (prompts.isCancel(chosen)) {
    prompts.cancel("Cancelled — credentials not set up.");
    return false;
  }
  fields[choice.name] = String(chosen);
  return true;
}

/** A guide's Markdown for a terminal: bold names as bold, values to copy in colour. */
export function guideText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/gu, `${c.bold}$1${c.reset}`)
    .replace(/`([^`\n]+)`/gu, `${c.cyan}$1${c.reset}`);
}

/**
 * Explain what is needed and walk the user through the provider's site, one
 * step at a time. A step's choice goes into `fields`. False when they cancel.
 */
async function walkSteps(
  providerName: string,
  spec: SerializedProviderCredentialsSpec,
  sameHost: boolean,
  fields: Record<string, string>,
): Promise<boolean> {
  const prompts = await import("@clack/prompts");
  console.log(`\n${c.bold}${providerName} credentials setup${c.reset}\n`);
  console.log(guideText(spec.wizard.intro));
  console.log();
  console.log(`${c.dim}Why?${c.reset} ${guideText(spec.wizard.why)}`);
  console.log();
  console.log(
    `${c.dim}Estimated time: ~${spec.wizard.estMinutes} minute${spec.wizard.estMinutes === 1 ? "" : "s"}.${c.reset}`,
  );
  console.log();

  const proceed = await prompts.confirm({
    message: "Ready to start?",
    initialValue: true,
  });
  if (prompts.isCancel(proceed) || proceed === false) {
    prompts.cancel("Cancelled — credentials not set up.");
    return false;
  }

  // Walk the steps sequentially. Each step waits for the user before
  // moving on so they can work through the platform's UI without losing
  // context.
  for (let i = 0; i < spec.wizard.steps.length; i++) {
    const step = spec.wizard.steps[i];
    const stepNum = `${i + 1}/${spec.wizard.steps.length}`;
    console.log(`\n${c.bold}[${stepNum}] ${step.title}${c.reset}\n`);
    const choice = stepChoice(step, spec.fields);
    if (choice) {
      if (!(await askChoice(choice, fields))) return false;
      console.log();
    }
    const page = step.kind === "open-url" ? step.url : undefined;
    if (page) console.log(`Open  ${c.cyan}${page}${c.reset}\n`);
    console.log(guideText(stepBody(step, spec.fields, fields)));

    if (page) {
      if (sameHost) {
        const open = await prompts.confirm({
          message: "Open the page in your browser now?",
          initialValue: true,
        });
        if (prompts.isCancel(open)) {
          prompts.cancel("Cancelled.");
          return false;
        }
        if (open) openInBrowser(page);
      } else {
        console.log(`\n${c.dim}Open the page in a browser on any computer.${c.reset}`);
      }
    }

    // Don't gate the last step — we'll prompt for the field values next.
    if (i < spec.wizard.steps.length - 1) {
      const cont = await prompts.confirm({ message: "Done — continue?", initialValue: true });
      if (prompts.isCancel(cont) || cont === false) {
        prompts.cancel("Cancelled — credentials not set up.");
        return false;
      }
    }
  }
  return true;
}

/**
 * Walk the user through a provider's setup steps and collect the fields it
 * declares. Returns the cleaned values, or `null` if the user cancelled.
 *
 * Collection is separated from saving because a per-account credential is not
 * saved here at all: it is handed to the auth flow, which stores it under the
 * account its probe resolves. Only a provider-wide credential has somewhere to
 * be written before authentication.
 */
export async function collectCredentialFields(
  entry: CredentialsEntry,
  ctx: {
    sameHost: boolean;
    perAccount?: boolean;
    host?: WizardHost;
    /** Ask for the values only: the user has been through the steps. */
    fieldsOnly?: boolean;
  },
): Promise<Record<string, string> | null> {
  const prompts = await import("@clack/prompts");
  const { providerName, fileKey } = entry;

  // The spec is a shared descriptor that may carry `{gatewayOrigin}` tokens
  // (e.g. Enable Banking's redirect URL). Expand them to the gateway's real
  // origin up front so every step body, placeholder, and field default the CLI
  // renders below is a concrete, paste-ready value — matching what the portal
  // wizard shows.
  const origin = await fetchWizardOrigin();
  const spec = expandSpecTokens(entry.spec, origin);

  const fields: Record<string, string> = {};
  if (ctx.fieldsOnly) {
    for (const step of spec.wizard.steps) {
      const choice = stepChoice(step, spec.fields);
      if (choice && !(await askChoice(choice, fields))) return null;
    }
  } else if (!(await walkSteps(providerName, spec, ctx.sameHost, fields))) {
    return null;
  }

  console.log(`\n${c.bold}Paste the credentials you just created${c.reset}`);
  const destinationLines = await credentialsDestinationLines({
    fileKey,
    perAccount: ctx.perAccount === true,
    sameHost: ctx.sameHost,
    host: ctx.host ?? defaultWizardHost(),
  });
  console.log(`${c.dim}${destinationLines.join("\n")}${c.reset}\n`);

  for (const field of spec.fields) {
    if (field.hidden) {
      // The guide is where the user registers the default, so without it only
      // what they chose is sent.
      const value = fields[field.name] ?? (ctx.fieldsOnly ? undefined : field.default);
      if (value) fields[field.name] = value;
      continue;
    }
    const ask = field.secret ? prompts.password : prompts.text;
    // Pre-fill a (non-secret) field that ships an expanded default — e.g. the
    // redirect URL — so the user just confirms the exact value rather than
    // retyping it. Secrets are never seeded.
    const seeded = !field.secret && field.default ? { initialValue: field.default } : {};
    const value = await ask({
      message: field.required === false ? `${field.label} (optional)` : field.label,
      placeholder: field.placeholder,
      ...seeded,
      validate: (raw) => {
        const v = (raw ?? "").toString().trim();
        if (!v) return field.required === false ? undefined : `${field.label} is required`;
        if (field.pattern && !new RegExp(field.pattern).test(v)) {
          return field.patternHint ?? `${field.label} has invalid format`;
        }
        return undefined;
      },
    });
    if (prompts.isCancel(value)) {
      prompts.cancel("Cancelled — credentials not set up.");
      return null;
    }
    fields[field.name] = String(value ?? "").trim();
  }

  return fields;
}

/**
 * Collect a provider-wide credential and save it. Returns `true` on success,
 * `false` on cancel or error. Caller logs context-specific success messaging.
 *
 * Not for a `perAccount` spec — those have no provider-wide slot, and the
 * collector refuses the write. Use `collectCredentialFields` and pass the
 * result into the auth flow instead.
 */
export async function runCredentialsWizard(
  entry: CredentialsEntry,
  ctx: {
    deviceId: string;
    sameHost: boolean;
    host?: WizardHost;
    fieldsOnly?: boolean;
  },
): Promise<boolean> {
  // Refuse before collecting anything. The collector rejects a provider-wide
  // write for a per-account spec, so walking the user through the explainer and
  // the paste prompt only to fail at the end costs them an API key they cannot
  // recover from the screen.
  if (entry.spec.perAccount) {
    console.error(
      `${c.yellow}${entry.providerName} credentials belong to a single account, not to the provider.${c.reset}\n` +
        `${c.dim}Connect an account with ${c.reset}omnesis sources add ${entry.providerType}${c.dim}, ` +
        `or replace a rotated key with ${c.reset}omnesis sources reauth <source-id>${c.dim}.${c.reset}`,
    );
    return false;
  }
  const fields = await collectCredentialFields(entry, ctx);
  if (!fields) return false;
  return saveProviderCredentials(entry, ctx.deviceId, fields);
}

/**
 * After a provider refused the saved application credential: offer to enter it
 * again, without the setup steps. Returns whether a new one was saved; false
 * when the user would rather not, or when the credential belongs to one account
 * and is asked for by the sign-in itself.
 */
export async function reenterCredentials(deviceId: string, fileKey: string): Promise<boolean> {
  const status = await fetchCredentialsStatus(deviceId);
  const entry = status.items.find((item) => item.fileKey === fileKey);
  if (!entry || entry.spec.perAccount) return false;
  const prompts = await import("@clack/prompts");
  const again = await prompts.confirm({
    message: `Enter the ${entry.providerName} credentials again?`,
    initialValue: true,
  });
  if (again !== true) return false;
  return runCredentialsWizard(entry, {
    deviceId,
    sameHost: isSameHostAsCollector(status.hostname),
    fieldsOnly: true,
  });
}

/**
 * Save a provider-wide credential on the collector — what the wizard does
 * with the fields it collected, and what `sources add --set` does with fields
 * given on the command line. Returns `false`, having said why, on failure.
 */
export async function saveProviderCredentials(
  entry: Pick<CredentialsEntry, "fileKey" | "providerName">,
  deviceId: string,
  fields: Record<string, string>,
): Promise<boolean> {
  try {
    await withSpinner(`Saving ${entry.providerName} credentials`, () =>
      gatewayJson(`/admin/credentials/${encodeURIComponent(entry.fileKey)}`, {
        method: "POST",
        body: JSON.stringify({ deviceId, fields }),
      }),
    );
  } catch (err) {
    console.error(
      `${c.red}Failed to save credentials: ${err instanceof Error ? err.message : String(err)}${c.reset}`,
    );
    return false;
  }

  console.log(`\n${c.green}${entry.providerName} credentials saved.${c.reset}`);
  return true;
}

/**
 * Find the credentials entry for a given provider type or fileKey, or print
 * an error and return undefined.
 */
export function resolveCredentialsEntry(
  target: string,
  entries: CredentialsEntry[],
): CredentialsEntry | undefined {
  const found = entries.find((e) => e.fileKey === target || e.providerType === target);
  if (found) return found;
  console.error(
    `${c.red}No credentials provider matches: ${target}${c.reset}\n` +
      `${c.dim}Known: ${entries.map((e) => e.fileKey).join(", ")}${c.reset}`,
  );
  return undefined;
}
