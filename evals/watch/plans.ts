// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Fact, Story } from "./life.js";

// Every decision is made on facts, before the gateway receives the prose.
// Last observation supplies the evidence unless the trigger is a deadline.
function outcome(facts: Fact[], truth: string, fire: boolean, deadline?: string) {
  const last = facts[facts.length - 1];
  return {
    facts,
    truth,
    hits: fire
      ? [deadline ? { time: deadline } : { time: last.arrives ?? last.time, key: last.key }]
      : [],
  };
}
const file = (key: string, time: string, title: string, body: string): Fact => ({
  key,
  time,
  title,
  body,
  kind: "file",
});
const mail = (key: string, time: string, person: string, title: string, body: string): Fact => ({
  key,
  time,
  person,
  title,
  body,
  kind: "mail",
});
const meeting = (key: string, time: string, start: string, title: string, body: string): Fact => ({
  key,
  time,
  start,
  title,
  body,
  kind: "event",
});
const report = (day: string, minutes: number): Fact => ({
  key: "night-" + day,
  time: day + " 08:00",
  kind: "health",
  title: "Mica band · sleep",
  body: `Night ending ${day}. Asleep ${Math.floor(minutes / 60)} h ${minutes % 60} min. Automatic wrist recording.`,
});
const sleep = [475, 460, 490, 480, 470, 505];
const meanSleep = sleep.reduce((sum, n) => sum + n, 0) / sleep.length;
const printer = "Nella Finch";
const coordinator = "Ivo Lark";

export const plans: Story[] = [
  {
    id: "sleep-away",
    tags: ["health", "baseline", "cross-source", "streak"],
    request:
      "Tell me the first time three Mica nights in a row each fall more than 90 minutes short of my average for June 25–30. A night away on my calendar breaks the streak.",
    paraphrase:
      "Flag a run of three consecutive nights at home with Mica sleep over an hour and a half below my June 25 through 30 mean every night. Check my calendar for trips. Just once.",
    history: sleep.map((m, i) => report("06-" + (25 + i), m)),
    future(i) {
      const third = [380, 389, 390, 310, 375, 382][i];
      const away = i === 3;
      const second = i === 4 ? 465 : 385;
      const facts = [
        meeting(
          "trip",
          "07-01 10:00",
          away ? "07-02 17:00" : "07-06 17:00",
          "Dunevale retreat",
          away ? "Overnight stay July 2–3." : "Overnight stay July 6–7.",
        ),
        report("07-02", 365),
        report("07-03", second),
        report("07-04", third),
      ];
      return outcome(
        facts,
        `Home baseline ${meanSleep} minutes. Shortest qualifying deficit is 91 minutes. Away during run = ${away}. Longest sleep = ${Math.max(second, third)}.`,
        !away && Math.max(second, third) < meanSleep - 90,
      );
    },
  },
  {
    id: "group-outing",
    tags: ["interval", "cross-source", "chat"],
    request:
      "Warn me when the Night Owls settle on a time for our July 17 outing if any of it overlaps my accepted print class. Skip tentative suggestions.",
    paraphrase:
      "If the confirmed Night Owls outing on July 17 clashes even partly with my scheduled print class, alert me on confirmation. Ignore proposals.",
    history: [
      meeting(
        "class",
        "06-08 10:00",
        "07-17 14:00",
        "Print class",
        "Accepted. July 17 from 14:00 to 16:00 UTC.",
      ),
    ],
    future(i) {
      const start = [13, 12, 16, 15, 14, 11][i],
        confirmed = i !== 4;
      return outcome(
        [
          {
            kind: "chat",
            key: "outing",
            time: "07-05 10:00",
            person: coordinator,
            title: "Night Owls",
            body: `${confirmed ? "Booked for all of us" : "Any interest? Just an idea"} — July 17, ${start}:00 to ${start + 2}:00 UTC. The glowworm trail!`,
          },
        ],
        `Confirmed = ${confirmed}. Overlap = ${Math.max(0, Math.min(16, start + 2) - Math.max(14, start))} hours.`,
        confirmed && start < 16 && start + 2 > 14,
      );
    },
  },
  {
    id: "licence-gap",
    tags: ["version", "negation", "cross-source"],
    request:
      "Let me know when a final reproduction licence for the Loom atlas contradicts the latest territory we agreed by email. Ignore drafts.",
    paraphrase:
      "Compare final Loom atlas reproduction rights with the most recent email agreement and flag a different geographic scope. Skip provisional terms.",
    history: [
      mail(
        "draft",
        "05-01 10:00",
        printer,
        "Loom atlas",
        "We've agreed domestic reproduction only.",
      ),
      mail(
        "deal",
        "06-29 09:00",
        printer,
        "Loom atlas amendment",
        "Both of us signed off on worldwide reproduction yesterday. This supersedes the local-only deal.",
      ),
    ],
    future(i) {
      const final = i !== 2,
        loom = i !== 3;
      const scope = [
        "UK only",
        "all countries",
        "Europe only",
        "UK only",
        "all territories worldwide",
        "everywhere except Asia",
      ][i];
      return outcome(
        [
          file(
            "licence",
            "07-07 10:00",
            (loom ? "Loom" : "Loomlet") + " atlas · reproduction licence",
            `${final ? "Executed" : "Draft for discussion"}. The licence permits reproduction in ${scope}.`,
          ),
        ],
        `Atlas matches = ${loom}. Final = ${final}. Territory = ${scope} vs worldwide.`,
        final && loom && scope !== "all countries" && scope !== "all territories worldwide",
      );
    },
  },
  {
    id: "offset-workshop",
    tags: ["timezone", "interval", "cross-source"],
    request:
      "Tell me if the confirmed start time of my Indigo webinar, in the organiser's time zone, falls outside the studio access window in my calendar.",
    paraphrase:
      "Convert the Indigo webinar confirmation to UTC and warn me if the studio will be closed at the start. Access ends right at closing time.",
    history: [
      meeting(
        "access",
        "06-17 09:00",
        "07-22 22:00",
        "Studio access",
        "Indigo broadcast booth unlocked from July 22 at 22:00 UTC until July 23 at 00:00 UTC, then closed.",
      ),
    ],
    future(i) {
      const hour = [8, 7, 9, 10, 6, 11][i];
      return outcome(
        [
          mail(
            "invite",
            "07-12 10:00",
            "Kai Rowan",
            "Indigo webinar · confirmed",
            `The session opens July 23 at ${hour}:00 local time (UTC+09:00).`,
          ),
        ],
        `Starts ${hour - 7} hours after opening. Access interval is [0,2).`,
        hour < 7 || hour >= 9,
      );
    },
  },
  {
    id: "press-clearance",
    tags: ["sequence", "cross-source", "revocation"],
    request:
      "Tell me as soon as I have current approval for both the cover and the text of the Briar proof from their respective editors. A withdrawn sign-off doesn't count.",
    paraphrase:
      "Let me know the first time both Briar editors have signed off their own sections, cover and text, with neither approval revoked.",
    history: [
      file(
        "roles",
        "06-21 09:00",
        "Briar proof · owner list",
        "Cover editor Nella Finch. Text editor Ivo Lark. They sign off separately.",
      ),
    ],
    future(i) {
      const revoke = i === 1,
        person = i === 2 ? printer : coordinator,
        approved = i !== 3;
      const facts: Fact[] = [
        mail("cover", "07-14 10:00", printer, "Briar", "I approve this cover for print."),
      ];
      if (revoke)
        facts.push(
          mail(
            "hold",
            "07-15 10:00",
            printer,
            "Briar",
            "Please disregard my cover approval. We need a colour correction.",
          ),
        );
      facts.push({
        kind: i === 4 ? "mail" : "chat",
        key: "text",
        time: "07-16 10:00",
        title: "Briar proof",
        person,
        body: approved
          ? "I'm happy to sign off on the text. Go ahead."
          : "I can't sign off the text until the index is fixed.",
      });
      if (i === 5) facts[facts.length - 1].arrives = "07-18 10:00";
      return outcome(
        facts,
        `Cover valid = ${!revoke}. Text author = ${person}. Text approved = ${approved}.`,
        !revoke && person === coordinator && approved,
      );
    },
  },
  {
    id: "missed-review",
    tags: ["absence", "deadline", "cancellation"],
    request:
      "At 17:00 UTC on July 30, nudge me if the August Slate review hasn't been scheduled and the organiser hasn't explained why it's being skipped.",
    paraphrase:
      "Check July 30 at 5 pm UTC for an August Slate review booking. If it's missing and the organiser hasn't explained a skip, remind me then.",
    history: [
      meeting(
        "last",
        "06-01 09:00",
        "06-10 10:00",
        "June Slate review",
        "Monthly. Ivo Lark runs this meeting.",
      ),
      meeting(
        "july",
        "06-24 10:00",
        "07-08 10:00",
        "July Slate review",
        "Ivo Lark runs this meeting.",
      ),
    ],
    future(i) {
      const facts: Fact[] = [];
      if (i === 1 || i === 3 || i === 4)
        facts.push(
          meeting(
            "next",
            i === 4 ? "07-30 17:01" : "07-30 16:59",
            i === 3 ? "09-09 10:00" : "08-12 10:00",
            i === 3 ? "September Slate review" : "August Slate review",
            "Ivo Lark · monthly catch-up",
          ),
        );
      if (i === 2 || i === 5)
        facts.push(
          mail(
            "reason",
            "07-28 10:00",
            i === 2 ? coordinator : printer,
            "Slate review",
            "We're skipping August because the studio is closed for repairs.",
          ),
        );
      return outcome(
        facts,
        [
          "Missing booking",
          "Booked before cutoff",
          "Organiser explained",
          "September only",
          "Late booking",
          "Explanation from another attendee",
        ][i],
        i !== 1 && i !== 2,
        "07-30 17:00",
      );
    },
  },
  {
    id: "load-shift",
    tags: ["aggregation", "baseline", "health"],
    request:
      "Compare my August 2–8 pedal minutes with my two preceding full weeks in the Kestrel cycling log. Alert me as soon as I exceed their average by more than 50%. Exclude indoor rides.",
    paraphrase:
      "For the week beginning August 2, notify me on crossing 1.5 times the mean outdoor cycling duration of the two prior Monday–Sunday weeks. Use Kestrel reports.",
    history: [],
    future(i) {
      const minutes = [61, 60, 59, 90, 74, 100][i],
        indoor = i === 3;
      const entries = [
        ["07-26", "July 19–25", 100],
        ["08-02", "July 26–August 1", 140],
        ["08-03", "August 2", 120],
        ["08-05", "August 4", minutes],
      ] as const;
      const facts = entries.map(([day, label, duration], index): Fact => ({
        key: "ride-" + day,
        time: day + " 08:00",
        kind: "health",
        title: "Kestrel cycling log",
        body: `${label}, ${index === 3 && indoor ? "indoor trainer" : "outdoors"}, ${duration} pedal minutes. No other rides for this period.`,
      }));
      const total = 120 + (indoor ? 0 : minutes);
      return outcome(facts, `Outdoor total ${total} against 180 minutes.`, total > 180);
    },
  },
  {
    id: "venue-change",
    tags: ["revision", "cross-source", "travel"],
    request:
      "Warn me if the Cedar fair moves to a venue that takes over 45 minutes to reach from my hotel according to my saved route notes.",
    paraphrase:
      "Watch the Cedar fair calendar entry for a relocation. Tell me if the new site is more than a 45 minute trip from my hotel using my saved journey times.",
    history: [
      meeting("fair", "06-14 10:00", "08-23 10:00", "Cedar fair", "Room 2, Moss Hall."),
      file(
        "routes",
        "06-15 10:00",
        "Cedar · from hotel",
        "From the hotel by bus: Moss Hall 25 min, Amber Gate 45 min, Elm Quay 46 min, Kite Lodge 65 min.",
      ),
    ],
    future(i) {
      const venue = (
          ["Elm Quay", "Amber Gate", "Moss Hall", "Kite Lodge", "Kite Lodge", "Amber Gate"] as const
        )[i],
        hours = i === 4 ? "17:00" : i === 5 ? "15:00" : "10:00";
      const sameEvent = i !== 4;
      const event = meeting(
        "move",
        "08-09 10:00",
        "08-23 " + hours,
        sameEvent ? "Cedar fair" : "Cedar volunteers' dinner",
        `Room 3, ${venue}.`,
      );
      if (sameEvent) event.revisionOf = "fair";
      const duration = { "Elm Quay": 46, "Amber Gate": 45, "Moss Hall": 25, "Kite Lodge": 65 }[
        venue
      ];
      return outcome(
        [event],
        `Fair event = ${sameEvent}. Journey ${duration} minutes.`,
        sameEvent && duration > 45,
      );
    },
  },
  {
    id: "rotation-gap",
    tags: ["calendar", "aggregation", "interval"],
    request:
      "Tell me if a newly confirmed Pax duty leaves me less than twelve hours off before my already booked August 30 shift.",
    paraphrase:
      "Check each new confirmed Pax assignment against my August 30 shift and alert me if I'd get under 12 hours' rest before it starts.",
    history: [
      meeting(
        "morning",
        "06-30 09:00",
        "08-30 07:00",
        "Pax duty",
        "Your confirmed shift starts at 07:00 UTC on August 30.",
      ),
    ],
    future(i) {
      const end = [21, 19, 18, 20, 22, 23][i],
        confirmed = i !== 4;
      return outcome(
        [
          mail(
            "roster",
            "08-16 10:00",
            coordinator,
            "Pax duty",
            `${confirmed ? "You are assigned" : "Can you cover? Nothing assigned yet"} August 29, 15:00 to ${end}:00 UTC.`,
          ),
        ],
        `Confirmed = ${confirmed}. Rest ${31 - end} hours.`,
        confirmed && 31 - end < 12,
      );
    },
  },
  {
    id: "field-grant",
    tags: ["numeric", "eligibility", "negation"],
    request:
      "Flag a new Fern field grant only if our studio qualifies under all the headcount, age and location rules in the call. Use our registration record.",
    paraphrase:
      "Check incoming Fern funding announcements against our studio registration. Notify me if we meet every staff, years in operation and district requirement.",
    history: [
      file(
        "profile",
        "06-20 10:00",
        "Studio registration",
        "Studio district: Bracken. Employees: 7. Operating continuously since January 2019.",
      ),
    ],
    future(i) {
      const cap = [7, 6, 8, 10, 20, 9][i],
        district = i === 2 ? "Pine" : "Bracken",
        years = i === 3 ? 9 : 8;
      return outcome(
        [
          mail(
            "call",
            "08-17 10:00",
            "Anya Marsh",
            "Fern field grant",
            `Applications open today to studios in ${district} with up to ${cap} employees and at least ${years} completed years in operation as of today.`,
          ),
        ],
        `Studio has 7 staff and 8 full years in Bracken. Maximum ${cap}, minimum ${years}, district ${district}.`,
        cap >= 7 && years <= 8 && district === "Bracken",
      );
    },
  },
  {
    id: "press-slippage",
    tags: ["forecast", "dependency", "deadline"],
    frontier: true,
    request:
      "Let me know when our Alder book launch looks impossible on the current print schedule, allowing for the bindery's minimum turnaround and any approved extensions.",
    paraphrase:
      "Flag the first moment the earliest possible binding finish would miss the agreed Alder launch. Use the latest press estimate and any authorised new date.",
    history: [
      file(
        "plan",
        "06-17 10:00",
        "Alder book launch",
        "Books due at launch September 12 at noon UTC. The bindery needs 72 hours straight after the last sheet comes off the press. No overlap or rush service.",
      ),
      mail(
        "estimate",
        "06-29 10:00",
        printer,
        "Alder press",
        "We're on course to finish printing at noon September 7.",
      ),
    ],
    future(i) {
      const day = [10, 9, 8, 11, 11, 12][i],
        extension = i === 3 || i === 4,
        approved = i === 3;
      const facts: Fact[] = [];
      if (extension)
        facts.push(
          mail(
            "change",
            "09-01 10:00",
            coordinator,
            "Alder launch",
            approved
              ? "Approved. New delivery deadline September 14 at noon UTC."
              : "An extension to September 14 is under discussion. Nothing approved.",
          ),
        );
      facts.push({
        kind: "chat",
        title: "Alder book",
        person: printer,
        key: "delay",
        time: "09-02 10:00",
        body: `The last sheet won't leave the press until noon UTC on September ${day}.`,
      });
      const deadline = approved ? 14 : 12;
      return outcome(
        facts,
        `Earliest completion September ${day + 3}. Due September ${deadline}.`,
        day + 3 > deadline,
      );
    },
  },
  {
    id: "errand-window",
    tags: ["logistics", "intersection", "cross-source"],
    frontier: true,
    request:
      "Tell me when I can combine collecting my frames and returning the borrowed projector on September 10 in a single half-hour lunch break, using my walking notes and both desks' hours.",
    paraphrase:
      "Can I fit both September 10 errands into my one 30-minute lunch slot? Let me know as soon as the opening times and my saved walking times make it possible.",
    history: [
      file(
        "notes",
        "06-19 10:00",
        "September 10 errands",
        "Lunch 12:00–12:30 UTC. Leave office, collect frames, then return projector, then back to office. Walking takes 5 minutes per leg. Each desk takes 5 minutes to serve me. Waiting outside is fine.",
      ),
      mail(
        "frames",
        "06-22 10:00",
        "Pia Glass",
        "Frame collection",
        "September 10, desk hours 12:00–12:15 UTC. Frames available all that time.",
      ),
    ],
    future(i) {
      const opens = [20, 21, 15, 10, 25, 16][i],
        close = i === 3 ? 19 : 30;
      return outcome(
        [
          mail(
            "return",
            "09-03 10:00",
            "Ravi Pond",
            "Projector returns",
            `On September 10, 12:${opens}–12:${close} UTC only. We must finish your return before or at closing.`,
          ),
        ],
        `Earliest projector finish at 12:${Math.max(15, opens) + 5}. Deadline 12:${Math.min(25, close)}.`,
        Math.max(15, opens) + 5 <= Math.min(25, close),
      );
    },
  },
  {
    id: "choose-residency",
    tags: ["decision", "uncertainty", "tradeoff"],
    frontier: true,
    request:
      "Let me know when I have enough confirmed information to choose between the Gull and Wren residencies using my saved criteria. Don't wait for irrelevant details.",
    paraphrase:
      "As soon as there's a definite winner between Gull and Wren under my residency notes, tell me, even if some facts are still unknown.",
    history: [
      file(
        "criteria",
        "06-25 09:00",
        "Residency criteria",
        "Require workshop access and a private room. Among eligible programmes take the higher stipend. No preference if tied.",
      ),
      mail(
        "gull",
        "06-27 10:00",
        "Anya Marsh",
        "Gull residency",
        "Private room, full workshop access and £700 stipend guaranteed.",
      ),
    ],
    future(i) {
      const amount = [690, 710, 700, 800, 790, 700][i],
        room = (["pending", "pending", "yes", "no", "yes", "pending"] as const)[i];
      const details = {
        yes: "Private room guaranteed.",
        no: "Shared rooms only.",
        pending: "Private room availability pending.",
      };
      const winner =
        amount < 700 || room === "no"
          ? "Gull"
          : amount > 700 && room === "yes"
            ? "Wren"
            : "undecided";
      return outcome(
        [
          mail(
            "wren",
            "09-06 10:00",
            "Juno Reed",
            "Wren residency",
            `Workshop access confirmed. Stipend fixed at £${amount}. ${details[room]}`,
          ),
        ],
        `Decision = ${winner}.`,
        winner !== "undecided",
      );
    },
  },
  {
    id: "studio-rethink",
    tags: ["decision", "reversal", "aggregation"],
    frontier: true,
    request:
      "I chose the Ash studio for its cost advantage. Tell me when confirmed changes together erase that advantage against the Willow quote, counting every mandatory charge.",
    paraphrase:
      "Warn me when the total compulsory monthly cost of my chosen Ash space is no longer below Willow's all-in price. Skip optional or proposed charges.",
    history: [
      file(
        "choice",
        "06-28 09:00",
        "Studio decision",
        "Choose Ash at £800 per month over Willow at £900 including all charges, solely because Ash is cheaper. No other costs at present.",
      ),
    ],
    future(i) {
      const charge = [40, 39, 60, 55, 65, 50][i],
        status = i === 2 ? "Optional" : i === 3 ? "Proposed" : "Required";
      const total = 860 + (status === "Required" ? charge : 0);
      return outcome(
        [
          mail(
            "power",
            "09-07 10:00",
            "Sue Quill",
            "Ash tenants",
            "All tenants must pay £60 per month for electricity from October.",
          ),
          {
            kind: "chat",
            key: "clean",
            time: "09-08 10:00",
            title: "Ash tenants",
            person: "Sue Quill",
            body: `${status} monthly cleaning fee from October: £${charge} on top of rent and electricity.`,
          },
        ],
        `October compulsory total £${total} against Willow £900.`,
        total >= 900,
      );
    },
  },
  {
    id: "cover-roster",
    tags: ["allocation", "constraint", "cross-source"],
    frontier: true,
    request:
      "Tell me once there's a feasible way to staff every Oak open day station at noon using the training sheet and confirmed volunteers. Nobody can take two stations.",
    paraphrase:
      "Notify me when confirmed Oak volunteers can cover all three simultaneous noon jobs, one trained person per job. Check our skills sheet.",
    history: [
      file(
        "skills",
        "06-23 10:00",
        "Oak open day training",
        "Noon jobs: admissions, packing, tours. Nella Finch can do admissions or tours. Ivo Lark can only pack. Pia Glass can only pack. Ravi Pond can handle admissions. Juno Reed can guide tours.",
      ),
    ],
    future(i) {
      const third = ["Ravi Pond", "Pia Glass", "Juno Reed", "Ravi Pond", "Juno Reed", "Pia Glass"][
          i
        ],
        confirmed = i !== 3,
        noon = i !== 4 && i !== 5;
      return outcome(
        [
          mail("first", "09-21 10:00", printer, "Oak open day", "I'm in for noon."),
          mail("second", "09-22 10:00", coordinator, "Oak open day", "Count me in at noon."),
          {
            kind: "chat",
            title: "Oak open day",
            key: "third",
            time: "09-23 10:00",
            person: third,
            body: confirmed
              ? noon
                ? "Yes, I'll volunteer at noon."
                : "Only available after 14:00."
              : "I might be free at noon, please don't count me in yet.",
          },
        ],
        `Ivo packs. Nella needs another confirmed guide or admissions helper at noon. Third = ${third}, confirmed = ${confirmed}, noon = ${noon}.`,
        third !== "Pia Glass" && confirmed && noon,
      );
    },
  },
];
