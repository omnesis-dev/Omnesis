// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  readProviderCredentials,
  writeProviderCredentials,
  type ProviderCredentialsSpec,
  type ReturnOptions,
} from "@omnesis/core";
import { chooseSignInReturn, rememberReturn } from "./sign-in-choice.js";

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

test("a gateway that says nothing about the browser gets localhost", async () => {
  await save({ return_addresses: `${LOCALHOST} ${HOME_RETURN} ${PAGE}` });
  expect(await chooseSignInReturn(spec, undefined, dir)).toEqual({ returnTo: { via: "loopback" } });
});

test("the way that worked is preferred next time, and the credentials are kept", async () => {
  await save({ client_id: "id", return_addresses: `${LOCALHOST} ${HOME_RETURN} ${PAGE}` });
  const first = await chooseSignInReturn(spec, elsewhere, dir);
  expect(first?.returnTo).toEqual({ via: "gateway", redirectUri: HOME_RETURN });

  const second = await chooseSignInReturn(spec, { ...elsewhere, skip: first!.otherWay! }, dir);
  expect(second?.returnTo).toEqual({ via: "page", page: PAGE });
  await rememberReturn("files", second!, dir);
  await rememberReturn("files", second!, dir);

  expect(await readProviderCredentials("files", dir)).toEqual({
    client_id: "id",
    return_addresses: `${LOCALHOST} ${HOME_RETURN} ${PAGE}`,
    return_addresses_worked: PAGE,
  });
  expect((await chooseSignInReturn(spec, elsewhere, dir))?.returnTo.via).toBe("page");
});

test("a sign-in that ended on localhost is not noted", async () => {
  await save({ return_addresses: LOCALHOST });
  await rememberReturn("files", { returnTo: { via: "loopback" } }, dir);
  expect(await readProviderCredentials("files", dir)).toEqual({ return_addresses: LOCALHOST });
});
