// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawnSync } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { FakeHostTailscale } from "./fake-host-tailscale.js";

const fakes: FakeHostTailscale[] = [];
afterEach(() => {
  for (const fake of fakes.splice(0)) fake.remove();
});

it("is found as a bare `tailscale` on the search path and answers what the gateway asks", () => {
  const fake = new FakeHostTailscale();
  fakes.push(fake);
  const env = { ...process.env, ...fake.env };
  // No shell: the platform's own executable lookup must find the command,
  // as it does for the gateway's probes.
  const ask = (...args: string[]) =>
    JSON.parse(execFileSync("tailscale", args, { env, encoding: "utf8" })) as unknown;

  expect(ask("status", "--json")).toEqual({ BackendState: "Stopped" });
  expect(ask("serve", "status", "--json")).toEqual({});

  const origin = fake.serve("study.tailnet.example.com", 63600, 17601);
  expect(origin).toBe("https://study.tailnet.example.com:63600");
  expect(ask("status", "--json")).toEqual({
    BackendState: "Running",
    Self: { DNSName: "study.tailnet.example.com." },
  });
  expect(ask("serve", "status", "--json")).toMatchObject({
    TCP: { "63600": { HTTPS: true } },
  });

  fake.stopServing();
  expect(ask("status", "--json")).toEqual({ BackendState: "Stopped" });
  expect(ask("serve", "status", "--json")).toEqual({});

  const refused = spawnSync("tailscale", ["up"], { env, encoding: "utf8" });
  expect(refused.status, refused.stderr).toBe(1);
});

it("leaves every other Node process its environment reaches untouched", () => {
  const fake = new FakeHostTailscale();
  fakes.push(fake);
  const unrelated = spawnSync(process.execPath, ["-e", "process.stdout.write('unrelated')"], {
    env: { ...process.env, ...fake.env },
    encoding: "utf8",
  });
  expect(unrelated.status, unrelated.stderr).toBe(0);
  expect(unrelated.stdout).toBe("unrelated");
});
