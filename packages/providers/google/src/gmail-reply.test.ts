// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { describe, expect, test } from "vitest";
import {
  gmailDirection,
  gmailHeaderFields,
  gmailReplyFields,
  gmailTriage,
  gmailTriageHeaderFields,
} from "./gmail-reply.js";

describe("gmailReplyFields", () => {
  test("keeps the RFC 5322 identifiers with their brackets", () => {
    expect(
      gmailReplyFields({
        messageId: "<abc@mail.example.com>",
        inReplyTo: "<prev@mail.example.com>",
        references: "<root@mail.example.com>\r\n <prev@mail.example.com>",
      }),
    ).toEqual({
      messageId: "<abc@mail.example.com>",
      inReplyTo: "<prev@mail.example.com>",
      references: ["<root@mail.example.com>", "<prev@mail.example.com>"],
    });
  });

  test("omits identifiers the message does not carry", () => {
    expect(gmailReplyFields({ messageId: "", inReplyTo: "", references: "" })).toEqual({});
  });
});

describe("gmailDirection", () => {
  test("the SENT label means sent", () => {
    expect(gmailDirection(["SENT"], "other@example.com", "me@example.com")).toBe("sent");
  });

  test("the account's own address in From means sent", () => {
    expect(gmailDirection(["INBOX"], "Me <ME@example.com>", "me@example.com")).toBe("sent");
  });

  test("anything else is received", () => {
    expect(gmailDirection(["INBOX"], "a@example.com", "me@example.com")).toBe("received");
    expect(gmailDirection([], "", undefined)).toBe("received");
  });
});

describe("gmailTriage", () => {
  test("an unread inbox message", () => {
    expect(gmailTriage(["INBOX", "UNREAD"])).toEqual({
      unread: true,
      archived: false,
      starred: false,
    });
  });

  test("a read, archived, starred message", () => {
    expect(gmailTriage(["STARRED", "IMPORTANT"])).toEqual({
      unread: false,
      archived: true,
      starred: true,
    });
  });

  test("sent mail and drafts are not archived", () => {
    expect(gmailTriage(["SENT"]).archived).toBe(false);
    expect(gmailTriage(["DRAFT"]).archived).toBe(false);
  });
});

describe("gmailHeaderFields", () => {
  const none = { from: "", to: "", cc: "", bcc: "", replyTo: "" };

  test("keeps from, to, cc and bcc apart as bare addresses", () => {
    expect(
      gmailHeaderFields({
        ...none,
        from: "Alice <alice@example.com>",
        to: '"Bob, B." <bob@example.com>, carol@example.com',
        cc: "Carol <carol@example.com>",
        bcc: "Bob <bob@example.com>",
        labelIds: ["INBOX", "UNREAD", "Label_123"],
      }),
    ).toEqual({
      fromAddress: "alice@example.com",
      toAddresses: ["bob@example.com", "carol@example.com"],
      ccAddresses: ["carol@example.com"],
      bccAddresses: ["bob@example.com"],
      gmailLabels: ["INBOX", "UNREAD", "Label_123"],
    });
  });

  test("carries reply-to when present, trimmed", () => {
    const fields = gmailHeaderFields({
      ...none,
      replyTo: " alice+r@example.com ",
      labelIds: [],
    });
    expect(fields.replyTo).toBe("alice+r@example.com");
  });

  test("omits absent scalars and returns empty arrays for absent recipients", () => {
    expect(gmailHeaderFields({ ...none, labelIds: [] })).toEqual({
      toAddresses: [],
      ccAddresses: [],
      bccAddresses: [],
      gmailLabels: [],
    });
  });

  test("drops duplicate addresses within one header", () => {
    expect(
      gmailHeaderFields({ ...none, to: "bob@example.com, Bob <bob@example.com>", labelIds: [] })
        .toAddresses,
    ).toEqual(["bob@example.com"]);
  });
});

describe("gmailTriageHeaderFields", () => {
  test("preserves non-transport headers as Name: Value strings and skips transport blobs", () => {
    const out = gmailTriageHeaderFields([
      { name: "From", value: "Newsletter <news@example.com>" },
      { name: "To", value: "alice@example.com" },
      { name: "Subject", value: "Weekly digest" },
      { name: "List-Unsubscribe", value: "<mailto:unsub@example.com>" },
      { name: "List-Id", value: "<weekly.example.com>" },
      { name: "Auto-Submitted", value: "auto-generated" },
      { name: "Precedence", value: "bulk" },
      { name: "X-Autoreply", value: "yes" },
      { name: "X-Autorespond", value: "true" },
      { name: "DKIM-Signature", value: "v=1; a=rsa-sha256; b=blob" },
      { name: "Received", value: "from mail.example.com" },
      { name: "X-Gm-Message-State", value: "internal-blob" },
    ]);
    expect(out.rawHeaders).toEqual([
      "From: Newsletter <news@example.com>",
      "To: alice@example.com",
      "Subject: Weekly digest",
      "List-Unsubscribe: <mailto:unsub@example.com>",
      "List-Id: <weekly.example.com>",
      "Auto-Submitted: auto-generated",
      "Precedence: bulk",
      "X-Autoreply: yes",
      "X-Autorespond: true",
    ]);
  });

  test("matches transport headers whatever their case, and skips every X-Gm- header", () => {
    expect(
      gmailTriageHeaderFields([
        { name: "received", value: "from relay.example.com" },
        { name: "ARC-Seal", value: "i=1; blob" },
        { name: "x-gm-thrid", value: "123" },
        { name: "X-Mailer", value: "mailer-2.0" },
      ]).rawHeaders,
    ).toEqual(["X-Mailer: mailer-2.0"]);
  });

  test("skips headers without a name or value, and trims both", () => {
    expect(
      gmailTriageHeaderFields([
        { name: "  Subject ", value: "  Q4 budget review  " },
        { name: "", value: "orphan" },
        { name: "X-Empty", value: "   " },
        { name: null, value: null },
        {},
      ]).rawHeaders,
    ).toEqual(["Subject: Q4 budget review"]);
  });

  test("bounds a long value to 2,000 characters", () => {
    const [header] = gmailTriageHeaderFields([
      { name: "X-Long", value: "a".repeat(5_000) },
    ]).rawHeaders!;
    expect(header).toBe(`X-Long: ${"a".repeat(2_000)}`);
  });

  test("returns an empty list when every header is transport", () => {
    expect(gmailTriageHeaderFields([{ name: "Received", value: "x" }])).toEqual({
      rawHeaders: [],
    });
  });

  test("returns empty object when payload headers are missing", () => {
    expect(gmailTriageHeaderFields(undefined)).toEqual({});
  });
});
