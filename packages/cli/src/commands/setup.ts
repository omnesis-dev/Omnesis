// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { resolve } from "node:path";
import { defineCommand } from "citty";
import { select, isCancel } from "@clack/prompts";
import { DEFAULT_CONFIG_DIR } from "@omnesis/core";
import { CliError, EXIT_USER_ERROR, EXIT_CANCELLED } from "../utils.js";
import { headlessRole, planServices } from "../setup/plan.js";
import { configureInstalled } from "../setup/installed.js";

export const setupCommand = defineCommand({
  meta: { name: "setup", description: "Configure this computer as a gateway, collector or both" },
  args: {
    adopt: {
      type: "boolean",
      description: "Take over a library released by a same-version package uninstall",
    },
    role: { type: "string", description: "gateway, collector or both" },
    port: { type: "string", description: "Local gateway port" },
    "gateway-url": { type: "string", description: "HTTPS address to join as a collector" },
    "trust-fingerprint": {
      type: "string",
      description: "Expected remote gateway certificate fingerprint",
    },
    "code-file": { type: "string", description: "File holding the one-time pairing code" },
    "keyring-passphrase-file": {
      type: "string",
      description: "Read the storage passphrase from this private file",
    },
    embedder: { type: "string", description: "Embedding model for a local gateway" },
    model: {
      type: "boolean",
      default: true,
      description: "Use --no-model to skip the model download",
    },
    service: {
      type: "boolean",
      default: true,
      description: "Use --no-service to configure without registering services",
    },
    prompt: { type: "boolean", default: true, description: "Use --no-prompt to skip questions" },
    "dry-run": {
      type: "boolean",
      description: "Show the plan without changing files or starting services",
    },
  },
  async run({ args }) {
    const interactive = process.stdin.isTTY && process.stdout.isTTY && args.prompt;
    let choice: unknown = args.role;
    if (choice === undefined && interactive) {
      choice = await select({
        message: "What should this computer do?",
        options: [
          { value: "both", label: "Keep the library and collect local data" },
          { value: "gateway", label: "Keep the library only" },
          { value: "collector", label: "Collect for an existing library" },
        ],
      });
      if (isCancel(choice)) throw new CliError("Setup cancelled.", EXIT_CANCELLED);
    }
    const parsed = headlessRole.safeParse(choice);
    if (!parsed.success || args._.length)
      throw new CliError("Choose --role gateway, collector or both.", EXIT_USER_ERROR);
    const role = parsed.data;
    if (args.embedder && !args.model)
      throw new CliError("Choose either --embedder or --no-model.", EXIT_USER_ERROR);
    const plan = planServices({ kind: "native", role });
    const flags: string[] = [];
    for (const name of [
      "gateway-url",
      "trust-fingerprint",
      "code-file",
      "keyring-passphrase-file",
      "port",
      "embedder",
    ] as const) {
      const value = args[name];
      if (value === undefined) continue;
      if (
        typeof value !== "string" ||
        !value.trim() ||
        value.startsWith("-") ||
        /[\r\n]/u.test(value)
      )
        throw new CliError(`Invalid --${name}.`, EXIT_USER_ERROR);
      flags.push("--" + name, value);
    }
    const remote = args["gateway-url"];
    if (remote) {
      const url = URL.parse(remote);
      if (
        !url ||
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== "/"
      )
        throw new CliError(
          "Use a gateway HTTPS origin without credentials, a path or query.",
          EXIT_USER_ERROR,
        );
    }
    if (plan.needsPairing && (args.port !== undefined || args.embedder !== undefined))
      throw new CliError("Only a local gateway uses --port or --embedder.", EXIT_USER_ERROR);
    if (!plan.needsPairing && (remote || args["code-file"] || args["trust-fingerprint"]))
      throw new CliError("Pairing options require --role collector.", EXIT_USER_ERROR);
    if (
      args.port &&
      (!/^\d+$/u.test(args.port) || Number(args.port) < 1 || Number(args.port) > 65535)
    )
      throw new CliError("Choose a port from 1 to 65535.", EXIT_USER_ERROR);
    if (!args.service) flags.push("--no-service");
    if (!args.model) flags.push("--no-model");
    if (!interactive) flags.push("--no-prompt");
    if (args["dry-run"]) flags.push("--dry-run");
    if (plan.needsPairing) flags.push("--collector");
    else if (!plan.collector) flags.push("--gateway-only");
    await configureInstalled({
      configDir: resolve(process.env.OMNESIS_CONFIG_DIR ?? DEFAULT_CONFIG_DIR),
      role,
      adopt: !!args.adopt,
      flags,
      entry: process.argv[1]!,
    });
  },
});
