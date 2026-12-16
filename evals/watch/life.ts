// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// UTC 2027, "MM-DD HH:mm". Install July 1 at 00:00, ends Sep 30 23:59.
// Owner John Smith. Use independent invented names. Unique key within story.
export interface Fact {
  key: string;
  time: string;
  arrives?: string;
  kind: "mail" | "chat" | "file" | "event" | "bank" | "web" | "health" | "contact";
  title: string; // merchant for bank, group for chat
  body: string;
  person?: string; // full name used to derive sender address
  participants?: string[];
  sent?: boolean;
  thread?: string;
  amount?: number; // GBP, positive debit
  pending?: boolean;
  start?: string; // event
  revisionOf?: string; // key
}
export interface Hit {
  time: string;
  key?: string;
  withinMs?: number;
}
export interface Story {
  id: string;
  request: string;
  paraphrase: string;
  tags: string[];
  frontier?: boolean;
  history: Fact[];
  // 0 base, 1..5 variants. Mix positive and negative per story.
  future: (branch: number) => { facts: Fact[]; hits: Hit[]; truth: string };
  branches?: number; // total default 6
}
