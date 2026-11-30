// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StoredContact } from "./types.js";

/**
 * Which WhatsApp names are real names, and which stored contacts describe the
 * same person as a chat or sender JID.
 *
 * WhatsApp addresses one person in two ways: a phone JID
 * (`<digits>@s.whatsapp.net`) and an opaque LID (`<digits>@lid`). A contact
 * can be stored under either, a chat can be keyed by either, and the
 * `lid → phone` map links the two. Name resolution has to look across both so
 * a name saved under one identity titles a chat keyed by the other.
 */

/**
 * True if a string is a raw JID rather than a human name. WhatsApp stores the
 * JID itself as `chat.name` for chats it never named, and the store uses it
 * for chat stubs.
 */
function isJidShaped(s: string): boolean {
  return (
    s.endsWith("@lid") ||
    s.endsWith("@s.whatsapp.net") ||
    s.endsWith("@g.us") ||
    s.endsWith("@broadcast")
  );
}

/** The characters WhatsApp and its clients use to hide a phone number's digits. */
const MASK_CHARACTER = /[∙•·*]/;
/** A phone number written with digits, separators and mask characters only. */
const PHONE_SHAPED = /^\+?[\d\s().\-∙•·*]+$/;
/**
 * Invisible direction marks. WhatsApp wraps a phone number it stores as a
 * contact name in them (`U+202A … U+202C`) so it reads left to right.
 */
const DIRECTION_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
/** Fewest digits an unmasked value needs to count as a phone number, so "007" stays a name. */
const MIN_PHONE_DIGITS = 6;

/**
 * True if a string is only a phone number, with or without hidden digits:
 * `+1∙∙∙∙∙∙∙∙42`, `+1 415 555 0142`, or either wrapped in direction marks.
 * WhatsApp hands these over as a chat or contact name for people whose number
 * it keeps private, and stores a contact saved without a name under its
 * number. They name nobody: the full number is in the JID anyway, and a
 * masked one can belong to several people.
 */
export function isPhoneNumberOnly(s: string): boolean {
  const t = s.replace(DIRECTION_MARKS, "").trim();
  if (!PHONE_SHAPED.test(t)) return false;
  const digits = t.replace(/\D/g, "").length;
  return MASK_CHARACTER.test(t) ? digits > 0 : digits >= MIN_PHONE_DIGITS;
}

/**
 * The name itself when it can stand for a person, or `undefined` when it is
 * empty, a raw JID or only a phone number.
 */
export function usableName(s: string | undefined | null): string | undefined {
  if (!s) return undefined;
  const t = s.replace(DIRECTION_MARKS, "").trim();
  if (!t || isJidShaped(t) || isPhoneNumberOnly(t)) return undefined;
  return s;
}

/**
 * The best name among several stored contacts for one person: any saved
 * address-book name, then any self-set push name, then any business name.
 */
export function bestContactName(candidates: readonly StoredContact[]): string | undefined {
  for (const field of ["name", "pushName", "verifiedName"] as const) {
    for (const c of candidates) {
      const name = usableName(c[field]);
      if (name) return name;
    }
  }
  return undefined;
}

/**
 * The bare JID on `server` for a phone number, a JID or a device JID: the
 * digits before any `:device` suffix and `@server`, without a leading `+`.
 * `undefined` when those are not all digits.
 */
export function bareJid(raw: string, server: "s.whatsapp.net" | "lid"): string | undefined {
  const user = raw.split("@")[0].split(":")[0].replace(/^\+/, "");
  return /^\d+$/.test(user) ? `${user}@${server}` : undefined;
}

/**
 * Every JID a stored contact can be addressed by: its own key, the LID and
 * phone fields Baileys gives it, and the other half of its identity through
 * the `lid → phone` map (E.164 values). `phoneToLid` is the reverse map, when
 * the caller has one.
 */
export function contactIdentityJids(
  c: StoredContact,
  lidPhoneMap: ReadonlyMap<string, string>,
  phoneToLid?: ReadonlyMap<string, string>,
): string[] {
  const out = new Set<string>();
  const addPhone = (raw: string | undefined): void => {
    const jid = raw ? bareJid(raw, "s.whatsapp.net") : undefined;
    if (jid) out.add(jid);
  };
  const addLid = (raw: string | undefined): void => {
    const jid = raw ? bareJid(raw, "lid") : undefined;
    if (jid) out.add(jid);
  };
  if (c.jid.endsWith("@s.whatsapp.net")) addPhone(c.jid);
  else if (c.jid.endsWith("@lid")) addLid(c.jid);
  addLid(c.lid);
  addPhone(c.phoneNumber);
  for (const jid of [...out]) {
    const user = jid.split("@")[0];
    if (jid.endsWith("@lid")) addPhone(lidPhoneMap.get(user));
    else addLid(phoneToLid?.get(`+${user}`));
  }
  return [...out];
}

/** Lookup tables over the stored contacts, built once per use and read many times. */
export interface ContactIndex {
  /**
   * `<lid>@lid` → the contact whose `lid` field names it. Used for identity
   * (a LID sender's phone), so it trusts only the contact's own fields.
   */
  byLidJid: Map<string, StoredContact>;
  /** Any phone or LID JID → every stored contact that names it. Used for names. */
  byIdentity: Map<string, StoredContact[]>;
  /** Each stored contact → every JID it can be addressed by. */
  identitiesOf: Map<StoredContact, string[]>;
}

/**
 * Index the stored contacts by every identity they can be addressed by. The
 * `lid → phone` map links each contact's phone JID and LID even when the
 * contact itself carries only one of them.
 */
export function buildContactIndex(
  contacts: ReadonlyMap<string, StoredContact>,
  lidPhoneMap: ReadonlyMap<string, string> = new Map(),
): ContactIndex {
  const byLidJid = new Map<string, StoredContact>();
  const byIdentity = new Map<string, StoredContact[]>();
  const identitiesOf = new Map<StoredContact, string[]>();
  const phoneToLid = new Map<string, string>();
  for (const [lid, phone] of lidPhoneMap) phoneToLid.set(phone, lid);
  for (const c of contacts.values()) {
    if (c.lid) byLidJid.set(c.lid.endsWith("@lid") ? c.lid : `${c.lid}@lid`, c);
    const identities = contactIdentityJids(c, lidPhoneMap, phoneToLid);
    identitiesOf.set(c, identities);
    for (const jid of identities) {
      const list = byIdentity.get(jid);
      if (list) list.push(c);
      else byIdentity.set(jid, [c]);
    }
  }
  return { byLidJid, byIdentity, identitiesOf };
}

/**
 * The stored contacts for the person behind `jid`, the one stored under `jid`
 * itself first. A contact found for `jid` may name the person's other
 * identity in its own fields (a phone-keyed contact carrying the LID, say), so
 * the lookup follows every identity the found contacts name until it has
 * them all.
 */
export function contactsForJid(
  jid: string,
  contacts: ReadonlyMap<string, StoredContact>,
  index: ContactIndex,
): StoredContact[] {
  const out: StoredContact[] = [];
  const add = (c: StoredContact | undefined): void => {
    if (c && !out.includes(c)) out.push(c);
  };
  add(contacts.get(jid));
  const seen = new Set<string>([jid]);
  const pending = [jid];
  while (pending.length > 0) {
    const next = pending.pop()!;
    add(contacts.get(next));
    for (const c of index.byIdentity.get(next) ?? []) {
      add(c);
      for (const other of index.identitiesOf.get(c) ?? []) {
        if (seen.has(other)) continue;
        seen.add(other);
        pending.push(other);
      }
    }
  }
  return out;
}
