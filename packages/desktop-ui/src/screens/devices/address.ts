// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { App } from "../../app/app.js";

const relay = z.looseObject({
  enabled: z.boolean().nullish(),
  account: z.looseObject({ linked: z.boolean().nullish() }).nullish(),
  certificate: z
    .looseObject({ state: z.string().nullish(), lastError: z.string().nullish() })
    .nullish(),
  tunnel: z.looseObject({ state: z.string().nullish() }).nullish(),
  publicMcp: z
    .looseObject({ ready: z.boolean().nullish(), lastError: z.string().nullish() })
    .nullish(),
  publicOrigin: z.string().nullish(),
});
type Relay = z.infer<typeof relay>;

const LOCAL = ["localhost", "127.0.0.1", "[::1]"];

export type AddressState =
  | { readonly state: "ready"; readonly url: string }
  /** It becomes ready by itself; the page keeps checking. */
  | { readonly state: "waiting"; readonly message: string }
  | { readonly state: "missing"; readonly message: string };

/** Whether new devices can use the library's secure address, from what its account reports. */
export function addressState(status: Relay, connection: string, where: string): AddressState {
  const { certificate, tunnel, publicMcp } = status;
  const linked = status.enabled === true && status.account?.linked !== false;
  const direct = new URL(connection);
  const isDirect = direct.protocol === "https:" && !LOCAL.includes(direct.hostname);
  if (!linked) {
    return isDirect
      ? { state: "ready", url: direct.origin }
      : {
          state: "missing",
          message: `Connect your Omnesis account first, so your devices can reach ${where} at home and away.`,
        };
  }
  const secured = ["valid", "expiring"].includes(certificate?.state ?? "");
  const usable = publicMcp?.ready === true;
  const broken =
    ["failed", "expired"].includes(certificate?.state ?? "") ||
    (Boolean(certificate?.lastError) && !(secured && usable));
  if (broken) {
    return {
      state: "missing",
      message: `Omnesis couldn’t secure the address of ${where}. Review remote access in Setup there.`,
    };
  }
  if (!usable && publicMcp?.lastError) {
    return {
      state: "missing",
      message: `The secure address isn’t responding. Review remote access in Setup on ${where}.`,
    };
  }
  if (certificate?.state && !secured) {
    return {
      state: "waiting",
      message: `Omnesis is still setting up the secure address of ${where}. This page moves on as soon as it’s ready.`,
    };
  }
  if (!usable || (tunnel?.state && tunnel.state !== "online") || !status.publicOrigin) {
    return {
      state: "waiting",
      message: `Reconnecting to Omnesis. This page moves on as soon as it’s back.`,
    };
  }
  return { state: "ready", url: status.publicOrigin };
}

export async function readAddress(app: App, signal: AbortSignal): Promise<AddressState> {
  const { api } = app.library;
  const status = await api.json("GET", "/admin/cloud-relay", relay, { signal });
  const { mode, homeName } = app.session.state ?? {};
  const where =
    mode === "joined" ? (homeName ?? "the computer that keeps it") : app.words.thisComputer;
  return addressState(status, api.connection.url, where);
}
