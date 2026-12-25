// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A privacy policy read as sections, so it can be edited a part at a time.
 *
 * The whole text stays the only thing a policy is. Sections are consecutive
 * ranges of it that together cover every character, so putting them back
 * together gives the same text, and an edit replaces only the characters it is
 * about.
 *
 * The rules table and the credentials clause follow the gateway's grammar
 * (`packages/gateway/src/privacy/policy-schema.ts`). The iPhone and Mac, the
 * Android app and the Linux and Windows apps each carry the same reader, and
 * all of them are held to `wire-fixtures/privacy-policy-sections.json`.
 */

const TABLE_HEADER = "| Information | Existence | Summary | Exact or original |";
const TABLE_CELLS = 4;
const SEPARATOR_CELL = /^\s*:?-{3,}:?\s*$/;
const HEADING = /^\s{0,3}#{1,6}\s/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

const DECISION_TEXT = {
  allow: "Allow",
  reduce: "Release with reductions",
  approve: "Approval required",
  deny: "Deny",
};
const DECISION_BY_TEXT = new Map(
  Object.entries(DECISION_TEXT).map(([decision, text]) => [text.toLowerCase(), decision]),
);

export const POLICY_COLUMNS = ["existence", "summary", "exact"];

/**
 * The exact words the gateway looks for. While the clause is in a policy, an
 * answer holding a password, code or key waits for the owner's approval; once
 * it is gone or reworded, such an answer is blocked and cannot be approved.
 */
export const CREDENTIAL_WORDS = {
  rowLabel: "Passwords, authentication codes, tokens, private keys, and recovery codes",
  heading: "## Always requires approval",
  clause:
    "- **Credential release**: Approval is required for every request; a prior approval never applies to a later release.",
  /** An earlier wording, which the gateway turns into `clause` when it saves. */
  legacyClause:
    "- **Credential release**: Approval is required for every request, and standing allowances never apply.",
  denySentence: "Credentials are blocked outright and cannot be released even with approval.",
  approvalSentence:
    "Credentials are held for your approval of the exact answer, one request at a time.",
};

/** Whether a policy asks before a credential is released, rather than blocking it. */
export function asksForCredentials(text) {
  return text.includes(CREDENTIAL_WORDS.clause) || text.includes(CREDENTIAL_WORDS.legacyClause);
}

/** The cells of a table row with where each stands in the line, or null when it is not a row. */
function splitRow(line) {
  const cells = line.split("|");
  if (cells.length !== TABLE_CELLS + 2) return null;
  if (cells[0] !== "" || cells.at(-1).trim() !== "") return null;
  let at = 1;
  return cells.slice(1, -1).map((text) => {
    const cell = { text, at };
    at += text.length + 1;
    return cell;
  });
}

function readRow(line, lineStart) {
  const cells = splitRow(line);
  if (!cells) return null;
  const label = cells[0].text.trim().normalize("NFC");
  if (!label) return null;
  const row = { label, cells: {} };
  for (const [index, column] of POLICY_COLUMNS.entries()) {
    const { text, at } = cells[index + 1];
    const word = text.trim();
    const decision = DECISION_BY_TEXT.get(word.toLowerCase());
    if (!decision || (column === "existence" && decision === "reduce")) return null;
    const start = lineStart + at + text.indexOf(word);
    row[column] = decision;
    row.cells[column] = { start, end: start + word.length };
  }
  return row;
}

/** The one rules table of a policy, or null when there is none, several, or one that cannot be read. */
function readTable(text) {
  const start = text.indexOf(TABLE_HEADER);
  if (start === -1 || text.indexOf(TABLE_HEADER, start + TABLE_HEADER.length) !== -1) return null;
  const lines = text.slice(start).split("\n");
  if (lines.length < 3) return null;
  if (!splitRow(lines[1])?.every(({ text: cell }) => SEPARATOR_CELL.test(cell))) return null;
  const rows = [];
  let end = start + lines[0].length + 1 + lines[1].length;
  for (const line of lines.slice(2)) {
    if (!line.startsWith("|")) break;
    const row = readRow(line, end + 1);
    if (!row || rows.some(({ label }) => label === row.label)) return null;
    rows.push(row);
    end += 1 + line.length;
  }
  return rows.length > 0 ? { start, end, rows } : null;
}

/** Where each heading outside a code fence starts. */
function headingStarts(text) {
  const starts = [];
  let fence = null;
  let at = 0;
  for (const line of text.split("\n")) {
    const mark = FENCE.exec(line.replace(/\r$/, ""));
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) {
        fence = null;
      }
    } else if (mark && !(mark[1][0] === "`" && mark[2].includes("`"))) {
      fence = mark[1];
    } else if (HEADING.test(line)) {
      starts.push(at);
    }
    at += line.length + 1;
  }
  return starts;
}

const isBlank = (text) => !/[^ \t\r\n]/.test(text);

/** Where a section's own words end and the blank lines that set it apart begin. */
function bodyLength(text) {
  const trailing = /[ \t\r\n]*$/.exec(text);
  const lineEnd = /[\r\n]/.exec(trailing[0]);
  return lineEnd ? trailing.index + lineEnd.index : text.length;
}

/** The first lines under a section's heading, without their Markdown marks. */
function previewOf(lines) {
  return lines
    .map((line) => line.trim())
    .filter((line) => line && !/^(`{3}|~{3})/.test(line))
    .slice(0, 3)
    .map((line) => line.replace(/^([-*+]|\d+[.)]) +/, "").replaceAll("**", ""))
    .join(" ")
    .replaceAll("\r", " ");
}

function describeSection(text, start, end, first) {
  const own = text.slice(start, end);
  const lines = own.split("\n");
  while (lines.length > 1 && isBlank(lines[0])) lines.shift();
  const heading = HEADING.test(lines[0]) ? lines[0].trim() : null;
  // The policy's own title says nothing about what its first section holds.
  const isTitle = heading !== null && first && !heading.startsWith("##");
  return {
    kind: "text",
    title: heading === null || isTitle ? null : heading.replace(/^#+/, "").replace(/#+$/, "").trim(),
    preview: previewOf(heading === null ? lines : lines.slice(1)),
    start,
    end,
    bodyEnd: start + bodyLength(own),
    text: own,
  };
}

function readSections(text, table) {
  const cuts = new Set([0, text.length]);
  for (const start of headingStarts(text)) {
    if (!table || start < table.start || start > table.end) cuts.add(start);
  }
  if (table) cuts.add(table.start).add(table.end + /^(?:[ \t\r]*\n)*/.exec(text.slice(table.end))[0].length);
  const edges = [...cuts].sort((a, b) => a - b);
  const pieces = [];
  for (let index = 0; index + 1 < edges.length; index += 1) {
    const piece = { start: edges[index], end: edges[index + 1], isTable: edges[index] === table?.start };
    const before = pieces.at(-1);
    // Blank lines belong to the section they follow, or to the first one there is.
    if (before && isBlank(text.slice(piece.start, piece.end))) before.end = piece.end;
    else if (before && isBlank(text.slice(before.start, before.end))) {
      before.end = piece.end;
      before.isTable = piece.isTable;
    } else pieces.push(piece);
  }
  return pieces.map(({ start, end, isTable }, index) =>
    isTable
      ? { kind: "table", title: null, preview: "", start, end, bodyEnd: table.end, text: text.slice(start, end) }
      : describeSection(text, start, end, index === 0));
}

/**
 * Whether the table and the written rules say the same about credentials as
 * the gateway does. The gateway follows the clause alone.
 */
function credentialsAgree(text, asks, row) {
  if (asks) {
    return (!row || row.exact === "approve") && !text.includes(CREDENTIAL_WORDS.denySentence);
  }
  const promises = row && (row.exact !== "deny" || row.existence === "approve" || row.summary === "approve");
  return !promises && !text.includes(CREDENTIAL_WORDS.approvalSentence);
}

/**
 * Reads a policy. `table` is null when the rules cannot be read, and the
 * policy is then edited as text only.
 */
export function readPolicy(text) {
  const table = readTable(text);
  const row = table?.rows.find(({ label }) => label === CREDENTIAL_WORDS.rowLabel) ?? null;
  const asks = asksForCredentials(text);
  return {
    text,
    table,
    sections: readSections(text, table),
    credentials: { asks, row, agree: credentialsAgree(text, asks, row) },
  };
}

/** Whether a section holds words that decide, or say, what happens to credentials. */
export function mentionsCredentialRule(section) {
  return section.kind === "text" &&
    (asksForCredentials(section.text) ||
      section.text.includes(CREDENTIAL_WORDS.denySentence) ||
      section.text.includes(CREDENTIAL_WORDS.approvalSentence));
}

/** The answers one cell can be given, always including the one it has. */
export function decisionChoices(policy, row, column) {
  const isCredentials = row.label === CREDENTIAL_WORDS.rowLabel;
  return Object.keys(DECISION_TEXT).filter((decision) => {
    if (decision === row[column]) return true;
    if (column === "existence" && decision === "reduce") return false;
    if (!isCredentials) return true;
    if (column === "exact") return decision === "approve" || decision === "deny";
    return decision !== "approve" || policy.credentials.asks;
  });
}

function writeCells(text, row, decisions) {
  let next = text;
  // From the last cell to the first, so the places of the others stay true.
  for (const column of [...POLICY_COLUMNS].reverse()) {
    const decision = decisions[column];
    if (decision === undefined || decision === row[column]) continue;
    const { start, end } = row.cells[column];
    next = next.slice(0, start) + DECISION_TEXT[decision] + next.slice(end);
  }
  return next;
}

/**
 * The policy with one cell of its table changed and nothing else, or null when
 * that cannot be done: no such row, an answer the column does not have, or a
 * credentials cell that would contradict the clause, which is changed with
 * {@link setCredentialApproval} instead.
 */
export function setDecision(text, label, column, decision) {
  const policy = readPolicy(text);
  const row = policy.table?.rows.find((candidate) => candidate.label === label.normalize("NFC"));
  if (!row || !decisionChoices(policy, row, column).includes(decision)) return null;
  const next = writeCells(text, row, { [column]: decision });
  if (row.label === CREDENTIAL_WORDS.rowLabel && policy.credentials.agree && !readPolicy(next).credentials.agree) {
    return null;
  }
  return next;
}

/**
 * The policy with credentials asked about, or blocked outright, everywhere it
 * says so: the clause the gateway follows, the sentence that describes it, and
 * the credentials row. Null when the words cannot be found where they can be
 * changed safely.
 */
export function setCredentialApproval(text, asks) {
  const { table, credentials } = readPolicy(text);
  if (!table) return null;
  const { row } = credentials;
  let next = text;
  if (row && asks) {
    const deniedThroughout = POLICY_COLUMNS.every((column) => row[column] === "deny");
    next = writeCells(text, row, deniedThroughout
      ? { existence: "approve", summary: "approve", exact: "approve" }
      : { exact: "approve" });
  } else if (row) {
    const tighten = (decision) => decision === "approve" ? "deny" : decision;
    next = writeCells(text, row, {
      existence: tighten(row.existence),
      summary: tighten(row.summary),
      exact: "deny",
    });
  }
  next = asks
    ? fileClause(replaceOnce(next, CREDENTIAL_WORDS.denySentence, CREDENTIAL_WORDS.approvalSentence))
    : replaceOnce(dropClause(next), CREDENTIAL_WORDS.approvalSentence, CREDENTIAL_WORDS.denySentence);
  const result = readPolicy(next);
  return result.table && result.credentials.asks === asks && result.credentials.agree ? next : null;
}

function replaceOnce(text, search, replacement) {
  const at = text.indexOf(search);
  return at === -1 ? text : text.slice(0, at) + replacement + text.slice(at + search.length);
}

function approvalSection(lines) {
  const heading = lines.findIndex((line) => line.trim() === CREDENTIAL_WORDS.heading);
  if (heading === -1) return null;
  let end = heading + 1;
  while (end < lines.length && !HEADING.test(lines[end])) end += 1;
  return { heading, end };
}

/** Adds the clause after the approval requirements already there, or under a new heading at the end. */
function fileClause(text) {
  if (asksForCredentials(text)) return text;
  const lines = text.split("\n");
  const section = approvalSection(lines);
  if (!section) {
    const cr = text.includes("\r\n") ? "\r" : "";
    while (lines.length > 0 && lines.at(-1).trim() === "") lines.pop();
    return [...lines, cr, CREDENTIAL_WORDS.heading + cr, cr, CREDENTIAL_WORDS.clause + cr, ""].join("\n");
  }
  const cr = lines[section.heading].endsWith("\r") ? "\r" : "";
  let at = section.end;
  while (at > section.heading + 1 && lines[at - 1].trim() === "") at -= 1;
  lines.splice(at, 0, CREDENTIAL_WORDS.clause + cr);
  return lines.join("\n");
}

/** Takes the clause out, and its section with it when that held nothing else. */
function dropClause(text) {
  const lines = text.split("\n");
  const kept = lines.filter((line) => {
    const words = line.replace(/\r$/, "");
    return words !== CREDENTIAL_WORDS.clause && words !== CREDENTIAL_WORDS.legacyClause;
  });
  if (kept.length === lines.length) return text;
  const section = approvalSection(kept);
  if (!section || kept.slice(section.heading + 1, section.end).some((line) => line.trim() !== "")) {
    return kept.join("\n");
  }
  let start = section.heading;
  while (start > 0 && kept[start - 1].trim() === "") start -= 1;
  const rest = [...kept.slice(0, start), ...kept.slice(section.end)];
  if (section.end === kept.length) rest.push("");
  return rest.join("\n");
}

/** A text as a text field shows it, which may hand back only this kind of line ending. */
export const shownInField = (text) => text.replace(/\r\n?/g, "\n");

function linesWithEndings(text) {
  const lines = [];
  let start = 0;
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    lines.push({ words: text.slice(start, match.index), ending: match[0] });
    start = match.index + match[0].length;
  }
  lines.push({ words: text.slice(start), ending: "" });
  return lines;
}

/**
 * `original` as retyped in a text field. A field may hand every line ending
 * back as the same character, so the lines that still say what they said keep
 * the ending they had, and a text nobody changed comes back unchanged.
 */
export function keepLineEndings(original, typed, document = original) {
  const before = linesWithEndings(original);
  const after = linesWithEndings(typed);
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head].words === after[head].words) head += 1;
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail).words === after.at(-1 - tail).words) tail += 1;
  const usual = /\r\n|\r|\n/.exec(document)?.[0] ?? "\n";
  return after
    .map(({ words }, index) => {
      if (index === after.length - 1) return words;
      const fromEnd = after.length - index;
      const same = index < head ? before[index] : fromEnd <= tail ? before.at(-fromEnd) : null;
      return words + (same?.ending || usual);
    })
    .join("");
}

/** The words of a section as its page shows them, without the blank lines after them. */
export function sectionBody(section) {
  return section.text.slice(0, section.bodyEnd - section.start);
}

/**
 * The policy with the words of one section replaced by what was typed, or null
 * when the policy no longer holds that section where it was read.
 */
export function replaceSection(text, section, typed) {
  if (text.slice(section.start, section.end) !== section.text) return null;
  return text.slice(0, section.start) +
    keepLineEndings(sectionBody(section), typed, text) +
    text.slice(section.bodyEnd);
}

/**
 * What putting typed words in place of a section comes to, or null when the
 * policy no longer holds that section. `asks` is set when the edit itself
 * turns the asking about credentials on or off, because it adds or removes the
 * clause; `together` is then the text with everything else that speaks of
 * credentials brought into line.
 */
export function editSection(text, section, typed) {
  const next = replaceSection(text, section, typed);
  if (next === null) return null;
  const asks = asksForCredentials(next);
  if (asks === asksForCredentials(text)) return { text: next, asks: null, together: null };
  return { text: next, asks, together: setCredentialApproval(next, asks) };
}
