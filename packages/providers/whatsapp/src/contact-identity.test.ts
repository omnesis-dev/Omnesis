// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  bareJid,
  bestContactName,
  buildContactIndex,
  contactIdentityJids,
  contactsForJid,
  isPhoneNumberOnly,
  usableName,
} from "./contact-identity.js";
import type { StoredContact } from "./types.js";

const PHONE_JID = "14155550142@s.whatsapp.net";
const LID = "987650001112233";
const LID_JID = `${LID}@lid`;

function contacts(...list: StoredContact[]): Map<string, StoredContact> {
  return new Map(list.map((c) => [c.jid, c]));
}

describe("isPhoneNumberOnly", () => {
  it.each([
    "+1∙∙∙∙∙∙∙∙42",
    "+1 ∙∙∙ ∙∙∙ ∙∙42",
    "+44 7700 •••123",
    "+33·······89",
    "+1********42",
    " +1∙∙∙∙∙∙∙∙42 ",
    "+14155550142",
    "+1 (415) 555-0142",
    "\u202a+14155550142\u202c",
    "\u202a+1 415-555-0142\u202c",
  ])("recognizes %j", (s) => {
    expect(isPhoneNumberOnly(s)).toBe(true);
  });

  it.each(["Maya Reeves", "Studio Northstar ∙ 42", "∙∙∙", "", "Jamie 2", "007", "42"])(
    "does not treat %j as a phone number",
    (s) => {
      expect(isPhoneNumberOnly(s)).toBe(false);
    },
  );
});

describe("usableName", () => {
  it("rejects empty, raw JID and phone-number-only values", () => {
    for (const s of [
      undefined,
      null,
      "",
      "   ",
      "\u202a\u202c",
      PHONE_JID,
      LID_JID,
      "123-456@g.us",
      "+1∙∙∙∙∙∙∙∙42",
      "+14155550142",
      "\u202a+14155550142\u202c",
    ]) {
      expect(usableName(s)).toBeUndefined();
    }
  });

  it("keeps real names unchanged", () => {
    expect(usableName("Maya Reeves")).toBe("Maya Reeves");
    expect(usableName("Agent 007")).toBe("Agent 007");
  });
});

describe("bestContactName", () => {
  it("prefers any saved name over any push name, and any push name over a business name", () => {
    const pushOnly: StoredContact = { jid: PHONE_JID, name: "", pushName: "maya_r" };
    const saved: StoredContact = { jid: LID_JID, name: "Maya Reeves" };
    const business: StoredContact = {
      jid: "x@s.whatsapp.net",
      name: "",
      verifiedName: "Stellar Sound",
    };
    expect(bestContactName([pushOnly, saved])).toBe("Maya Reeves");
    expect(bestContactName([business, pushOnly])).toBe("maya_r");
    expect(bestContactName([business])).toBe("Stellar Sound");
  });

  it("skips masked and JID-shaped values in every field", () => {
    const masked: StoredContact = { jid: PHONE_JID, name: "+1∙∙∙∙∙∙∙∙42", pushName: LID_JID };
    expect(bestContactName([masked])).toBeUndefined();
    expect(bestContactName([masked, { jid: LID_JID, name: "", pushName: "Maya" }])).toBe("Maya");
  });

  it("lets a real push name beat a saved name that is only the phone number", () => {
    const numberOnly: StoredContact = { jid: LID_JID, name: "\u202a+14155550142\u202c" };
    const pushed: StoredContact = { jid: PHONE_JID, name: "", pushName: "Maya Reeves" };
    expect(bestContactName([numberOnly, pushed])).toBe("Maya Reeves");
  });
});

describe("bareJid", () => {
  it("strips device suffixes, servers and a leading plus", () => {
    expect(bareJid("14155550142:3@s.whatsapp.net", "s.whatsapp.net")).toBe(PHONE_JID);
    expect(bareJid("+14155550142", "s.whatsapp.net")).toBe(PHONE_JID);
    expect(bareJid(`${LID}:0@lid`, "lid")).toBe(LID_JID);
    expect(bareJid("not-a-number@lid", "lid")).toBeUndefined();
  });
});

describe("contactIdentityJids", () => {
  it("collects the key, the LID and phone fields, and both halves through the LID map", () => {
    const c: StoredContact = { jid: LID_JID, name: "Maya Reeves" };
    expect(contactIdentityJids(c, new Map())).toEqual([LID_JID]);
    expect(contactIdentityJids(c, new Map([[LID, "+14155550142"]]))).toEqual([LID_JID, PHONE_JID]);

    const viaFields: StoredContact = {
      jid: PHONE_JID,
      name: "Maya Reeves",
      lid: LID_JID,
      phoneNumber: "14155550142:2@s.whatsapp.net",
    };
    expect(contactIdentityJids(viaFields, new Map()).sort()).toEqual([LID_JID, PHONE_JID].sort());

    const phoneOnly: StoredContact = { jid: PHONE_JID, name: "Maya Reeves" };
    expect(
      contactIdentityJids(phoneOnly, new Map(), new Map([["+14155550142", LID]])).sort(),
    ).toEqual([LID_JID, PHONE_JID].sort());
  });

  it("ignores a group or broadcast contact key", () => {
    expect(contactIdentityJids({ jid: "1-2@g.us", name: "Team" }, new Map())).toEqual([]);
  });
});

describe("contactsForJid", () => {
  it("finds a contact stored under the LID for a chat keyed by the phone JID, through the LID map", () => {
    const stored = contacts({ jid: LID_JID, name: "Maya Reeves" });
    const index = buildContactIndex(stored, new Map([[LID, "+14155550142"]]));
    expect(contactsForJid(PHONE_JID, stored, index).map((c) => c.name)).toEqual(["Maya Reeves"]);
  });

  it("finds a contact stored under the LID through its own phone field", () => {
    const stored = contacts({ jid: LID_JID, name: "Maya Reeves", phoneNumber: PHONE_JID });
    const index = buildContactIndex(stored);
    expect(contactsForJid(PHONE_JID, stored, index).map((c) => c.name)).toEqual(["Maya Reeves"]);
  });

  it("finds a phone-keyed contact without a LID field for a chat keyed by the LID", () => {
    const stored = contacts({ jid: PHONE_JID, name: "Maya Reeves" });
    const index = buildContactIndex(stored, new Map([[LID, "+14155550142"]]));
    expect(contactsForJid(LID_JID, stored, index).map((c) => c.name)).toEqual(["Maya Reeves"]);
  });

  it("puts the contact stored under the JID itself first, without duplicates", () => {
    const direct: StoredContact = { jid: PHONE_JID, name: "", pushName: "maya_r", lid: LID_JID };
    const other: StoredContact = { jid: LID_JID, name: "Maya Reeves" };
    const stored = contacts(direct, other);
    const index = buildContactIndex(stored);
    expect(contactsForJid(PHONE_JID, stored, index)).toEqual([direct, other]);
  });

  it("does not link people the LID map does not link", () => {
    const stored = contacts({ jid: LID_JID, name: "Maya Reeves" });
    const index = buildContactIndex(stored, new Map([["111222333", "+14155550142"]]));
    expect(contactsForJid(PHONE_JID, stored, index)).toEqual([]);
  });
});
