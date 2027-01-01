// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One bounded search for a service other computers announce on the local network (DNS-SD over
 * multicast DNS). Windows is asked through its own DNS client, because a program that listens
 * there itself makes the firewall ask the owner. Elsewhere the search speaks the protocol, so it
 * needs no Avahi, and releases its sockets before it answers. The caller treats every field as
 * somebody else's claim.
 */

// `@omnesis/source-sdk` compiles this file without the rest of its folder.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- an ambient declaration has nothing to import
/// <reference path="./multicast-dns.d.ts" />

import { networkInterfacesUsable, realLanIpv4s } from "./network-discovery.js";
import type { MulticastDns, ResourceRecord } from "multicast-dns";

export interface NearbyService {
  host: string;
  port: number;
  addresses: string[];
  text: Record<string, string>;
}

/** Bounds on what any number of announcements can make a search remember. */
const MAX_NETWORKS = 4;
const MAX_SERVICES = 16;
const MAX_ADDRESSES = 8;
const MAX_TEXT_BYTES = 1024;
/** Time left for other computers to answer, once one has. */
const GRACE_MS = 250;

interface Announced {
  /** As announced: some responders only answer to their own spelling. */
  name: string;
  target?: string;
  host?: string;
  port?: number;
  text?: Record<string, string>;
}

/** What the answers so far add up to. Names compare without case, as DNS does. */
export class NearbyAnswers {
  private readonly services = new Map<string, Announced>();
  private readonly hosts = new Map<string, Set<string>>();

  private readonly type: string;

  constructor(type: string) {
    this.type = type.toLowerCase();
  }

  /** Takes in one packet and returns what still has to be asked, each name at most once. */
  add(records: readonly ResourceRecord[]): Array<{ name: string; type: "SRV" | "TXT" | "A" }> {
    // A departing service is announced once more with no time left.
    const live = records.filter((record) => record.ttl !== 0);
    for (const record of live) {
      if (record.type !== "PTR" || record.name.toLowerCase() !== this.type) continue;
      const key = record.data.toLowerCase();
      if (this.services.size < MAX_SERVICES && !this.services.has(key))
        this.services.set(key, { name: record.data });
    }
    const missing: Array<{ name: string; type: "SRV" | "TXT" | "A" }> = [];
    for (const record of live) {
      const service = this.services.get(record.name.toLowerCase());
      if (!service) continue;
      if (record.type === "SRV") {
        service.target = record.data.target;
        service.host = record.data.target.toLowerCase();
        service.port = record.data.port;
        if (!this.hosts.has(service.host)) this.hosts.set(service.host, new Set());
      } else if (record.type === "TXT") service.text = textOf(record.data);
    }
    for (const record of live) {
      if (record.type !== "A") continue;
      const addresses = this.hosts.get(record.name.toLowerCase());
      if (addresses && addresses.size < MAX_ADDRESSES) addresses.add(record.data);
    }
    for (const { name, target, host, text } of this.services.values()) {
      if (target === undefined || host === undefined) missing.push({ name, type: "SRV" });
      else if (!this.hosts.get(host)?.size) missing.push({ name: target, type: "A" });
      if (text === undefined) missing.push({ name, type: "TXT" });
    }
    return missing;
  }

  /** Every service whose address, port and text have all arrived. */
  complete(): NearbyService[] {
    return [...this.services.values()].flatMap(({ host, port, text }) => {
      const addresses = host === undefined ? undefined : this.hosts.get(host);
      return host !== undefined && port !== undefined && text && addresses?.size
        ? [{ host, port, text, addresses: [...addresses] }]
        : [];
    });
  }
}

function textOf(data: string | Buffer | Array<string | Buffer>): Record<string, string> {
  const items = (Array.isArray(data) ? data : [data]).map((item) => item.toString("utf8"));
  if (items.reduce((size, item) => size + Buffer.byteLength(item) + 1, 0) > MAX_TEXT_BYTES)
    return {};
  // The first use of a key counts, and keys compare without case (RFC 6763, 6.4).
  const text = new Map<string, string>();
  for (const item of items) {
    const at = item.indexOf("=");
    const key = item.slice(0, at).toLowerCase();
    if (at > 0 && !text.has(key)) text.set(key, item.slice(at + 1));
  }
  return Object.fromEntries(text);
}

/**
 * Services of a type such as `_name._tcp.local`. Answers a moment after the first complete one, or
 * with none after `searchMs`. Throws when this computer cannot search: it is on no local network,
 * or something keeps the program from the multicast port.
 */
export async function findNearbyServices(
  type: string,
  searchMs: number,
  signal: AbortSignal,
  networks: () => string[] = realLanIpv4s,
): Promise<NearbyService[]> {
  signal.throwIfAborted();
  if (process.platform === "win32") {
    const { findWindowsNearbyRecords } = await import("@omnesis/platform");
    const answers = new NearbyAnswers(type);
    answers.add(await findWindowsNearbyRecords(type, searchMs, signal));
    return answers.complete();
  }
  // multicast-dns lists the interfaces inside a socket callback, where a failure cannot be caught.
  const addresses = networkInterfacesUsable() ? networks().slice(0, MAX_NETWORKS) : [];
  if (addresses.length === 0) throw new Error("This computer is on no local network");
  // Loaded here, so the many processes that load core but never search do not pay for it.
  const { default: open } = await import("multicast-dns");
  signal.throwIfAborted();
  const answers = new NearbyAnswers(type);
  const asked = new Set<string>();
  const sockets = new Map<string, MulticastDns>();
  let failure: Error | undefined;
  await new Promise<void>((resolve) => {
    let grace: NodeJS.Timeout | undefined;
    const finish = (): void => {
      clearTimeout(limit);
      clearTimeout(grace);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const limit = setTimeout(finish, searchMs);
    signal.addEventListener("abort", finish, { once: true });
    const lost = (address: string, error: Error): void => {
      failure = error;
      const socket = sockets.get(address);
      sockets.delete(address);
      close(socket);
      if (sockets.size === 0) finish();
    };
    for (const address of addresses) {
      try {
        // Joined on this network, but bound to every address: a socket bound to one address never
        // receives what is sent to the multicast group.
        const socket = open({ interface: address, bind: "0.0.0.0" });
        sockets.set(address, socket);
        const ask = (name: string, kind: "PTR" | "SRV" | "TXT" | "A"): void => {
          const key = `${address} ${kind} ${name}`;
          if (asked.has(key) || !sockets.has(address)) return;
          asked.add(key);
          socket.query({ questions: [{ name, type: kind }] }, (error?: Error | null) => {
            if (error && sockets.has(address)) lost(address, error);
          });
        };
        socket.on("error", (error: Error) => lost(address, error));
        socket.on("response", (packet) => {
          try {
            for (const { name, type: kind } of answers.add([
              ...packet.answers,
              ...packet.additionals,
            ]))
              ask(name, kind);
          } catch {
            return; // An answer that makes no sense is no answer.
          }
          if (!grace && answers.complete().length > 0) grace = setTimeout(finish, GRACE_MS);
        });
        ask(type, "PTR");
      } catch (error) {
        lost(address, error instanceof Error ? error : new Error(String(error)));
      }
    }
  });
  const searched = sockets.size > 0;
  await Promise.all([...sockets.values()].map(close));
  signal.throwIfAborted();
  if (!searched) throw failure ?? new Error("The local network cannot be searched");
  return answers.complete();
}

function close(socket: MulticastDns | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!socket) return resolve();
    // A failure to let go of a socket must not surface as an error of its own.
    socket.removeAllListeners();
    socket.on("error", () => {});
    try {
      socket.destroy(() => resolve());
    } catch {
      resolve();
    }
  });
}
