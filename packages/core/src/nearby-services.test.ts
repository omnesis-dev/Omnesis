// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TYPE = "_omnesis._tcp.local";
const INSTANCE = "Omnesis._omnesis._tcp.local";
const HOST = "omnesis-18601.local";

class Network extends EventEmitter {
  asked: string[] = [];
  destroyed = false;
  refuse?: Error;
  query(
    query: { questions: Array<{ name: string; type: string }> },
    callback: (error?: Error) => void,
  ) {
    this.asked.push(...query.questions.map(({ name, type }) => `${type} ${name}`));
    queueMicrotask(() => callback(this.refuse));
  }
  destroy(callback: () => void) {
    this.destroyed = true;
    queueMicrotask(callback);
  }
  say(answers: unknown[], additionals: unknown[] = []) {
    this.emit("response", { answers, additionals });
  }
}

const networks: Network[] = [];
let opened: (network: Network) => void = () => {};
let usable = true;
vi.mock("multicast-dns", () => ({
  default: () => {
    const network = new Network();
    networks.push(network);
    opened(network);
    return network;
  },
}));
vi.mock("./network-discovery.js", async (original) => ({
  ...(await original<typeof import("./network-discovery.js")>()),
  networkInterfacesUsable: () => usable,
}));

import { findNearbyServices, NearbyAnswers } from "./nearby-services.js";
import type { ResourceRecord } from "multicast-dns";

const pointer = { name: TYPE, type: "PTR", data: INSTANCE } as const;
const service = { name: INSTANCE, type: "SRV", data: { port: 18601, target: HOST } } as const;
const text = {
  name: INSTANCE,
  type: "TXT",
  data: [Buffer.from("v=1"), Buffer.from("scheme=https")],
} satisfies ResourceRecord;
const address = { name: HOST, type: "A", data: "192.168.1.2" } as const;
const complete = {
  host: HOST,
  port: 18601,
  text: { v: "1", scheme: "https" },
  addresses: ["192.168.1.2"],
};

describe("what announcements add up to", () => {
  it("joins the records of one packet, whatever their order and case", () => {
    const answers = new NearbyAnswers(TYPE);
    expect(
      answers.add([address, text, { ...service, name: INSTANCE.toUpperCase() }, pointer]),
    ).toEqual([]);
    expect(answers.complete()).toEqual([complete]);
  });

  it("asks for what is missing in the announced spelling", () => {
    const answers = new NearbyAnswers(TYPE);
    expect(answers.add([pointer])).toEqual([
      { name: INSTANCE, type: "SRV" },
      { name: INSTANCE, type: "TXT" },
    ]);
    expect(answers.add([service, text])).toEqual([{ name: HOST, type: "A" }]);
    expect(answers.complete()).toEqual([]);
    expect(answers.add([address])).toEqual([]);
    expect(answers.complete()).toEqual([complete]);
  });

  it("leaves out a service that is departing or of another type", () => {
    const answers = new NearbyAnswers(TYPE);
    answers.add([{ ...pointer, ttl: 0 }, service, text, address]);
    answers.add([{ ...pointer, name: "_printer._tcp.local" }, service, text, address]);
    expect(answers.complete()).toEqual([]);
  });

  it("remembers a bounded number of services and addresses", () => {
    const answers = new NearbyAnswers(TYPE);
    for (let at = 0; at < 200; at++) {
      const name = `flood-${at}.${TYPE}`;
      answers.add([
        { ...pointer, data: name },
        { ...service, name },
        { ...text, name },
        { ...address, data: `10.0.0.${at}` },
      ]);
    }
    expect(answers.complete()).toHaveLength(16);
    expect(answers.complete()[0]!.addresses).toHaveLength(8);
  });

  it("keeps the first value of a repeated key and drops oversized text", () => {
    const read = (data: string[]) => {
      const answers = new NearbyAnswers(TYPE);
      answers.add([pointer, service, { ...text, data }, address]);
      return answers.complete()[0]!.text;
    };
    expect(read(["V=1", "v=2", "flag", "=x"])).toEqual({ v: "1" });
    expect(read(["v=1", `note=${"x".repeat(1100)}`])).toEqual({});
  });
});

describe.skipIf(process.platform === "win32")("a search", () => {
  const go = (searchMs = 60, signal = new AbortController().signal, on = ["192.168.1.10"]) =>
    findNearbyServices(TYPE, searchMs, signal, () => on);

  beforeEach(() => {
    networks.length = 0;
    opened = () => {};
    usable = true;
  });
  afterEach(() => {
    for (const network of networks) expect(network.destroyed).toBe(true);
  });

  it("asks every network and lets go of them", async () => {
    opened = (network) =>
      setImmediate(() => network.say([pointer], networks[1] === network ? [service, text] : []));
    setTimeout(() => networks[0]!.say([address]), 20);
    await expect(go(5_000, undefined, ["192.168.1.10", "10.1.2.3"])).resolves.toEqual([complete]);
    expect(networks).toHaveLength(2);
    expect(networks[0]!.asked).toContain(`PTR ${TYPE}`);
  });

  it("finds nothing within its time on a quiet network", async () => {
    await expect(go()).resolves.toEqual([]);
  });

  it("survives answers that make no sense", async () => {
    opened = (network) =>
      setImmediate(() => {
        network.say([{ name: TYPE, type: "PTR" }]);
        network.say([null, { type: "SRV" }]);
        network.emit("response", {});
        network.say([pointer, service, text, address]);
      });
    await expect(go(5_000)).resolves.toEqual([complete]);
  });

  it("cannot search without a network, or when the port or the sending is refused", async () => {
    await expect(go(60, undefined, [])).rejects.toThrow("no local network");
    usable = false;
    await expect(go()).rejects.toThrow("no local network");
    usable = true;
    opened = (network) =>
      setImmediate(() => network.emit("error", Object.assign(new Error("in use"))));
    await expect(go(5_000)).rejects.toThrow("in use");
    opened = (network) => (network.refuse = new Error("not permitted"));
    await expect(go(5_000)).rejects.toThrow("not permitted");
  });

  it("goes on with the networks that work", async () => {
    opened = (network) => {
      if (networks[0] === network) network.refuse = new Error("not permitted");
      else setImmediate(() => network.say([pointer, service, text, address]));
    };
    await expect(go(5_000, undefined, ["10.1.2.3", "192.168.1.10"])).resolves.toEqual([complete]);
  });

  it("stops when it is no longer wanted", async () => {
    const stop = new AbortController();
    const search = go(60_000, stop.signal);
    setTimeout(() => stop.abort(), 10);
    await expect(search).rejects.toThrow();
  });
});
