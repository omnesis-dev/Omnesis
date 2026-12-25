// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { z } from "zod";
import { continued, desktopAccountSchema, safeBrowserUrl } from "./account-connect.js";
import { desktopText } from "./platform/index.js";
import type { DesktopProfile } from "./environment.js";
import type { DesktopProtocolContext } from "./protocol.js";
import type { CoordinatorDependencies } from "./coordinator-runtime.js";
import type { DesktopPairing } from "./enrollment.js";
/**
 * A portal sign-in code: single use, valid for one minute, and spent by the page it opens. The
 * portal takes it from `?token=`, signs in and strips it from the address, so no lasting
 * credential ever appears in a URL.
 */
const portalCodeSchema = z.object({ pairingCode: z.string().regex(/^[A-F0-9]{10}$/u) });
const PORTAL_CODE_TTL_MS = 60_000;

/**
 * Opens the library's web page. On a Mac that keeps the library it opens signed in, through a
 * one-time code; a Mac that uses a library elsewhere opens the page, which asks to sign in.
 */
export async function openDesktopPortal(
  profile: DesktopProfile,
  context: DesktopProtocolContext,
  operations: Pick<CoordinatorDependencies, "readInstall" | "request"> & {
    readPair(): Promise<DesktopPairing | null>;
  },
): Promise<void> {
  const install = await operations.readInstall(profile);
  let origin: string;
  if (install?.mode === "home") {
    const account = desktopAccountSchema.parse(
      await operations.request(profile, "/admin/cloud-relay", { signal: context.signal }),
    );
    if (!account.account?.linked || !account.publicOrigin)
      throw new Error("Connect your account first");
    origin = account.publicOrigin;
  } else {
    const pairing = await operations.readPair();
    if (!pairing) throw new Error(desktopText("Connect this Mac first"));
    origin = pairing.gatewayUrl;
  }
  const base = new URL(safeBrowserUrl(origin));
  if (base.pathname !== "/" || base.search || base.hash) throw new Error("Invalid library origin");
  const url = new URL("/portal/", base);
  if (install?.mode === "home") {
    const { pairingCode } = portalCodeSchema.parse(
      await operations.request(profile, "/admin/devices/pair", {
        method: "POST",
        body: { kind: "portal", ttlMs: PORTAL_CODE_TTL_MS },
        signal: context.signal,
      }),
    );
    url.searchParams.set("token", pairingCode);
  }
  await context.interactions.ask(
    "openBrowser",
    {
      url: url.href,
      message:
        install?.mode === "home"
          ? "Open your library’s web page in your browser, already signed in."
          : "Open the advanced web settings in your browser. You may be asked to sign in.",
    },
    continued,
    context.signal,
  );
}
