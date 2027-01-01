// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import openMulticastDns, { type ResourceRecord } from "multicast-dns";
import { expect, test, vi } from "vitest";
import { findNearbyServices } from "./nearby-services.js";
import { realLanIpv4s } from "./network-discovery.js";

// The announcer opens the multicast port, which makes Windows Firewall ask the owner of a real PC.
test.runIf(process.platform === "win32" && process.env.CI)(
  "Windows finds a service announced on its network",
  { timeout: 60_000 },
  async () => {
    const address = realLanIpv4s()[0]!;
    const type = "_omnesis-test._tcp.local";
    const name = `Library.${type}`;
    const host = "omnesis-test.local";
    const answers: ResourceRecord[] = [
      { name: type, type: "PTR", ttl: 60, data: name },
      { name, type: "SRV", ttl: 60, data: { port: 18601, target: host } },
      { name, type: "TXT", ttl: 60, data: ["v=1", "scheme=https"] },
      { name: host, type: "A", ttl: 60, data: address },
    ];
    const announcer = openMulticastDns({ interface: address, bind: "0.0.0.0" });
    announcer.on("query", ({ questions }) => {
      if (questions.some((question) => question.name.endsWith(type)))
        announcer.respond({ answers });
    });
    try {
      await vi.waitFor(
        async () =>
          expect(await findNearbyServices(type, 2_000, new AbortController().signal)).toEqual([
            { host, port: 18601, text: { v: "1", scheme: "https" }, addresses: [address] },
          ]),
        { timeout: 45_000, interval: 500 },
      );
    } finally {
      await new Promise<void>((resolve) => announcer.destroy(resolve));
    }
  },
);
