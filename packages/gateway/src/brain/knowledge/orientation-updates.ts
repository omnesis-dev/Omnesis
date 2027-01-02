// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2027 Adrien Conrath

import { common, words } from "./orientation-openings.js";
import { cuePrefix, isRoutingReference } from "./routing-terms.js";
import type Database from "better-sqlite3";

export type DisplayedOverview = { text: string; linked: ReadonlySet<string> };

/** A broad check-in can use an active project even if it was not named.
 * The ordinary short rows are independent of this optional extra room. */
function generalCheckIn(query: string) {
  if (!query.trim()) return true;
  const text = cuePrefix(query, 1024).normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
  return (
    // "Catch me up on ..." usually names a specific topic. A noun
    // following "my life" can be part of a very different question.
    /^(?:please |can you |can i have |give me )?(?:catch me up|(?:an? )?(?:quick )?overview|what(?:['’]s| is) (?:new|going on))(?: please)?[?!., ]*$/u.test(
      text,
    ) ||
    /(?<!\p{L})(?:my (?:life|day|week|priorities|projects|plate)|current projects|top of mind|what am i working on|know about me)(?=$|[?!.:,]| (?:right now|this week|today|and|at the moment)\b)/u.test(
      text,
    ) ||
    /(?<!\p{L})(?:mes projets|mon actualité|ma semaine|meine projekte|mein alltag|woran arbeite ich|mis proyectos|mi semana|mi vida|i miei progetti|la mia settimana|meus projetos|minha semana|mijn projecten|mijn week|τα έργα μου|έργα που έχω)(?!\p{L})/u.test(
      text,
    ) ||
    /(?:近況|最近のプロジェクト|取り組んでいること|プロジェクトの状況|今週の予定|我的项目|本周概况)/u.test(
      text,
    )
  );
}

// Single characters and short grammatical particles in unspaced text
// make poor evidence of a shared subject. Do not change corpus search.
function subjectTerms(terms: Set<string>) {
  return [...terms].filter((t) => t.length > 1 && !/^\p{Script=Hiragana}{1,2}$/u.test(t));
}

function distinctive(word: string) {
  return word.length >= 5 || /[\p{Script=Han}\p{Script=Katakana}]/u.test(word);
}

/** Score a bounded shortlist before spending a proof read and again
 * on the verified statement. Nothing here permits a read. */
export function updatePriority(
  db: Database.Database,
  query: string,
  terms: Set<string>,
  overview?: DisplayedOverview,
) {
  const general = generalCheckIn(query);
  // Segmentation can yield the same ticket twice when it is followed
  // by an unspaced particle. Keep all distinct IDs and Latin suffixes.
  const references = [...terms].filter((term) => {
    if (!isRoutingReference(term)) return false;
    const bare = /^(\p{Script=Latin}+\p{Nd}{2,})\p{Script=Hiragana}/u.exec(term)?.[1];
    return !bare || !isRoutingReference(bare) || !terms.has(bare);
  });
  const cues = subjectTerms(terms);
  type Signals = { activity: string | null; importance: number | null; title: string };
  const read = db.prepare<[string], Signals>(`
    SELECT json_extract(metadata_json,'$.activity') activity,
           json_extract(metadata_json,'$.importance') importance, substr(title,1,160) title
      FROM knowledge_nodes WHERE id=? AND json_valid(metadata_json)`);
  const pages = new Map<string, { active: boolean; heading: Set<string> }>();
  return (id: string, text: string) => {
    if (overview?.text.includes(JSON.stringify(text).slice(1, -1))) return 0;
    const subject = words(text);
    if (references.some((term) => !subject.has(term))) return 0;
    let page = pages.get(id);
    if (!page) {
      const row = read.get(id);
      if (!row) return 0;
      const important = typeof row.importance === "number" && row.importance >= 0.7;
      const active = row.activity === "active" || (row.activity === null && important);
      page = { active, heading: new Set(subjectTerms(words(row.title))) };
      pages.set(id, page);
    }
    const shared = cues.filter((t) => subject.has(t));
    const named = cues.length <= 2 && shared.some((t) => distinctive(t) && page.heading.has(t));
    const direct =
      references.length > 0 ||
      named ||
      shared.length >= 3 ||
      (shared.length >= 2 &&
        (shared.length > cues.length / 2 || shared.filter(distinctive).length >= 2));
    const linked = overview?.linked.has("wiki:" + id);
    if (!direct && !(general && (linked || page.active))) return 0;

    // A direct match wins. Break ties by the visible overview, existing
    // review signals and agreement with the heading before raw recency.
    const relevance = direct ? 8 * shared.length : 0;
    return (
      relevance + (linked ? 5 : page.active ? 3 : 1) + Number(common(page.heading, subject) > 0)
    );
  };
}
