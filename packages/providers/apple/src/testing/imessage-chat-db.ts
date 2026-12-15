// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A `chat.db` shaped like a current Mac's, for tests that change a history
 * and check what the iMessage source makes of it: the newer message columns,
 * `chat_message_join.message_date`, the indexes Messages creates, messages
 * linked to several chats, attachments joined to several messages, and real
 * attachment files that can be touched, removed and restored. Messages are
 * numbered with `AUTOINCREMENT`, as Messages numbers them.
 */

import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { APPLE_EPOCH_OFFSET_SECONDS } from "../epoch.js";
import { AppleProvider } from "../provider.js";
import { addContact, createAddressBook, renameContact } from "./address-book-fixture.js";

type Db = Database.Database;

/** A message date as chat.db stores it on current macOS: nanoseconds since 2001. */
export function imessageNs(date: Date): number {
  return (date.getTime() / 1000 - APPLE_EPOCH_OFFSET_SECONDS) * 1e9;
}

export interface MessageSpec {
  /** Every chat the message is linked to; usually one. */
  chats: number[];
  /** As stored: nanoseconds, or seconds as an older macOS stored them. */
  date: number;
  text?: string | null;
  fromMe?: boolean;
  handle?: number;
  read?: boolean;
  delivered?: boolean;
  dateRead?: number;
  dateEdited?: number;
  dateRetracted?: number;
  reaction?: { target: string; type: number; form: "p" | "bp" | "bare"; emoji?: string };
  guid?: string;
  /** The guid of the message this one answers inline (`thread_originator_guid`). */
  replyTo?: string;
  /** `reply_to_guid`, which Messages fills with the message before this one. */
  previousGuid?: string;
  system?: boolean;
}

export class ChatDbFixture {
  readonly db: Db;
  readonly dbPath: string;
  readonly filesDir: string;
  readonly contactsDir: string;
  private readonly book: Db;
  private nextRow = { message: 0, chat: 0, handle: 0, attachment: 0, contact: 0 };
  private fileTime = Date.UTC(2026, 0, 1) / 1000;
  private readonly handles = new Map<string, number>();

  constructor(readonly dir: string) {
    this.dbPath = join(dir, "chat.db");
    this.filesDir = join(dir, "Attachments");
    this.contactsDir = join(dir, "AddressBook");
    mkdirSync(this.filesDir, { recursive: true });
    mkdirSync(this.contactsDir, { recursive: true });
    this.book = createAddressBook(join(this.contactsDir, "AddressBook-v22.abcddb"));
    this.db = new Database(this.dbPath);
    this.db.exec(`
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, country TEXT, service TEXT);
      CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, style INTEGER,
        chat_identifier TEXT, service_name TEXT, display_name TEXT);
      CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, text TEXT,
        attributedBody BLOB, handle_id INTEGER DEFAULT 0, date INTEGER DEFAULT 0,
        is_from_me INTEGER DEFAULT 0, is_system_message INTEGER DEFAULT 0,
        service TEXT DEFAULT 'iMessage', cache_has_attachments INTEGER DEFAULT 0,
        associated_message_guid TEXT, associated_message_type INTEGER DEFAULT 0,
        associated_message_emoji TEXT, reply_to_guid TEXT, thread_originator_guid TEXT,
        group_title TEXT, is_read INTEGER DEFAULT 0, is_delivered INTEGER DEFAULT 0,
        date_read INTEGER DEFAULT 0, date_edited INTEGER DEFAULT 0,
        date_retracted INTEGER DEFAULT 0);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER,
        message_date INTEGER DEFAULT 0, PRIMARY KEY (chat_id, message_id));
      CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER, UNIQUE (chat_id, handle_id));
      CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE NOT NULL, filename TEXT,
        mime_type TEXT, uti TEXT, transfer_name TEXT, total_bytes INTEGER DEFAULT 0);
      CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER,
        UNIQUE (message_id, attachment_id));
      CREATE INDEX message_idx_date ON message(date);
      CREATE INDEX message_idx_associated_message2 ON message(associated_message_guid)
        WHERE associated_message_guid IS NOT NULL;
      CREATE INDEX chat_message_join_idx_message_date_id_chat_id
        ON chat_message_join(chat_id, message_date, message_id);
      CREATE INDEX chat_message_join_idx_message_id_only ON chat_message_join(message_id);
      CREATE INDEX message_attachment_join_idx_message_id ON message_attachment_join(message_id);
    `);
  }

  /** An AppleProvider reading this database and its address book. */
  async provider(): Promise<AppleProvider> {
    const provider = new AppleProvider({
      notesDbPath: join(this.dir, "nonexistent.sqlite"),
      remindersDirPath: join(this.dir, "nonexistent-dir"),
      imessageDbPath: this.dbPath,
      contactsDirPath: this.contactsDir,
      accountId: "test@example.com",
    });
    await provider.initialize();
    await provider.authenticate();
    return provider;
  }

  handle(id: string): number {
    let rowId = this.handles.get(id);
    if (rowId === undefined) {
      rowId = ++this.nextRow.handle;
      this.db
        .prepare("INSERT INTO handle (ROWID, id, service) VALUES (?, ?, 'iMessage')")
        .run(rowId, id);
      this.handles.set(id, rowId);
    }
    return rowId;
  }

  chat(identifier: string, members: string[], name: string | null = null): number {
    const rowId = ++this.nextRow.chat;
    this.db
      .prepare(
        "INSERT INTO chat (ROWID, guid, style, chat_identifier, service_name, display_name) VALUES (?, ?, 45, ?, 'iMessage', ?)",
      )
      .run(rowId, `iMessage;-;${identifier};${rowId}`, identifier, name);
    for (const member of members) this.addMember(rowId, member);
    return rowId;
  }

  addMember(chat: number, member: string): void {
    this.db
      .prepare("INSERT OR IGNORE INTO chat_handle_join (chat_id, handle_id) VALUES (?, ?)")
      .run(chat, this.handle(member));
  }

  renameChat(chat: number, name: string): void {
    this.db.prepare("UPDATE chat SET display_name = ? WHERE ROWID = ?").run(name, chat);
  }

  message(spec: MessageSpec): { rowId: number; guid: string } {
    const rowId = ++this.nextRow.message;
    const guid = spec.guid ?? `msg-${rowId}`;
    const reaction = spec.reaction;
    const associated = reaction
      ? reaction.form === "p"
        ? `p:0/${reaction.target}`
        : reaction.form === "bp"
          ? `bp:${reaction.target}`
          : reaction.target
      : null;
    this.db
      .prepare(
        `INSERT INTO message (ROWID, guid, text, handle_id, date, is_from_me, associated_message_guid,
           associated_message_type, is_read, is_delivered, date_read, date_edited, date_retracted,
           associated_message_emoji, thread_originator_guid, reply_to_guid, is_system_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rowId,
        guid,
        reaction ? null : (spec.text ?? `message ${rowId}`),
        spec.fromMe ? 0 : (spec.handle ?? 0),
        spec.date,
        spec.fromMe ? 1 : 0,
        associated,
        reaction?.type ?? 0,
        spec.read ? 1 : 0,
        spec.delivered === false ? 0 : 1,
        spec.dateRead ?? 0,
        spec.dateEdited ?? 0,
        spec.dateRetracted ?? 0,
        reaction?.emoji ?? null,
        spec.replyTo ?? null,
        spec.previousGuid ?? null,
        spec.system ? 1 : 0,
      );
    for (const chat of spec.chats) {
      this.db
        .prepare(
          "INSERT INTO chat_message_join (chat_id, message_id, message_date) VALUES (?, ?, ?)",
        )
        .run(chat, rowId, spec.date);
    }
    return { rowId, guid };
  }

  /** An attachment row and, unless `missing`, its file on disk. */
  attachment(
    name: string,
    mimeType: string,
    body: string,
    opts: { missing?: boolean } = {},
  ): number {
    const rowId = ++this.nextRow.attachment;
    const path = this.filePath(rowId, name);
    if (!opts.missing) this.writeFile(rowId, name, body);
    this.db
      .prepare(
        "INSERT INTO attachment (ROWID, guid, filename, mime_type, transfer_name, total_bytes) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(rowId, `att-${rowId}`, path, mimeType, name, Buffer.byteLength(body));
    return rowId;
  }

  attach(message: number, attachment: number): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO message_attachment_join (message_id, attachment_id) VALUES (?, ?)",
      )
      .run(message, attachment);
    this.db.prepare("UPDATE message SET cache_has_attachments = 1 WHERE ROWID = ?").run(message);
  }

  detach(attachment: number): void {
    this.db.prepare("DELETE FROM message_attachment_join WHERE attachment_id = ?").run(attachment);
  }

  filePath(attachment: number, name: string): string {
    return join(this.filesDir, String(attachment), name);
  }

  /** A file arriving or changing on disk, each time with a later modification time. */
  writeFile(attachment: number, name: string, body: string): void {
    const path = this.filePath(attachment, name);
    mkdirSync(join(this.filesDir, String(attachment)), { recursive: true });
    writeFileSync(path, body);
    this.fileTime += 60;
    utimesSync(path, this.fileTime, this.fileTime);
  }

  touchFile(attachment: number, name: string): void {
    this.fileTime += 60;
    utimesSync(this.filePath(attachment, name), this.fileTime, this.fileTime);
  }

  removeFile(attachment: number, name: string): void {
    rmSync(this.filePath(attachment, name), { force: true });
  }

  /** The sender rewriting a message: new text and an edit date, the same row and guid. */
  editMessage(rowId: number, text: string, dateEdited: number): void {
    this.db
      .prepare("UPDATE message SET text = ?, date_edited = ? WHERE ROWID = ?")
      .run(text, dateEdited, rowId);
  }

  /** The sender unsending a message: the row stays, without its text. */
  retractMessage(rowId: number, dateRetracted: number): void {
    this.db
      .prepare(
        "UPDATE message SET text = NULL, date_retracted = ?, date_edited = ? WHERE ROWID = ?",
      )
      .run(dateRetracted, dateRetracted, rowId);
  }

  deleteMessage(rowId: number): void {
    this.db.prepare("DELETE FROM message WHERE ROWID = ?").run(rowId);
    this.db.prepare("DELETE FROM chat_message_join WHERE message_id = ?").run(rowId);
    this.db.prepare("DELETE FROM message_attachment_join WHERE message_id = ?").run(rowId);
  }

  deleteChat(chat: number): void {
    const ids = this.db
      .prepare("SELECT message_id FROM chat_message_join WHERE chat_id = ?")
      .pluck()
      .all(chat) as number[];
    for (const id of ids) this.deleteMessage(id);
    this.db.prepare("DELETE FROM chat_handle_join WHERE chat_id = ?").run(chat);
    this.db.prepare("DELETE FROM chat WHERE ROWID = ?").run(chat);
  }

  /** Messages' "Keep Messages": every message dated before `before` deleted. */
  prune(before: number): void {
    const ids = this.db
      .prepare("SELECT ROWID FROM message WHERE date > 1000000000000 AND date < ?")
      .pluck()
      .all(before) as number[];
    for (const id of ids) this.deleteMessage(id);
  }

  contact(phone: string, firstName: string): number {
    const pk = ++this.nextRow.contact;
    addContact(this.book, pk, { firstName, lastName: "Example", phones: [phone] });
    return pk;
  }

  renameContact(pk: number, firstName: string): void {
    renameContact(this.book, pk, { firstName, lastName: "Example" });
  }

  close(): void {
    this.db.close();
    this.book.close();
  }
}
