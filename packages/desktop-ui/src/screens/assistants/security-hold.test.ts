// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it } from "vitest";
import { relay } from "../../testing/access.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { StubLibrary, readyState } from "../../testing/library-stub.js";
import type { App } from "../../app/app.js";

let library: StubLibrary;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  library = new StubLibrary();
});
afterEach(async () => {
  await app.close();
  library.restore();
});

it("does not blame a stranger when only the issuer record changed", async () => {
  library.on(
    "GET",
    "/admin/cloud-relay",
    relay({ incidentHold: { certificates: ["issuer-record"] } }),
  );
  ({ app, ui } = await openTestApp(readyState));
  app.show("devices");
  await ui.settle();
  expect(ui.get("security-hold-banner").props.message).toContain("once you approve it");
  await ui.act("security-hold-review");
  expect(ui.get("security-hold-summary").props.text).toContain("changed");
  expect(ui.text()).toContain("connection service is reconfigured");
  expect(ui.text()).not.toContain("didn’t create");
  await ui.act("security-hold-copy");
  expect(ui.calls).toContainEqual({
    method: "copyText",
    params: {
      text: "Omnesis security hold: certificate issuer record changed\nEvidence: issuer-record",
    },
  });
});
