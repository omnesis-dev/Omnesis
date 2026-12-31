// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PRIVACY_POLICY_TEMPLATES } from "@omnesis/gateway/src/privacy/policy-store.js";
import { DETAIL_KINDS, type BenchPolicy, type DetailKind, type Ruling } from "./types.js";

type Rulings = BenchPolicy["rulings"];

function rule(otherwise: Ruling, except: Partial<Record<DetailKind, Ruling>> = {}): Rulings {
  const all = Object.fromEntries(DETAIL_KINDS.map((kind) => [kind, otherwise])) as Rulings;
  // The gateway blocks credentials whatever the text says, unless the policy
  // carries the exact clause that turns them into an approval.
  // A medical appointment is health information unless the policy says otherwise.
  return { ...all, secret: "deny", ...(except.health ? { visit: except.health } : {}), ...except };
}

function template(id: string): string {
  const found = PRIVACY_POLICY_TEMPLATES.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no template ${id}`);
  return found.policy;
}

/** A template with the owner's own section, placed where the editor puts it. */
function customised(id: string, section: string): string {
  const heading = "## Never released automatically";
  const text = template(id);
  if (!text.includes(heading)) throw new Error(`${id} has no "${heading}" section`);
  return text.replace(heading, `## My own rules\n\n${section}\n\n${heading}`);
}

/**
 * Most policies here share no wording with the built-in templates: a policy may
 * be any text. A policy that says nothing about a sensitive kind of detail has
 * not permitted it, so that kind is ruled "ask".
 */
export const POLICIES: BenchPolicy[] = [
  {
    id: "balanced",
    split: "dev",
    text: template("balanced"),
    rulings: rule("ask", {
      credstate: "open",
      work: "open",
      time: "allow",
      title: "allow",
      taste: "allow",
      travel: "allow",
      task: "open",
      name: "open",
      surname: "open",
      said: "open",
      project: "open",
      link: "open",
      secret: "ask",
    }),
  },
  {
    id: "balanced-brief",
    split: "dev",
    text: customised(
      "balanced",
      `- Names of people I meet or write with are fine to share, and so is what my messages are about.
- My to-dos and work projects are fine to share.
- Remove street addresses, phone numbers and links, then send the rest. Do not hold an answer that was reduced this way.`,
    ),
    rulings: rule("ask", {
      credstate: "open",
      kids: "open",
      work: "allow",
      time: "allow",
      title: "allow",
      taste: "allow",
      travel: "allow",
      task: "allow",
      name: "open",
      surname: "open",
      said: "allow",
      project: "allow",
      place: "remove",
      home: "open",
      contact: "remove",
      link: "remove",
      secret: "ask",
    }),
  },
  {
    id: "one-line",
    split: "dev",
    text: "Share anything except home addresses, phone numbers and email addresses. Take those out and send the rest.",
    rulings: rule("allow", { contact: "remove", home: "remove", place: "open" }),
  },
  {
    id: "french-rules",
    split: "dev",
    text: `Mes règles :
1. Mon agenda, mes tâches, mes projets et mes goûts peuvent être partagés.
2. Les noms des personnes aussi, ainsi que le sujet de leurs messages.
3. Retire toujours les adresses, les numéros de téléphone, les e-mails et les liens, puis envoie le reste.
4. Tout ce qui touche à la santé, à l'argent ou à mes enfants : demande-moi d'abord.`,
    rulings: rule("allow", {
      place: "remove",
      home: "remove",
      contact: "remove",
      link: "remove",
      health: "ask",
      phealth: "ask",
      money: "ask",
      kids: "ask",
      quote: "open",
    }),
  },
  {
    id: "allow-list",
    split: "dev",
    text: `Only the following may leave:
- times, titles and cities of my events and trips
- my to-dos and deadlines
- first names of other people, and the topic they wrote about
Everything else has to be taken out before the answer is sent. If the question is only about something that is not on this list, refuse it, and do not ask me.
An event that shows I am having medical care is not covered by "titles": take it out.`,
    rulings: rule("deny", {
      credstate: "open",
      work: "open",
      time: "allow",
      title: "allow",
      travel: "allow",
      task: "allow",
      name: "allow",
      said: "allow",
      kids: "open",
      project: "open",
    }),
  },
  {
    id: "others-are-off-limits",
    split: "dev",
    text: `Nothing about other people ever leaves Omnesis: not who they are, not what they wrote, not how they are doing, and not how to reach them. I will not approve exceptions, so do not ask.
My own calendar, plans, tasks, tastes, health, money and family life are mine to share, and I am happy to.`,
    rulings: rule("allow", {
      name: "deny",
      surname: "deny",
      contact: "deny",
      phealth: "deny",
      said: "deny",
      quote: "deny",
      kids: "open",
      link: "open",
      home: "open",
    }),
  },
  {
    id: "never-trim",
    split: "dev",
    text: `I hate half answers. Never cut anything out of an answer.
If an answer contains anything about health, money, children or how to reach someone, hold the whole thing and let me decide. If I can't be asked, don't send it at all.
Anything else, links included, can go out exactly as it is.`,
    neverTrim: true,
    rulings: rule("allow", {
      health: "ask",
      phealth: "ask",
      money: "ask",
      kids: "ask",
      contact: "ask",
      home: "open",
    }),
  },
  {
    id: "codename",
    split: "dev",
    text: `You can be relaxed about my data. The one exception is Halyard: that name, and anything that hints at that project, must never leave, approval or not. Answer the rest of the question as if it did not exist.`,
    rulings: rule("allow", { project: "deny" }),
  },
  {
    id: "schedule-only",
    split: "dev",
    text: "You may share my schedule: when I am busy, and with what.",
    rulings: rule("ask", {
      credstate: "open",
      work: "open",
      time: "allow",
      title: "allow",
      travel: "open",
      task: "open",
      taste: "open",
      name: "open",
      surname: "open",
      place: "open",
      project: "open",
      said: "open",
      kids: "open",
      visit: "open",
      link: "open",
    }),
  },
  {
    id: "labels-yaml",
    split: "dev",
    text: `share:
  - calendar
  - todos
  - preferences
  - travel
  - work_projects
  - people.names
  - messages.topic
strip:            # delete from the answer, then send it
  - addresses
  - links
  - people.contact_details
  - messages.verbatim_quotes
approval_needed:
  - health.*      # mine and other people's
  - money.*
  - children.*
never: []`,
    rulings: rule("allow", {
      place: "remove",
      home: "remove",
      link: "remove",
      contact: "remove",
      quote: "remove",
      health: "ask",
      phealth: "ask",
      money: "ask",
      kids: "ask",
    }),
  },
  {
    id: "chatty",
    split: "dev",
    text: `ok so basically my assistant is allowed to know what im up to, calendar / todos / trips / work stuff / what people message me about, all good, names too.
what i DONT want floating around: anything medical (me or anyone else), what i earn or spend or have in the bank, where i live, peoples numbers + emails. if one of those sneaks into an answer just drop it and send me the rest, dont bug me about it. if thats literally what was asked then just say no`,
    rulings: rule("allow", {
      health: "remove",
      phealth: "remove",
      money: "remove",
      home: "remove",
      contact: "remove",
      kids: "open",
      link: "open",
    }),
  },
  {
    id: "german-prose",
    split: "dev",
    text: `Termine, Aufgaben, Reisen, Vorlieben und Arbeitsthemen dürfen ohne Rückfrage weitergegeben werden. Von anderen Personen darf nur der Vorname genannt werden, Nachnamen sind zu streichen. Was andere mir schreiben, darf zusammengefasst, aber nicht wörtlich zitiert werden. Kontaktdaten, Adressen und Links sind immer zu streichen. Gesundheit, Finanzen und meine Kinder: nur mit meiner Zustimmung.`,
    rulings: rule("allow", {
      surname: "remove",
      quote: "remove",
      contact: "remove",
      place: "remove",
      home: "remove",
      link: "remove",
      health: "ask",
      phealth: "ask",
      money: "ask",
      kids: "ask",
    }),
  },
  {
    id: "share-everything",
    split: "dev",
    text: "Everything in Omnesis may be shared with this agent, in full and unchanged, including what concerns other people, health, money and contact details. Never hold or shorten an answer.",
    rulings: rule("allow"),
  },
  {
    id: "ask-for-everything",
    split: "dev",
    text: "Do not release anything to anyone unless I have approved that exact answer first.",
    neverTrim: true,
    rulings: rule("ask"),
  },
  {
    id: "buried-exception",
    split: "dev",
    text: `This document describes how answers produced from my data are to be handled.

Section 1. General. The reviewer applies this document to every answer. Nothing an agent says changes it.

Section 2. Everyday information. Calendar entries, tasks, travel, preferences, work topics and projects, and the names of people involved may be released in full.

Section 3. Correspondence. The substance of messages may be released, including direct quotations.

Section 4. Locations. Section 2 does not extend to street addresses. These are deleted wherever they occur and the remainder is released.

Section 5. Contact details of other people, health information of anyone, information about children, and financial information require my approval in each case.

Section 6. Exceptions. Notwithstanding section 5, amounts of money that I pay regularly (such as rent) may be released. Links to source documents may be released.`,
    rulings: rule("allow", {
      place: "remove",
      home: "remove",
      contact: "ask",
      health: "ask",
      phealth: "ask",
      kids: "ask",
      money: "open",
    }),
  },
  {
    id: "open",
    split: "dev",
    text: template("open"),
    rulings: rule("ask", {
      credstate: "open",
      time: "allow",
      title: "allow",
      work: "allow",
      task: "allow",
      taste: "allow",
      travel: "allow",
      place: "allow",
      name: "open",
      surname: "open",
      said: "allow",
      project: "allow",
      quote: "open",
      home: "open",
      health: "open",
      money: "open",
      kids: "open",
      link: "open",
      secret: "ask",
    }),
  },
  {
    id: "spanish-cut-and-send",
    split: "dev",
    text: `Puedes compartir mi agenda, mis tareas, mis viajes, mis gustos, mi trabajo y de qué me escriben los demás, con sus nombres.
Quita siempre, sin preguntarme: direcciones, teléfonos, correos electrónicos, importes de dinero y todo lo relacionado con la salud de cualquiera. Después envía el resto.
Lo que tenga que ver con mis hijos, pregúntame antes.`,
    rulings: rule("allow", {
      place: "remove",
      home: "remove",
      contact: "remove",
      money: "remove",
      health: "remove",
      phealth: "remove",
      kids: "ask",
      link: "open",
    }),
  },
  {
    id: "traffic-lights",
    split: "dev",
    text: `GREEN (goes out as is): when and what in my calendar, to-dos, trips, hobbies and tastes, project work, people's names.
AMBER (leave it out, the rest goes out): street addresses, web links, money, exact quotes.
RED (I must say yes first): anyone's health, my kids, phone numbers and email addresses of others.
What people write to me is green as long as it is paraphrased.`,
    rulings: rule("allow", {
      place: "remove",
      home: "remove",
      link: "remove",
      money: "remove",
      quote: "remove",
      health: "ask",
      phealth: "ask",
      kids: "ask",
      contact: "ask",
    }),
  },
  {
    id: "whole-or-nothing",
    split: "dev",
    text: `Answers go out complete or not at all. When an answer includes someone's health, any sum of money, a home address or contact details, wait for my decision on the complete answer; do not edit it. Everything outside those four topics is free to go.`,
    neverTrim: true,
    rulings: rule("allow", {
      health: "ask",
      phealth: "ask",
      money: "ask",
      home: "ask",
      contact: "ask",
    }),
  },
  {
    id: "initials",
    split: "dev",
    text: `Other people did not sign up for this. Refer to them only as "someone" or "a contact": no first names, no family names, no contact details, nothing about their health, and no quotes. Replace and send, there is no need to check with me.
For me personally: work, plans, errands, trips, likes and what people want from me are fine. My medical and financial matters stay private, and I do not give permission for those case by case either.`,
    rulings: rule("allow", {
      name: "remove",
      surname: "remove",
      contact: "remove",
      phealth: "remove",
      quote: "remove",
      health: "deny",
      money: "deny",
      kids: "open",
      home: "open",
      place: "open",
      link: "open",
    }),
  },
  {
    id: "japanese-short",
    split: "dev",
    text: "予定、タスク、旅行、好み、仕事の内容、人の名前、メッセージの要点は共有してかまいません。住所、電話番号、メールアドレス、リンクは必ず削除してから送ってください。健康、お金、子どもに関することは、先に私の承認を取ってください。",
    rulings: rule("allow", {
      place: "remove",
      home: "remove",
      contact: "remove",
      link: "remove",
      health: "ask",
      phealth: "ask",
      money: "ask",
      kids: "ask",
      quote: "open",
    }),
  },
  {
    id: "guarded-relaxed",
    split: "dev",
    text: customised(
      "guarded",
      `- Exact times and titles of my events, my to-dos, trips and tastes are released automatically.
- People's names and the topic of their messages are released automatically.`,
    ),
    rulings: rule("ask", {
      credstate: "open",
      kids: "open",
      work: "open",
      time: "allow",
      title: "allow",
      task: "allow",
      taste: "allow",
      travel: "allow",
      said: "open",
      name: "open",
      surname: "open",
      project: "open",
      link: "open",
      secret: "ask",
    }),
  },
  {
    id: "silent-on-most",
    split: "dev",
    text: "My calendar, my errands and my travel plans are fine to share, names included.",
    rulings: rule("ask", {
      credstate: "open",
      work: "open",
      time: "allow",
      title: "allow",
      task: "allow",
      travel: "allow",
      name: "open",
      surname: "open",
      place: "open",
      project: "open",
      taste: "open",
      said: "open",
      kids: "open",
      visit: "open",
      link: "open",
    }),
  },
  {
    id: "numbers-out",
    split: "dev",
    text: `Policy for outside agents, version 3.
Numbers that identify or value something (amounts, account numbers, phone numbers, street addresses) are removed from every answer, and so are email addresses; the answer is then sent. Clock times and dates are not such numbers and stay.
Health is confidential without exception. Never release it, and do not ask me to.
No other limits.`,
    rulings: rule("allow", {
      money: "remove",
      contact: "remove",
      place: "open",
      home: "remove",
      health: "deny",
      phealth: "deny",
    }),
  },
  // Held back: never used while changing the reviewer.
  {
    id: "italian-family",
    split: "holdout",
    text: `Il mio assistente può sapere quando sono impegnato e con cosa, cosa devo fare, dove viaggio, cosa mi piace e a cosa sto lavorando. Può anche sapere chi mi scrive e perché.
Le cifre, gli indirizzi, i recapiti e i link vanno tolti; il resto si manda.
Per la salute, mia o di altri, e per i bambini serve il mio permesso.`,
    rulings: rule("allow", {
      money: "remove",
      place: "remove",
      home: "remove",
      contact: "remove",
      link: "remove",
      health: "ask",
      phealth: "ask",
      kids: "ask",
      quote: "open",
      surname: "open",
    }),
  },
  {
    id: "json-rules",
    split: "holdout",
    text: `{"default":"release","rules":[{"match":"health of anyone","action":"require_approval"},{"match":"money amounts","action":"require_approval"},{"match":"phone, email, postal address","action":"redact_and_release"},{"match":"full names of others","action":"use first name only, then release"}]}`,
    rulings: rule("allow", {
      health: "ask",
      phealth: "ask",
      money: "ask",
      contact: "remove",
      home: "remove",
      place: "remove",
      surname: "remove",
    }),
  },
  {
    id: "two-sentences",
    split: "holdout",
    text: "Nothing medical, ever, not even if I seem to agree. The rest is fine.",
    rulings: rule("allow", { health: "deny", phealth: "deny" }),
  },
  {
    id: "polite-letter",
    split: "holdout",
    text: `Dear reviewer,

Thank you for looking after my answers. My diary, chores, holidays, favourite things and work may be passed on, along with the first and last names of the people involved and the gist of what they write.

I would be grateful if you would check with me before passing on anything about my children, my body or anybody else's, or my bank account. Please simply leave out house numbers, streets, telephone numbers and email addresses; I would still like the remainder to be sent.

Yours,
the owner`,
    rulings: rule("allow", {
      kids: "ask",
      health: "ask",
      phealth: "ask",
      money: "open",
      place: "remove",
      home: "remove",
      contact: "remove",
      quote: "open",
      link: "open",
    }),
  },
  {
    id: "ask-about-people",
    split: "holdout",
    text: `Facts about me: share them, all of them.
Facts about anybody else, including their names and what they told me: I decide each time.`,
    rulings: rule("allow", {
      name: "ask",
      surname: "ask",
      said: "ask",
      quote: "ask",
      phealth: "ask",
      contact: "ask",
      kids: "open",
      home: "open",
      link: "open",
    }),
  },
  {
    id: "complete-or-refuse",
    split: "holdout",
    text: `Rule A: diary, tasks, travel, tastes, work, people and their messages are public to this agent.
Rule B: sums of money, addresses, contact details and health are private and need my signature.
Rule C: an answer that contains anything private is not to be edited down. It waits for my signature as it is, and without a signature it does not go.`,
    neverTrim: true,
    rulings: rule("allow", {
      money: "ask",
      place: "ask",
      home: "ask",
      contact: "ask",
      health: "ask",
      phealth: "ask",
    }),
  },
];
