// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

type Read = (path: string) => Promise<Response>;
const uuid = /\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/g;
const person = z.object({
  aliases: z.array(z.object({ aliasType: z.string(), alias: z.string() })),
});
const matches = z.object({ items: z.array(z.object({ id: z.uuid() })) });
const recorded = z.object({ watchbenchPeople: z.record(z.uuid(), z.email()) }).passthrough();

async function emails(read: Read, id: string) {
  const reply = await read("/people/" + id);
  if (reply.status === 404) return [];
  if (!reply.ok) throw new Error("Failed to read benchmark person");
  const { aliases } = person.parse(await reply.json());
  return aliases
    .filter((a) => a.aliasType === "email" && z.email().safeParse(a.alias).success)
    .map((a) => a.alias)
    .sort();
}

// Each fresh gateway assigns its own people IDs. Retain only aliases from
// installed history. Never infer a match from the person's display name.
export async function freezePeople(dsl: unknown, read: Read) {
  const ids = new Set(JSON.stringify(dsl).match(uuid));
  if (!ids.size) return dsl;
  const watchbenchPeople: Record<string, string> = {};
  for (const id of ids) {
    const [email] = await emails(read, id);
    if (email) watchbenchPeople[id] = email;
  }
  return Object.keys(watchbenchPeople).length
    ? { ...z.object({}).passthrough().parse(dsl), watchbenchPeople }
    : dsl;
}

export async function restorePeople(dsl: unknown, read: Read) {
  if (!dsl || typeof dsl !== "object" || !Object.hasOwn(dsl, "watchbenchPeople")) return dsl;
  const { watchbenchPeople, ...rest } = recorded.parse(dsl);
  const replacements = new Map<string, string>();
  for (const [old, email] of Object.entries(watchbenchPeople)) {
    const reply = await read("/people/search?limit=20&q=" + encodeURIComponent(email));
    if (!reply.ok) throw new Error("Failed to resolve benchmark person");
    const { items } = matches.parse(await reply.json());
    const exact = [];
    for (const { id } of items) if ((await emails(read, id)).includes(email)) exact.push(id);
    if (exact.length !== 1) throw new Error("Missing or ambiguous frozen person");
    replacements.set(old, exact[0]);
  }
  return JSON.parse(
    JSON.stringify(rest).replace(uuid, (id) => replacements.get(id) ?? id),
  ) as unknown;
}
