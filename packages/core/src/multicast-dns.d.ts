// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Ambient types for `multicast-dns`, which ships none: what a search on the local network uses. */
declare module "multicast-dns" {
  type ResourceRecord =
    | { name: string; type: "A" | "PTR"; ttl?: number; data: string }
    | {
        name: string;
        type: "SRV";
        ttl?: number;
        data: { port: number; weight?: number; priority?: number; target: string };
      }
    | { name: string; type: "TXT"; ttl?: number; data: string | Buffer | Array<string | Buffer> };

  interface MulticastDns {
    on(event: "error", handler: (error: Error) => void): void;
    on(
      event: "response",
      handler: (packet: { answers: ResourceRecord[]; additionals: ResourceRecord[] }) => void,
    ): void;
    on(
      event: "query",
      handler: (packet: { questions: Array<{ name: string; type: string }> }) => void,
    ): void;
    respond(response: { answers: ResourceRecord[] }): void;
    removeAllListeners(): void;
    query(
      query: { questions: Array<{ name: string; type: string }> },
      callback: (error?: Error | null) => void,
    ): void;
    destroy(callback: () => void): void;
  }

  export default function open(options: {
    /** Address of the network to join and send on. */
    interface: string;
    /** Address the socket is bound to, which `interface` would be otherwise. */
    bind: string;
  }): MulticastDns;
}
