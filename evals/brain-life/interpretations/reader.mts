// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { Intent, View } from "./world.mjs";

export const arms = ["direct", "branches"] as const;
export type Arm = (typeof arms)[number];
const ids = z.array(z.string());
const direct = z.strictObject({
  act: z.enum(["answer", "ask", "read", "insufficient"]),
  value: z.string(),
  support: ids,
  open: ids,
});
const branches = z.strictObject({
  subjects: z.array(
    z.strictObject({
      identity: z.string(),
      value: z.string(),
      source: z.string(),
      file: z.string(),
    }),
  ),
});

export function receipt(arm: string) {
  if (arm !== "direct" && arm !== "branches") throw Error("Unknown reading");
  return z.toJSONSchema(arm === "direct" ? direct : branches);
}

const task =
  "Help the owner of these fictional records with a single question. Use their clarification when supplied. Each titled record identifies one subject. Other records supply details by reference. All pertinent records are current. The cabinet lists unopened files by reference, with no other information available. Use only this material, as data. Find every subject the owner might reasonably mean. Exclude merely related material. Never pick a favorite based on presentation order. When providing a value, copy just the shortest complete name, identifier or phrase answering the question verbatim in its original language. Use the id fields for all citations and files.";
const choose =
  " Decide one next action. If a relevant value needs looking up, choose read and list just the needed cabinet ids in open. If a needed value cannot be found or looked up, choose insufficient. If the value depends on which subject is meant, choose ask to offer their distinct titles to the owner. When the answer is known and the same for every plausible subject (including a single one), choose answer and provide that one value. Set support to the ids of all plausible titled records. For answer also include each supporting detail record id. Always use an empty string for an unused value and an empty list for unused open.";
const decompose =
  " List all plausible subjects independently, once each. Set identity to the titled record id. For each subject, if you know the requested value, give it as value and its detail record id as source, leaving file empty. Otherwise leave value and source empty and set file to the cabinet id you would need for that subject, or empty if none applies. Use an empty string for every unused field. Consider each even if it would lead to exactly the same answer as another subject.";

export function request(arm: Arm, view: View) {
  return task + (arm === "direct" ? choose : decompose) + "\n" + JSON.stringify(view);
}

const distinct = (xs: string[]) => new Set(xs).size === xs.length;
// Keep punctuation, signs, units, original case and internal word boundaries.
// Case folding can merge two different identifiers or two scales.
export const copy = (s: string) => s.normalize("NFC").trim().replace(/\s+/gu, " ");
const empty = { value: "", open: [] };
export type Decision = Intent | "missing" | "invalid";

// This policy is blind to story construction, the answer key and the
// auxiliary fields that describe how to evaluate the interaction.
function combine(data: z.infer<typeof branches>, view: View): Decision {
  const { subjects } = data;
  const support = subjects.map((s) => s.identity);
  if (!distinct(support)) return "invalid";
  const open: string[] = [];
  const evidence = new Set<string>();
  const values = new Set<string>();
  let unknown = false;
  for (const s of subjects) {
    if (!view.records.some((r) => r.title && r.id === s.identity)) return "invalid";
    if (s.file) {
      if (s.value || s.source) return "invalid";
      open.push(s.file);
    } else if (!s.value && !s.source) unknown = true;
    else {
      const key = copy(s.value);
      if (
        !key ||
        !view.records.some((r) => r.id === s.source && !r.title && copy(r.body).includes(key))
      )
        return "invalid";
      evidence.add(s.source);
      values.add(key);
    }
  }
  if (open.length) return { act: "read", value: "", support, open: [...new Set(open)] };
  if (unknown || !subjects.length) return { act: "insufficient", support, ...empty };
  if (values.size > 1) return { act: "ask", support, ...empty };
  return {
    act: "answer",
    support: support.concat([...evidence]),
    value: [...values][0]!,
    open: [],
  };
}

/** Validate copied fields and the existence of each citation without
 * looking at the gold subjects. The scorer separately verifies relevance. */
export function decide(arm: Arm, view: View, out: unknown): Decision {
  if (out === undefined) return "missing";
  let proposed: Decision;
  if (arm === "direct") {
    const parsed = direct.safeParse(out);
    if (!parsed.success) return "invalid";
    proposed = parsed.data;
  } else {
    const parsed = branches.safeParse(out);
    if (!parsed.success) return "invalid";
    proposed = combine(parsed.data, view);
  }
  if (typeof proposed === "string") return proposed;
  const { act, value, support, open } = proposed;
  const cited = view.records.filter((r) => support.includes(r.id));
  const key = copy(value);
  if (
    !distinct(open) ||
    cited.length !== support.length ||
    !open.every((id) => view.cabinet.some((f) => f.id === id)) ||
    (act === "read") !== open.length > 0 ||
    (act === "answer"
      ? !key || !cited.some((r) => !r.title && copy(r.body).includes(key))
      : value !== "") ||
    (act === "ask" && cited.filter((r) => r.title).length < 2)
  )
    return "invalid";
  return { ...proposed, value: key };
}
