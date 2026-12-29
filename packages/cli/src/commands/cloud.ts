// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { defineCommand } from "citty";
import { CliError, EXIT_USER_ERROR } from "@omnesis/cli-shared";
import { z } from "zod";
import { formatPairingCode, pairingCodeSchema } from "@omnesis/cloud-relay";
import { cloudManagementCommands } from "./cloud-management.js";
import { cloudRecoveryCommands } from "./cloud-recovery.js";
import { cloudIncidentCommands } from "./cloud-incidents.js";

type CloudIdentityOperation =
  | "google-login"
  | "register-gateway"
  | "pair-device"
  | "register-key"
  | "issue-invite"
  | "link-google"
  | "unlink-google"
  | "prepare-owner";
const success: Record<CloudIdentityOperation, string> = {
  "prepare-owner": "",
  "google-login": "Google routing identity saved.",
  "register-gateway": "Google gateway identity saved.",
  "pair-device": "Gateway key verified; device credential saved.",
  "register-key": "Gateway owner identity registered; keep its private owner-key file backed up.",
  "issue-invite": "Gateway enrollment invitation saved privately.",
  "link-google":
    "Google discovery linked. Restart the gateway with its Google pairing configuration to enable sign-in.",
  "unlink-google":
    "Google discovery link removed. Existing device permissions remain controlled by the gateway.",
};

export async function runCloudIdentityCommand(
  command: CloudIdentityOperation,
  options: { kind?: string; name?: string } = {},
): Promise<void> {
  try {
    const { runRelayCommand } = await import("@omnesis/cloud-relay/runtime");
    const env =
      options.kind !== undefined || options.name !== undefined
        ? {
            ...process.env,
            ...(options.kind === undefined
              ? {}
              : {
                  OMNESIS_CLOUD_RELAY_DEVICE_KIND: z.enum(["cli", "collector"]).parse(options.kind),
                }),
            ...(options.name === undefined
              ? {}
              : {
                  OMNESIS_CLOUD_RELAY_DEVICE_NAME: z
                    .string()
                    .trim()
                    .min(1)
                    .max(80)
                    .parse(options.name),
                }),
          }
        : process.env;
    await runRelayCommand(command, env);
    if (success[command]) process.stdout.write(success[command] + "\n");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "GOOGLE_DESKTOP_UNAVAILABLE")
        throw new CliError(
          "Google sign-in is unavailable in this installation; ask its administrator to configure the desktop OAuth client, or use QR/manual pairing",
          EXIT_USER_ERROR,
        );
      if (error.code === "CLOUD_CLIENT_TOKEN_COLLISION")
        throw new CliError(
          "An existing device credential would be replaced; use a separate OMNESIS_CONFIG_DIR for this pairing",
          EXIT_USER_ERROR,
        );
    }
    throw new CliError(
      command === "pair-device"
        ? "Could not pair through your Omnesis account. Sign in again, or pair with a QR code or pairing code. On a self-hosted relay, check the relay and OAuth configuration."
        : "Registration failed; check the relay, invitation, OAuth and private key configuration.",
      EXIT_USER_ERROR,
    );
  }
}

/** Run against the gateway's local endpoint or an independently pinned client adapter. */
export async function decideCloudPairing(
  action: "list" | "approve" | "deny",
  id?: string,
  code?: string,
): Promise<void> {
  const { gatewayJson } = await import("../utils.js");
  let companion = false;
  if (action === "list" || action === "approve") {
    const result = z
      .object({
        items: z.array(
          z.object({
            requestId: z.string().uuid(),
            name: z.string(),
            kind: z.string(),
            status: z.string(),
            verificationCode: pairingCodeSchema,
            expiresAt: z.number().int(),
            companion: z.object({ kind: z.string() }).optional(),
          }),
        ),
      })
      .parse(await gatewayJson("/admin/cloud-pairing/requests"));
    if (action === "list") {
      for (const row of result.items)
        process.stdout.write(
          `${row.requestId} ${JSON.stringify(row.name)} ${row.kind} ${row.status} ${row.verificationCode}${row.companion ? " (also collects from that computer)" : ""}\n`,
        );
      return;
    }
    const row = result.items.find((request) => request.requestId === id);
    if (!row || row.status !== "pending" || row.expiresAt <= Date.now())
      throw new CliError("No current pending pairing request matches this ID", EXIT_USER_ERROR);
    if (row.verificationCode !== formatPairingCode(code ?? ""))
      throw new CliError(
        "The code does not match the requesting device; pairing refused",
        EXIT_USER_ERROR,
      );
    companion = row.companion !== undefined;
  }
  const requestId = z.string().uuid().parse(id);
  await gatewayJson("/admin/cloud-pairing/decision", {
    method: "POST",
    body: JSON.stringify({
      requestId,
      approve: action === "approve",
      ...(companion ? { companion: true } : {}),
    }),
  });
  process.stdout.write(
    action === "deny"
      ? "Device pairing denied.\n"
      : companion
        ? "Device pairing approved. It can also collect sources from that computer.\n"
        : "Device pairing approved.\n",
  );
}

export const cloudCommand = defineCommand({
  meta: {
    name: "cloud",
    description: "Your Omnesis account: connect this gateway and add devices",
  },
  subCommands: {
    ...cloudManagementCommands,
    ...cloudRecoveryCommands,
    ...cloudIncidentCommands,
    login: defineCommand({
      meta: { name: "login", description: "Sign in with Google to find your gateways" },
      run: () => runCloudIdentityCommand("google-login"),
    }),
    register: defineCommand({
      meta: { name: "register", description: "Register this gateway's public TLS identity" },
      run: () => runCloudIdentityCommand("register-gateway"),
    }),
    "prepare-owner": defineCommand({
      meta: {
        name: "prepare-owner",
        description: "Prepare private ownership and print public enrollment metadata",
      },
      run: () => runCloudIdentityCommand("prepare-owner"),
    }),
    "register-key": defineCommand({
      meta: {
        name: "register-key",
        description: "Register this gateway with its own keys, without Google",
      },
      run: () => runCloudIdentityCommand("register-key"),
    }),
    "issue-invite": defineCommand({
      meta: {
        name: "issue-invite",
        description: "Create a private invitation for one gateway on this relay",
      },
      run: () => runCloudIdentityCommand("issue-invite"),
    }),
    "link-google": defineCommand({
      meta: {
        name: "link-google",
        description: "Optionally link Google discovery to a key-owned gateway",
      },
      run: () => runCloudIdentityCommand("link-google"),
    }),
    "unlink-google": defineCommand({
      meta: {
        name: "unlink-google",
        description: "Remove Google discovery without replacing gateway keys",
      },
      run: () => runCloudIdentityCommand("unlink-google"),
    }),
    pair: defineCommand({
      meta: {
        name: "pair",
        description:
          "Sign in to your Omnesis account, choose a gateway, and pair a CLI or collector",
      },
      args: {
        kind: { type: "string", description: "Device type: cli or collector" },
        name: { type: "string", description: "Device name shown for approval" },
      },
      run: ({ args }) =>
        runCloudIdentityCommand("pair-device", { kind: args.kind, name: args.name }),
    }),
    requests: defineCommand({
      meta: {
        name: "requests",
        description: "Show pending device comparison codes on this trusted gateway",
      },
      run: () => decideCloudPairing("list"),
    }),
    approve: defineCommand({
      meta: { name: "approve", description: "Approve a device after matching its displayed code" },
      args: {
        id: { type: "positional", required: true },
        code: {
          type: "string",
          required: true,
          description: "Comparison code displayed by the requesting device",
        },
      },
      run: ({ args }) => decideCloudPairing("approve", args.id, args.code),
    }),
    deny: defineCommand({
      meta: { name: "deny", description: "Deny a pending device pairing request" },
      args: { id: { type: "positional", required: true } },
      run: ({ args }) => decideCloudPairing("deny", args.id),
    }),
  },
});
