// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { desktopFailureReason, desktopFolderProblem } from "./failure-reason.js";
import { DesktopLibraryFolderError } from "./generation.js";
import { answerDesktopStartRefusal, desktopStartRefusal } from "./start-refusal.js";

const failure = (code: string, path?: string) =>
  Object.assign(new Error("invented"), { code, ...(path === undefined ? {} : { path }) });

it("names what the owner can do", () => {
  const away = new DesktopLibraryFolderError("away", "/media/disk/Omnesis Library", "invented");
  expect(desktopStartRefusal(away)).toEqual({
    message: expect.stringContaining("connect that disk"),
    folder: "/media/disk/Omnesis Library",
    libraryMissing: true,
  });
  expect(desktopFailureReason(new Error("invented", { cause: away }))).toBe(away.advice);
  expect(desktopFolderProblem(new Error("invented", { cause: away }))).toEqual(away.state);
  expect(desktopFolderProblem(new Error("invented"))).toBeUndefined();
  const shared = new DesktopLibraryFolderError("shared", "/x", "invented");
  expect(desktopStartRefusal(shared)).toEqual({
    message: expect.stringContaining("nobody else"),
    folder: "/x",
  });
  expect(desktopStartRefusal(failure("EACCES", join("x", "file")))).toEqual({
    message: expect.stringContaining("not allowed"),
    folder: "x",
  });
  expect(desktopStartRefusal(failure("ERR_MODULE_NOT_FOUND"))?.message).toContain(
    "Install Omnesis again",
  );
});

it("leaves every other failure to be reported as one", () => {
  expect(desktopStartRefusal(failure("EACCES"))).toBeUndefined();
  expect(desktopStartRefusal(failure("EMFILE", "/x"))).toBeUndefined();
  expect(desktopStartRefusal(new Error("invented"))).toBeUndefined();
  expect(desktopStartRefusal("invented")).toBeUndefined();
});

it("answers with the reason until the engine could start", async () => {
  const input = new PassThrough(),
    output = new PassThrough();
  let recovered = false;
  const served = answerDesktopStartRefusal(
    { message: "Connect the disk." },
    {
      input,
      output,
      recovered: () => recovered,
    },
  );
  const ask = (id: string, command: string) => input.write(`${JSON.stringify({ id, command })}\n`);
  const answer = async () =>
    JSON.parse(String(await new Promise((resolve) => output.once("data", resolve)))) as unknown;
  input.write("not a request\n");
  ask("1", "status");
  expect(await answer()).toEqual({
    version: 1,
    id: "1",
    ok: true,
    result: { phase: "error", message: "Connect the disk." },
  });
  ask("2", "prepare");
  expect(await answer()).toMatchObject({ id: "2", ok: false, error: { code: "START_REFUSED" } });
  recovered = true;
  ask("3", "status");
  await served;
  expect(output.read()).toBeNull();
});
