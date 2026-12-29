// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `omnesis desktop …` as the desktop applications run it, except that it knows the relay
 * and the certificate authority of `roles-world.mts` instead of Omnesis's own. The application starts
 * it as its interface, and the interface starts it again as its helper. All they start, the library
 * and the collector included, is the ordinary program. `prepare-macos-journeys.mjs` puts it into the
 * Mac application's runtime.
 */
import { appendFile, lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { desktopProfile } from "../../packages/cli/src/desktop/environment.js";
import { prepareDesktopEnvironment } from "../../packages/cli/src/desktop/start-environment.js";

export interface RolesSettings {
  readonly relayUrl: string;
  /** What the gateway and the collector of the application read from their `.env`. */
  readonly environment: Readonly<Record<string, string>>;
  /** Where the application's library writes its identity, once it has one. */
  readonly gatewayIdFile: string;
}

// `roles-world.mts` writes it. The helper would not inherit a variable named `OMNESIS_…`.
const file = process.env.JOURNEYS_WORLD;
if (!file) throw new Error("JOURNEYS_WORLD names no file.");
const settings = JSON.parse(await readFile(file, "utf8")) as RolesSettings;
// Configuration modules read the environment as they load.
await prepareDesktopEnvironment(process.argv.slice(2));
await import("../../packages/cli/src/load-env.js");
if (process.argv[3] === "bridge") await bridge();
else await import("../../packages/cli/src/main.js");

/**
 * What the application reads. A Mac shows the account's pages in a window of its own, which no other
 * program can stand in for, so they are written down as the application is told to show them.
 */
function told(): Writable {
  const pages = process.env.JOURNEYS_PAGES;
  if (process.platform !== "darwin" || !pages) return process.stdout;
  let last: unknown;
  return new Writable({
    decodeStrings: false,
    write(line: string, _encoding, done) {
      const { interaction } = JSON.parse(line) as { interaction?: { url?: unknown } };
      const url = interaction?.url;
      const shown = typeof url === "string" && url !== last ? appendFile(pages, `${url}\n`) : null;
      last = url ?? last;
      Promise.resolve(shown).then(() => process.stdout.write(line, done), done);
    },
  });
}

async function bridge(): Promise<void> {
  const profile = desktopProfile();
  const { atomicWriteFile } = await import("@omnesis/core");
  const { withDesktopInstallLease } = await import("../../packages/cli/src/desktop/bootstrap.js");
  const { DesktopCoordinator } = await import("../../packages/cli/src/desktop/coordinator.js");
  const { desktopCoordinatorDefaults: defaults } =
    await import("../../packages/cli/src/desktop/coordinator-runtime.js");
  const { runDesktopProtocol } = await import("../../packages/cli/src/desktop/protocol.js");

  /** Before anything of the new installation runs: no model is downloaded and no service is asked. */
  const provision = async (): Promise<void> => {
    const environment = join(profile.configDir, ".env");
    const provisioned = await lstat(environment).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (provisioned) return;
    const path = join(profile.configDir, "omnesis.json");
    const config = JSON.parse(await readFile(path, "utf8")) as {
      inference?: { assignments?: Record<string, unknown> };
    };
    config.inference = {
      ...config.inference,
      assignments: { ...config.inference?.assignments, embedder: null, transcriber: null },
    };
    await atomicWriteFile(path, JSON.stringify(config), { mode: 0o600 });
    const lines = Object.entries(settings.environment).map(([key, value]) => `${key}=${value}\n`);
    await atomicWriteFile(environment, lines.join(""), { mode: 0o600 });
  };

  let handedOver: string | undefined;
  const coordinator = new DesktopCoordinator(profile, {
    relayUrl: () => settings.relayUrl,
    prepareInstall: async (current, options, ...rest) => {
      const install = await defaults.prepareInstall(current, options, ...rest);
      await withDesktopInstallLease(profile, options.signal, provision);
      return install;
    },
    request: async (current, path, options) => {
      const answer = await defaults.request(current, path, options);
      if (!path.startsWith("/admin/cloud-relay") || !answer || typeof answer !== "object")
        return answer;
      const { gatewayId, config } = answer as { gatewayId?: unknown; config?: object };
      // The certificate authority reads it at any time, and half an identity makes another name.
      if (typeof gatewayId === "string" && gatewayId !== handedOver) {
        await atomicWriteFile(settings.gatewayIdFile, gatewayId);
        handedOver = gatewayId;
      }
      // A library names terms for Let's Encrypt only, and the application waits for terms to agree to.
      return { ...answer, config: { acmeTermsUrl: `${settings.relayUrl}/terms`, ...config } };
    },
  });
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    await runDesktopProtocol({
      input: process.stdin,
      output: told(),
      signal: controller.signal,
      handle: (request, context) => coordinator.handle(request, context),
    });
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    await coordinator.close();
  }
}
