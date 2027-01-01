// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { findWindowsNearbyRecords, windowsNearbyRecords } from "./windows-nearby-services.js";

const answer = (value: unknown) => Buffer.from(JSON.stringify(value));

it("reads the records of a service", () => {
  const records = [
    { name: "_omnesis._tcp.local", type: "PTR", data: "Omnesis._omnesis._tcp.local" },
    {
      name: "Omnesis._omnesis._tcp.local",
      type: "SRV",
      data: { port: 18601, target: "omnesis-18601.local" },
    },
    { name: "Omnesis._omnesis._tcp.local", type: "TXT", data: ["v=1", "scheme=https"] },
    { name: "omnesis-18601.local", type: "A", data: "192.168.1.2" },
  ];
  expect(windowsNearbyRecords(answer(records))).toEqual(records);
});

it("leaves out a record of another shape", () => {
  const name = "Omnesis._omnesis._tcp.local";
  expect(
    windowsNearbyRecords(
      answer([
        null,
        { type: "PTR", data: name },
        { name, type: "A", data: 7 },
        { name, type: "SRV", data: { port: "18601", target: "omnesis.local" } },
        { name, type: "SRV" },
        { name, type: "TXT", data: ["v=1", 2] },
        { name, type: "AAAA", data: "fd00::1" },
      ]),
    ),
  ).toEqual([]);
  expect(() => windowsNearbyRecords(answer({}))).toThrow("unknown way");
});

it.runIf(process.platform === "win32")(
  "asks Windows, which answers with nothing for a service nobody announces",
  async () => {
    const never = new AbortController().signal;
    await expect(
      findWindowsNearbyRecords("_omnesis-nobody._tcp.local", 500, never),
    ).resolves.toEqual([]);
  },
);
