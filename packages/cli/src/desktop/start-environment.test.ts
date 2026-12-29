// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { expect, it } from "vitest";
import { folderProblem } from "./start-environment.js";
import { desktopStartRefusal } from "./start-refusal.js";

const folder = join("disk", "Omnesis Library", "Data");
const refusal = (nativeCode: number) => ({
  path: join(folder, ".env"),
  cause: Object.assign(new Error("invented"), { code: "EPRIVATE", nativeCode }),
});

it("says that Windows denies access to the library's folder", () => {
  expect(desktopStartRefusal(folderProblem(refusal(5)))).toEqual({
    message: expect.stringContaining("not allowed to open its own folder"),
    folder,
  });
});

it("says that others can open the library's folder", () => {
  expect(desktopStartRefusal(folderProblem(refusal(1307)))).toEqual({
    message: expect.stringContaining("nobody else may be able to open it"),
    folder,
  });
  expect(desktopStartRefusal(folderProblem({ path: join(folder, ".env") }))).toMatchObject({
    folder,
  });
});
