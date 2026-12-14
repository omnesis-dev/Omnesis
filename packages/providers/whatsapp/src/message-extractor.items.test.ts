// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** What `extractMessage` keeps of a message's `contextInfo` for its item: the quoted id and the mentions. */

import { describe, test, expect } from "vitest";
import { extractMessage } from "./message-extractor.js";
import type { proto } from "@whiskeysockets/baileys";

/** JIDs are assembled from their parts so no literal reads as an address. */
const pn = (user: string): string => `${user}@s.whatsapp.net`;
const group = (id: string): string => `${id}@g.us`;

const CHAT = group("120000000000000001");
const MAYA = pn("12025550123");
const SELF = pn("12025550101");

function wa(message: proto.IMessage): proto.IWebMessageInfo {
  return {
    key: { id: "MSG1", remoteJid: CHAT, participant: MAYA, fromMe: false },
    messageTimestamp: 1_709_900_000,
    pushName: "Maya",
    message,
  };
}

describe("extractMessage: quoted id and mentions", () => {
  test("a reply keeps the quoted message's id beside its author and preview", () => {
    const stored = extractMessage(
      wa({
        extendedTextMessage: {
          text: "Three it is.",
          contextInfo: {
            stanzaId: "QUOTED9",
            participant: SELF,
            quotedMessage: { conversation: "Three torches?" },
          },
        },
      }),
    );
    expect(stored).toMatchObject({
      type: "text",
      text: "Three it is.",
      quotedId: "QUOTED9",
      quotedSender: SELF,
      quotedText: "Three torches?",
    });
    expect(stored?.mentionedJids).toBeUndefined();
    expect(stored?.edited).toBeUndefined();
  });

  test("a reply to media has no preview text but still names what it quotes", () => {
    const stored = extractMessage(
      wa({
        extendedTextMessage: {
          text: "Nice shot",
          contextInfo: {
            stanzaId: "IMG7",
            participant: MAYA,
            quotedMessage: { imageMessage: { mimetype: "image/jpeg" } },
          },
        },
      }),
    );
    expect(stored?.quotedId).toBe("IMG7");
    expect(stored?.quotedText).toBeUndefined();
  });

  test("mentions are kept in the order WhatsApp lists them", () => {
    const stored = extractMessage(
      wa({
        extendedTextMessage: {
          text: "@12025550101 @12025550142 route cards?",
          contextInfo: { mentionedJid: [SELF, pn("12025550142")] },
        },
      }),
    );
    expect(stored?.mentionedJids).toEqual([SELF, pn("12025550142")]);
    expect(stored?.quotedId).toBeUndefined();
  });

  test("an empty mention list and a context that only carries a timer keep nothing", () => {
    const stored = extractMessage(
      wa({
        extendedTextMessage: { text: "hi", contextInfo: { mentionedJid: [], expiration: 86_400 } },
      }),
    );
    expect(stored?.mentionedJids).toBeUndefined();
    expect(stored?.quotedId).toBeUndefined();
    expect(stored?.quotedSender).toBeUndefined();
  });

  test.each([
    [
      "image",
      { imageMessage: { caption: "look", contextInfo: { stanzaId: "Q1", mentionedJid: [SELF] } } },
    ],
    [
      "video",
      { videoMessage: { caption: "look", contextInfo: { stanzaId: "Q1", mentionedJid: [SELF] } } },
    ],
    [
      "audio",
      { audioMessage: { ptt: true, contextInfo: { stanzaId: "Q1", mentionedJid: [SELF] } } },
    ],
    [
      "document",
      {
        documentMessage: {
          fileName: "a.pdf",
          contextInfo: { stanzaId: "Q1", mentionedJid: [SELF] },
        },
      },
    ],
    [
      "location",
      { locationMessage: { name: "Pier", contextInfo: { stanzaId: "Q1", mentionedJid: [SELF] } } },
    ],
  ] as Array<[string, proto.IMessage]>)("a %s message keeps both", (type, message) => {
    const stored = extractMessage(wa(message));
    expect(stored?.type).toBe(type);
    expect(stored?.quotedId).toBe("Q1");
    expect(stored?.mentionedJids).toEqual([SELF]);
  });

  test("a plain conversation message has no context to keep", () => {
    const stored = extractMessage(wa({ conversation: "hello" }));
    expect(stored).toMatchObject({ type: "text", text: "hello" });
    expect(stored?.quotedId).toBeUndefined();
    expect(stored?.mentionedJids).toBeUndefined();
  });

  test("a disappearing reply keeps its quoted id through the wrapper", () => {
    const stored = extractMessage(
      wa({
        ephemeralMessage: {
          message: {
            extendedTextMessage: { text: "ok", contextInfo: { stanzaId: "Q2", participant: MAYA } },
          },
        },
      }),
    );
    expect(stored?.quotedId).toBe("Q2");
  });
});
