// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where one sign-in ends, from the addresses saved with the provider's
 * credentials and what the gateway and the client say about the browser.
 */

import { createServer } from "node:net";
import {
  PASSED_OVER_ADDRESSES_FIELD,
  RETURN_ADDRESSES_FIELD,
  chooseReturn,
  createLogger,
  oauthCallbackHost,
  readProviderCredentials,
  returnName,
  toErrorMessage,
  writeProviderCredentials,
  type ProviderCredentialsSpec,
  type ReturnChoice,
  type ReturnOptions,
} from "@omnesis/core";

const log = createLogger("collector:sign-in");

/**
 * The way back for this sign-in, or undefined to leave it to the provider,
 * which ends it on `publicBaseUrl` or on `localhost` as it always does. That is
 * so for a provider that registers no addresses, for credentials saved without
 * a list, and where neither the gateway nor the client says anything about the
 * browser (`options` is undefined).
 */
export async function chooseSignInReturn(
  spec: ProviderCredentialsSpec | undefined,
  options: ReturnOptions | undefined,
  configDir: string,
  publicBaseUrl?: string,
): Promise<ReturnChoice | undefined> {
  if (!spec?.returnAddresses) return undefined;
  const saved = await readProviderCredentials(spec.fileKey, configDir);
  const registered = saved?.[RETURN_ADDRESSES_FIELD];
  if (!registered) return undefined;
  const { localhost } = spec.returnAddresses;
  const choose = (from: ReturnOptions) =>
    chooseReturn(registered, saved[PASSED_OVER_ADDRESSES_FIELD] ?? "", from, localhost);
  if (!options) {
    // The provider may not know that its public address is not on the list.
    if (!publicBaseUrl) return undefined;
    const known = choose({ localhost: "paste", page: false, gateways: [publicBaseUrl], skip: [] });
    return known.returnTo.via === "gateway" ? undefined : { returnTo: known.returnTo };
  }
  const choice = choose(options);
  // A provider listens on its `localhost` address whoever catches the redirect,
  // so a program that holds it here would end the sign-in before it starts.
  if (choice.returnTo.via !== "loopback" || !choice.otherWay) return choice;
  if (await isFree(localhost)) return choice;
  log.info(`${localhost} is taken on this computer; using another way back`);
  return choose({ ...options, skip: choice.otherWay });
}

/**
 * Notes the addresses the user turned down before the sign-in came back through
 * `choice`, so the next one tries them last. Entering the credentials again
 * saves a new list and forgets this.
 */
export async function rememberPassedOver(
  fileKey: string,
  choice: ReturnChoice,
  skipped: readonly string[],
  configDir: string,
): Promise<void> {
  if (choice.returnTo.via === "loopback") return;
  const localhost = returnName({ via: "loopback" });
  const turnedDown = skipped.filter((name) => name !== localhost);
  if (turnedDown.length === 0) return;
  try {
    const saved = await readProviderCredentials(fileKey, configDir);
    if (!saved?.[RETURN_ADDRESSES_FIELD]) return;
    const before = saved[PASSED_OVER_ADDRESSES_FIELD] ?? "";
    const passedOver = new Set([...before.split(" ").filter(Boolean), ...turnedDown]);
    passedOver.delete(returnName(choice.returnTo));
    const after = [...passedOver].join(" ");
    if (after === before) return;
    await writeProviderCredentials(
      fileKey,
      { ...saved, [PASSED_OVER_ADDRESSES_FIELD]: after },
      configDir,
    );
  } catch (error) {
    // The sign-in itself succeeded; the next one only starts without this hint.
    log.warn(`Could not note the return addresses passed over: ${toErrorMessage(error)}`);
  }
}

/**
 * `fields` as they are saved. Credentials entered again without the list, for
 * the app the saved ones belong to, keep it: the addresses are still registered
 * there. Another app has its own, so nothing is carried over to it.
 */
export async function keepReturnAddresses(
  spec: ProviderCredentialsSpec,
  fields: Record<string, string>,
  configDir: string,
): Promise<Record<string, string>> {
  if (!spec.returnAddresses || fields[RETURN_ADDRESSES_FIELD]) return fields;
  const saved = await readProviderCredentials(spec.fileKey, configDir).catch(() => null);
  const registered = saved?.[RETURN_ADDRESSES_FIELD];
  const isSameApp = spec.fields.every(
    ({ name, secret }) => secret || (saved?.[name] ?? "") === (fields[name] ?? ""),
  );
  return registered && isSameApp ? { ...fields, [RETURN_ADDRESSES_FIELD]: registered } : fields;
}

/** Whether a listener could take `address`, a `localhost` URL, on this computer. */
function isFree(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(Number(new URL(address).port), oauthCallbackHost(), () => {
      probe.close(() => resolve(true));
    });
  });
}
