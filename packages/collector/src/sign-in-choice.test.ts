// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  readProviderCredentials,
  writeProviderCredentials,
  type ProviderCredentialsSpec,
  type ReturnOptions,
} from "@omnesis/core";
import { chooseSignInReturn, keepReturnAddresses, rememberPassedOver } from "./sign-in-choice.js";

const HOME_RETURN = "https://omnesis.example.com/oauth/callback";
const PAGE = "https://signin.omnesis.app/return";
const LOCALHOST = "http://localhost:3000/oauth2callback";
const spec: ProviderCredentialsSpec = {
  fileKey: "files",
  required: true,
  fields: [],
  returnAddresses: { localhost: LOCALHOST, takes: "list" },
  wizard: { intro: "x", why: "y", estMinutes: 1, steps: [] },
};
const elsewhere: ReturnOptions = {
  localhost: "paste",
  page: true,
  gateways: ["https://omnesis.example.com"],
  skip: [],
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-sign-in-choice-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});
const save = (fields: Record<string, string>) => writeProviderCredentials("files", fields, dir);

test("credentials saved without a list leave the choice to the provider", async () => {
  expect(await chooseSignInReturn(spec, elsewhere, dir)).toBeUndefined();
  await save({ client_id: "id" });
  expect(await chooseSignInReturn(spec, elsewhere, dir)).toBeUndefined();
  const { returnAddresses: _none, ...plain } = spec;
  await save({ client_id: "id", return_addresses: PAGE });
  expect(await chooseSignInReturn(plain, elsewhere, dir)).toBeUndefined();
});

test("without a word about the browser the provider ends the sign-in where it always does", async () => {
  const home = "https://omnesis.example.com";
  await save({ return_addresses: `${LOCALHOST} ${HOME_RETURN} ${PAGE}` });
  expect(await chooseSignInReturn(spec, undefined, dir)).toBeUndefined();
  expect(await chooseSignInReturn(spec, undefined, dir, home)).toBeUndefined();
  // A public address the user never registered would be refused.
  await save({ return_addresses: `${LOCALHOST} ${PAGE}` });
  expect(await chooseSignInReturn(spec, undefined, dir, home)).toEqual({
    returnTo: { via: "loopback" },
  });
});

test("credentials entered again for the same app keep the addresses registered for it", async () => {
  const fields = { client_id: "id", client_secret: "old", return_addresses: PAGE };
  const app: ProviderCredentialsSpec = {
    ...spec,
    fields: [
      { name: "client_id", label: "Client ID" },
      { name: "client_secret", label: "Client secret", secret: true },
    ],
  };
  await save(fields);
  expect(await keepReturnAddresses(app, { client_id: "id", client_secret: "new" }, dir)).toEqual({
    client_id: "id",
    client_secret: "new",
    return_addresses: PAGE,
  });
  // Another app has its own addresses, and a list that is given wins.
  const other = { client_id: "other", client_secret: "new" };
  expect(await keepReturnAddresses(app, other, dir)).toEqual(other);
  const listed = { client_id: "id", client_secret: "new", return_addresses: LOCALHOST };
  expect(await keepReturnAddresses(app, listed, dir)).toEqual(listed);
  await save({ client_id: "id", client_secret: "old" });
  const plain = { client_id: "id", client_secret: "new" };
  expect(await keepReturnAddresses(app, plain, dir)).toEqual(plain);
});

test("an address turned down goes last next time, and the credentials are kept", async () => {
  await save({ client_id: "id", return_addresses: `${LOCALHOST} ${HOME_RETURN} ${PAGE}` });
  const first = await chooseSignInReturn(spec, elsewhere, dir);
  expect(first?.returnTo).toEqual({ via: "gateway", redirectUri: HOME_RETURN });

  const skip = first!.otherWay!;
  const second = await chooseSignInReturn(spec, { ...elsewhere, skip }, dir);
  expect(second?.returnTo).toEqual({ via: "page", page: PAGE });
  await rememberPassedOver("files", second!, skip, dir);
  await rememberPassedOver("files", second!, skip, dir);

  expect(await readProviderCredentials("files", dir)).toEqual({
    client_id: "id",
    return_addresses: `${LOCALHOST} ${HOME_RETURN} ${PAGE}`,
    return_addresses_passed_over: HOME_RETURN,
  });
  expect((await chooseSignInReturn(spec, elsewhere, dir))?.returnTo.via).toBe("page");

  await rememberPassedOver("files", first!, [PAGE], dir);
  expect((await chooseSignInReturn(spec, elsewhere, dir))?.returnTo.via).toBe("gateway");
});

test("a sign-in that came back at once, or on localhost, changes nothing", async () => {
  const saved = { return_addresses: `${LOCALHOST} ${HOME_RETURN} ${PAGE}` };
  await save(saved);
  await rememberPassedOver("files", { returnTo: { via: "page", page: PAGE } }, [], dir);
  await rememberPassedOver("files", { returnTo: { via: "page", page: PAGE } }, ["localhost"], dir);
  await rememberPassedOver("files", { returnTo: { via: "loopback" } }, [HOME_RETURN, PAGE], dir);
  expect(await readProviderCredentials("files", dir)).toEqual(saved);
});

test("an address another program holds on this computer is left for the next way", async () => {
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, "localhost", resolve));
  const held = `http://localhost:${(holder.address() as AddressInfo).port}/oauth2callback`;
  const busy = { ...spec, returnAddresses: { localhost: held, takes: "list" as const } };
  const caught: ReturnOptions = { ...elsewhere, localhost: "caught" };
  try {
    await save({ return_addresses: `${held} ${HOME_RETURN}` });
    const choice = await chooseSignInReturn(busy, caught, dir);
    expect(choice?.returnTo).toEqual({ via: "gateway", redirectUri: HOME_RETURN });
    expect(choice?.ways).toMatchObject([
      { via: "loopback", address: held },
      { via: "gateway", address: HOME_RETURN, current: true },
    ]);
    // With nowhere else to go, the provider says what is wrong.
    await save({ return_addresses: held });
    expect((await chooseSignInReturn(busy, caught, dir))?.returnTo.via).toBe("loopback");
  } finally {
    await new Promise((resolve) => holder.close(resolve));
  }
  await save({ return_addresses: `${held} ${HOME_RETURN}` });
  expect((await chooseSignInReturn(busy, caught, dir))?.returnTo.via).toBe("loopback");
});
