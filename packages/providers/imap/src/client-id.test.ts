// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createImapClient } from "./client.js";
import type { ImapFlowOptions } from "imapflow";

/**
 * What the real ImapFlow tells a mail server about this client, read off the
 * wire of a loopback server standing in for it.
 */

const server = vi.hoisted(() => ({ port: 0 }));

vi.mock("imapflow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("imapflow")>();
  const { connect } = await import("node:net");
  return {
    ...actual,
    ImapFlow: class extends actual.ImapFlow {
      constructor(options: ImapFlowOptions) {
        super({
          ...options,
          transport: {
            connect: (_options, onConnect) => connect(server.port, "127.0.0.1", onConnect),
          },
        });
      }
    },
  };
});

const commands: string[] = [];
const sockets: Socket[] = [];
let imapServer: Server;

/** Accepts any login and answers every command with an OK. */
function serve(socket: Socket): void {
  sockets.push(socket);
  let buffered = "";
  socket.on("data", (chunk) => {
    buffered += chunk.toString("utf8");
    const lines = buffered.split("\r\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      const [tag, verb = ""] = line.split(" ");
      commands.push(line);
      if (verb === "CAPABILITY") socket.write("* CAPABILITY IMAP4rev1 ID\r\n");
      if (verb === "ID") socket.write("* ID NIL\r\n");
      if (verb === "LIST") socket.write('* LIST (\\Noselect) "/" ""\r\n');
      socket.write(`${tag} OK done\r\n`);
    }
  });
  socket.write("* OK [CAPABILITY IMAP4rev1 ID] ready\r\n");
}

describe("IMAP ID", () => {
  beforeAll(async () => {
    imapServer = createServer(serve);
    await new Promise<void>((resolve) => imapServer.listen(0, "127.0.0.1", resolve));
    server.port = (imapServer.address() as AddressInfo).port;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => imapServer.close(resolve));
  });

  it("names the client library and not the operating system", async () => {
    const client = createImapClient({
      host: "imap.example.com",
      username: "maya.reeves@example.com",
      password: "example-password",
    });
    await client.connect();
    await client.close();

    const sent = commands.filter((line) => line.split(" ")[1] === "ID");
    expect(sent.length).toBeGreaterThan(0);
    for (const line of sent) {
      const strings = [...line.matchAll(/"([^"]*)"/g)].map((match) => match[1]);
      const fields = strings.filter((_, index) => index % 2 === 0);
      expect(fields).toEqual(["name", "version", "vendor", "support-url"]);
    }
  });
});
