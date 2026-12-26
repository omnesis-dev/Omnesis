// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where one sign-in ends, from the addresses saved with the provider's
 * credentials and what the gateway and the client say about the browser.
 */

import {
  RETURN_ADDRESSES_FIELD,
  WORKED_ADDRESSES_FIELD,
  chooseReturn,
  createLogger,
  readProviderCredentials,
  returnName,
  toErrorMessage,
  writeProviderCredentials,
  type ProviderCredentialsSpec,
  type ReturnChoice,
  type ReturnOptions,
} from "@omnesis/core";

const log = createLogger("collector:sign-in");

/** What a gateway that says nothing about the browser leaves: a redirect to `localhost`. */
const UNKNOWN_BROWSER: ReturnOptions = { localhost: "paste", page: false, gateways: [], skip: [] };

/**
 * The way back for this sign-in, or undefined for a provider that registers no
 * addresses and for credentials saved without a list: those keep the one
 * address the provider always used.
 */
export async function chooseSignInReturn(
  spec: ProviderCredentialsSpec | undefined,
  options: ReturnOptions | undefined,
  configDir: string,
): Promise<ReturnChoice | undefined> {
  if (!spec?.returnAddresses) return undefined;
  const saved = await readProviderCredentials(spec.fileKey, configDir);
  const registered = saved?.[RETURN_ADDRESSES_FIELD];
  if (!registered) return undefined;
  return chooseReturn(registered, saved[WORKED_ADDRESSES_FIELD] ?? "", options ?? UNKNOWN_BROWSER);
}

/**
 * Notes that a sign-in came back through `choice`, so the next one prefers it.
 * Entering the credentials again saves a new list and forgets this.
 */
export async function rememberReturn(
  fileKey: string,
  choice: ReturnChoice,
  configDir: string,
): Promise<void> {
  if (choice.returnTo.via === "loopback") return;
  try {
    const saved = await readProviderCredentials(fileKey, configDir);
    if (!saved?.[RETURN_ADDRESSES_FIELD]) return;
    const worked = (saved[WORKED_ADDRESSES_FIELD] ?? "").split(" ").filter(Boolean);
    const name = returnName(choice.returnTo);
    if (worked.includes(name)) return;
    await writeProviderCredentials(
      fileKey,
      { ...saved, [WORKED_ADDRESSES_FIELD]: [...worked, name].join(" ") },
      configDir,
    );
  } catch (error) {
    // The sign-in itself succeeded; the next one only starts without this hint.
    log.warn(`Could not note the return address that worked: ${toErrorMessage(error)}`);
  }
}
