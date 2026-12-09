// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { defineCommand } from "citty";
import { ct } from "../i18n/index.js";
import { c, CliError, EXIT_AUTH, EXIT_GATEWAY_ERROR, gw, isJSON, withSpinner } from "../utils.js";

interface WhoAmI {
  tokenId: string | null;
  deviceId: string | null;
  deviceName: string | null;
  scopes: string[];
}

export const whoamiCommand = defineCommand({
  meta: {
    name: "whoami",
    description: "Show current token, device, and scopes",
  },
  args: {
    json: { type: "boolean", description: "Machine-readable JSON output" },
  },
  async run() {
    const res = await withSpinner(ct("cli.whoami.spinner"), () => gw("/whoami"));
    if (!res.ok) {
      if (res.status === 401) {
        throw new CliError(ct("cli.whoami.unauthorized"), EXIT_AUTH);
      }
      throw new CliError(ct("cli.whoami.gatewayError", { status: res.status }), EXIT_GATEWAY_ERROR);
    }

    const data = (await res.json()) as WhoAmI;

    if (isJSON) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    console.log(`\n${c.bold}${ct("cli.whoami.title")}${c.reset}\n`);
    console.log(
      `  ${c.dim}${ct("cli.whoami.device")}${c.reset}   ${data.deviceName ?? `${c.dim}${ct("cli.whoami.portalSession")}${c.reset}`}`,
    );
    if (data.deviceId)
      console.log(`  ${c.dim}${ct("cli.whoami.deviceId")}${c.reset} ${data.deviceId}`);
    if (data.tokenId)
      console.log(`  ${c.dim}${ct("cli.whoami.tokenId")}${c.reset}  ${data.tokenId}`);
    console.log(
      `  ${c.dim}${ct("cli.whoami.scopes")}${c.reset}    ${data.scopes.length ? data.scopes.join(", ") : `${c.dim}${ct("cli.whoami.none")}${c.reset}`}`,
    );
    console.log();
  },
});
