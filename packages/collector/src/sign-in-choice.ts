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
  const { localhost } = spec.returnAddresses;
  const choose = (from: ReturnOptions) =>
    chooseReturn(registered, saved[PASSED_OVER_ADDRESSES_FIELD] ?? "", from, localhost);
  const browser = options ?? UNKNOWN_BROWSER;
  const choice = choose(browser);
  // A provider listens on its `localhost` address whoever catches the redirect,
  // so a program that holds it here would end the sign-in before it starts.
  if (choice.returnTo.via !== "loopback" || !choice.otherWay) return choice;
  if (await isFree(localhost)) return choice;
  log.info(`${localhost} is taken on this computer; using another way back`);
  return choose({ ...browser, skip: choice.otherWay });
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
