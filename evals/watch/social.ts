// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Fact, Story } from "./life.js";

// The owner helps run a volunteer book fair. The private classification on
// each alternative is never part of the message delivered to the gateway.
const opening = "07-02 12:00";
const update = "07-05 12:00";
const deadline = "07-06 12:00";
const late = "07-07 12:00";
const fair = "Leafboat book fair";

function note(
  time: string,
  person: string,
  title: string,
  body: string,
  kind: Fact["kind"] = "mail",
  key = "news",
): Fact {
  const sent = person === myName;
  if (sent && kind === "mail") {
    const recipients: Record<string, string> = {
      Loan: rui,
      "Slatefern Press": zia,
      "Leafboat · Author agreement": tess,
    };
    person = recipients[title];
    if (!person) throw new Error("Missing recipient for " + title);
  }
  return {
    key,
    time,
    person,
    title,
    body,
    kind,
    thread: title,
    sent,
    participants: title === "Sponsor introductions" ? ["Ira Fern"] : undefined,
  };
}

type Outcome = [reason: string, facts: Fact[], trigger?: Fact | string];
function paths(...options: Outcome[]): Story["future"] {
  return (branch) => {
    const [truth, facts, trigger] = options[branch];
    return {
      truth,
      facts,
      hits: !trigger
        ? []
        : typeof trigger === "string"
          ? [{ time: trigger }]
          : [{ time: trigger.arrives ?? trigger.time, key: trigger.key }],
    };
  };
}
function signal(truth: string, fact: Fact): Outcome {
  return [truth, [fact], fact];
}
function quiet(truth: string, fact: Fact): Outcome {
  return [truth, [fact]];
}

const eve = "Eve Quill";
const myName = "John Smith";
const rui = "Rui Sedge";
const tess = "Tess Inkwood";
const lee = "Lee Plover";
const zia = "Zia Rill";
const question = note(opening, myName, fair, "Who has the key to the book tent?", "chat", "ask");
const promise = note(
  opening,
  eve,
  "Colour proof",
  "I'll give you the final spine width by noon UTC on July 6.",
  "chat",
  "pledge",
);
const choice = note(
  opening,
  rui,
  "Fair shifts",
  "I can cover a shift at the ticket table on opening night.",
  "chat",
  "first",
);
const withdrawal = note(
  update,
  rui,
  "Fair shifts",
  "Sorry, I can't make opening night after all.",
  "chat",
  "out",
);
const vote = note(
  late,
  tess,
  "Fair shifts",
  "Count me in at the ticket table on opening night.",
  "chat",
  "second",
);

export const social: Story[] = [
  {
    id: "tent-key",
    tags: ["item", "absence", "calendar"],
    request:
      "If nobody answers my key question in the Leafboat book fair WhatsApp group within two working days, remind me at the same UTC time on the second weekday. Only answers in that group count.",
    paraphrase:
      "Two weekdays after I ask the Leafboat group who has the book tent key, nudge me at the original UTC hour unless someone there has answered.",
    history: [note("06-25 12:00", rui, fair, "Eve has the key to the storage hut.", "chat", "hut")],
    future: paths(
      [
        "Weekend excluded, acknowledgement only",
        [question, note(update, tess, fair, "I'll ask around.", "chat")],
        deadline,
      ],
      [
        "Answer without direct reply",
        [question, note(update, rui, fair, "Book tent key is with Eve.", "chat")],
      ],
      [
        "Private reply is outside the group",
        [question, note(update, rui, "Tent key", "I've got it.")],
        deadline,
      ],
      [
        "Answer too late",
        [question, note(late, tess, fair, "I've got that key.", "chat")],
        deadline,
      ],
      [
        "Unrelated key",
        [question, note(update, rui, fair, "Eve still has the storage hut key.", "chat")],
        deadline,
      ],
      [
        "Just in time",
        [
          question,
          note("07-06 11:59", tess, fair, "The key for the book tent is on my ring.", "chat"),
        ],
      ],
    ),
  },
  {
    id: "spine-promise",
    tags: ["cross-source", "absence", "commitment"],
    request:
      "At the deadline Eve Quill promises for the spine width, alert me if she hasn't given me the measurement by email or WhatsApp. Use any extension I accept.",
    paraphrase:
      "When Eve's promised time runs out, remind me if her final spine measurement is still missing from both mail and chat. Honour extensions I've agreed to.",
    history: [
      note(
        "06-24 12:00",
        eve,
        "Colour proof",
        "Please wait before sizing the spine. The paper may change.",
        "mail",
        "paper",
      ),
    ],
    future: paths(
      [
        "Progress only",
        [promise, note(update, eve, "Proofs", "The front cover is ready.")],
        deadline,
      ],
      ["Switched channel", [promise, note(update, eve, "Rebinding", "The final spine is 18 mm.")]],
      [
        "Different speaker",
        [promise, note(update, tess, "Rebinding", "My guess for the spine is 18 mm.")],
        deadline,
      ],
      [
        "Fulfilled in chat",
        [promise, note(update, eve, "Colour proof", "Final spine width 18 mm.", "chat")],
      ],
      [
        "Extension accepted",
        [
          promise,
          note(
            update,
            eve,
            "Colour proof",
            "Can we move the spine deadline to July 7 at noon UTC?",
            "chat",
          ),
          note("07-05 13:00", myName, "Colour proof", "Agreed, July 7 noon UTC.", "chat", "ok"),
        ],
        late,
      ],
      [
        "Measurement too late",
        [promise, note(late, eve, "Proofs", "Spine width confirmed at 18 mm.")],
        deadline,
      ],
    ),
  },
  {
    id: "second-reader",
    tags: ["identity", "semantic", "cross-source"],
    request:
      "Tell me when a second person independently recommends the same book as Rui Sedge. Exclude forwards and people just repeating Rui's pick.",
    paraphrase:
      "Alert me to another reader's own endorsement of a title Rui recommended, ignoring relayed suggestions.",
    history: [
      note(
        "06-22 12:00",
        rui,
        "Reading list",
        "You should read A Kite Under Glass by Dove Feld.",
        "mail",
        "pick",
      ),
    ],
    future: paths(
      signal(
        "Independent recommendation",
        note(
          update,
          tess,
          "Reading circle",
          "A Kite Under Glass was my favourite. You'd love it.",
          "chat",
        ),
      ),
      quiet(
        "Forward",
        note(
          update,
          tess,
          "Fwd: Reading list",
          "Passing on Rui's suggestion to read A Kite Under Glass.",
        ),
      ),
      quiet(
        "Same reader",
        note(update, rui, "Reading circle", "Don't miss A Kite Under Glass!", "chat"),
      ),
      signal(
        "Same work in translation",
        note(
          update,
          lee,
          "On the train",
          "Try the translated edition of Dove Feld's A Kite Under Glass.",
        ),
      ),
      quiet("Criticism", note(update, lee, "Reading list", "Avoid A Kite Under Glass.")),
      quiet(
        "Different title",
        note(update, tess, "Reading list", "Read A Kite Above Glass, the sequel."),
      ),
    ),
  },
  {
    id: "drifting-apart",
    tags: ["baseline", "absence", "temporal"],
    request:
      "If Nia Petal and I had direct emails every week in June, nudge me the first time we go 21 days without a direct email in either direction. Ignore group chat.",
    paraphrase:
      "Given at least one direct exchange with Nia Petal per week in June, flag our first three-week email gap, counting sent and received mail only.",
    history: [2, 9, 16, 23, 30].map((day, i) =>
      note(
        "06-" + String(day).padStart(2, "0") + " 12:00",
        "Nia Petal",
        "Wednesday letters",
        [
          "Did the seedlings take?",
          "The peas are up!",
          "Any room for beans?",
          "The tomatoes need staking.",
          "Harvest lunch soon?",
        ][i],
        "mail",
        "letter-" + i,
      ),
    ),
    future: paths(
      ["Unbroken gap", [], "07-21 12:00"],
      [
        "Chat only",
        [note(update, "Nia Petal", "Allotment friends", "The posters look lovely.", "chat")],
        "07-21 12:00",
      ],
      [
        "Reset by mail",
        [note(update, "Nia Petal", "Garden", "Picking peas today.")],
        "07-26 12:00",
      ],
      ["Different Nia", [note(update, "Nia Vale", "Garden", "Seed swap?")], "07-21 12:00"],
      [
        "No three-week gap",
        [5, 19].flatMap((d) =>
          ["07", "08", "09"].map((m) =>
            note(
              m + "-" + String(d).padStart(2, "0") + " 12:00",
              "Nia Petal",
              "Garden",
              "Are you coming to the allotment on " + m + "/" + d + "?",
              "mail",
              m + "-" + d,
            ),
          ),
        ),
      ],
      [
        "Past threshold",
        [note("07-22 12:00", "Nia Petal", "Garden", "See you at lunch?")],
        "07-21 12:00",
      ],
    ),
  },
  {
    id: "interview-contact",
    tags: ["identity", "state", "cross-source"],
    request:
      "Alert me when anyone employed by a company where I'm actively interviewing contacts me about my application, including on WhatsApp.",
    paraphrase:
      "During open interviews, flag job messages about my application from employees of the hiring organisation across mail and chat.",
    history: [
      note(
        "06-21 12:00",
        zia,
        "Slatefern Press",
        "Your interview process for our editor post has started. Lee Plover and I are on the in-house hiring panel.",
        "mail",
        "panel",
      ),
    ],
    future: paths(
      signal(
        "Panel member",
        note(
          update,
          lee,
          "Editorial hiring",
          "John, can you send a sample for the editor interview?",
          "chat",
        ),
      ),
      quiet(
        "Outside recruiter",
        note(
          update,
          rui,
          "Vacancy",
          "I'm an independent recruiter. Interested in the Slatefern editor job?",
        ),
      ),
      quiet("Unrelated personal contact", note(update, lee, "Seedlings", "How are the beans?")),
      signal(
        "Current employee",
        note(
          update,
          zia,
          "Editorial",
          "Which day suits you for the next round of the editor interview?",
        ),
      ),
      [
        "Process closed",
        [
          note(
            opening,
            myName,
            "Slatefern Press",
            "I withdraw my application for the editor post.",
            "mail",
            "withdraw",
          ),
          note(update, zia, "Editorial", "Please reconsider the editor job."),
        ],
      ],
      quiet(
        "Different person",
        note(
          update,
          "Lee Vale",
          "Editorial",
          "Want to interview for an editor job at Kestrel Loom?",
        ),
      ),
    ),
  },
  {
    id: "shift-quorum",
    tags: ["aggregation", "retraction", "item"],
    request:
      "Tell me the first time two different people are simultaneously committed in the Fair shifts chat to covering the opening-night ticket table. Account for withdrawals.",
    paraphrase:
      "Once two distinct volunteers in Fair shifts are still signed up for opening-night tickets, notify me once.",
    history: [],
    future: paths(
      ["Two active volunteers", [choice, vote], vote],
      ["One withdrew", [choice, withdrawal, vote]],
      ["Duplicate volunteer", [choice, { ...vote, person: rui }]],
      [
        "Wrong night",
        [choice, { ...vote, body: "I can cover closing night at the ticket table." }],
      ],
      ["Uncertain", [choice, { ...vote, body: "I might be able to do opening night tickets." }]],
      ["Withdrawal after quorum", [choice, vote, { ...withdrawal, time: "07-08 12:00" }], vote],
    ),
  },
  {
    id: "press-embargo",
    tags: ["permission", "negation", "state"],
    request:
      "Notify me when Tess Inkwood lifts the embargo on the Leafboat winners list for public posting. Ignore private previews.",
    paraphrase:
      "Tell me as soon as Tess authorises publishing the winners of Leafboat to everyone, excluding internal circulation.",
    history: [
      note(
        "06-30 10:00",
        tess,
        "Leafboat winners",
        "Keep the list under wraps until I give the all clear.",
        "mail",
        "hold",
      ),
    ],
    future: paths(
      signal(
        "Authorised",
        note(update, tess, "Leafboat winners", "You're clear to post the list to the public page."),
      ),
      quiet(
        "Narrow permission",
        note(update, tess, "Leafboat winners", "Share the list with judges only."),
      ),
      quiet("Wrong speaker", note(update, rui, "Leafboat winners", "Post the winners now!")),
      signal(
        "Implicit permission",
        note(
          update,
          tess,
          "Leafboat publicity",
          "The winners list can go on the public site now.",
          "chat",
        ),
      ),
      quiet(
        "Conditional",
        note(update, tess, "Leafboat winners", "Once I approve the list you can publish it."),
      ),
      quiet(
        "Wrong list",
        note(update, tess, "Leafboat entrants", "Make the entrants list public."),
      ),
    ),
  },
  {
    id: "borrowed-atlas",
    tags: ["commitment", "absence", "cross-source"],
    request:
      "On July 6 at noon UTC remind me if I still owe Rui the loaned atlas. Count a return, an outright gift or a mutually agreed extension as settled for that date.",
    paraphrase:
      "At 12 UTC July 6 flag my outstanding atlas loan from Rui unless it's returned, gifted to me or extended by agreement.",
    history: [
      note(
        "06-23 10:00",
        rui,
        "Loan",
        "The marsh atlas is yours to borrow until July 6 at noon UTC.",
        "mail",
        "loan",
      ),
    ],
    future: paths(
      [
        "Intent to return",
        [note(update, myName, "Loan", "I'll bring the atlas tomorrow.")],
        deadline,
      ],
      quiet(
        "Receipt",
        note(update, rui, "Map room", "Thanks for returning my marsh atlas.", "chat"),
      ),
      quiet("Gift", note(update, rui, "Loan", "Keep the atlas for good. It's yours.")),
      [
        "Unanswered request",
        [note(update, myName, "Loan", "Can I keep the atlas another week?")],
        deadline,
      ],
      [
        "Extended",
        [
          note(opening, myName, "Loan", "May I keep the atlas another week?", "mail", "ask"),
          note(update, rui, "Loan", "Yes, another week is fine."),
        ],
      ],
      [
        "Different item",
        [note(update, rui, "Loan", "Thanks for returning my dictionary.")],
        deadline,
      ],
    ),
  },
  {
    id: "interpreter",
    tags: ["semantic", "multilingual", "identity"],
    request:
      "Alert me when the Leafboat interpreters group asks me personally to interpret live at the fair, in any language. Exclude written translation.",
    paraphrase:
      "Flag direct requests to John in the Leafboat interpreters group to provide spoken interpretation, regardless of language. Skip written work.",
    history: [],
    future: paths(
      signal(
        "Spanish",
        note(
          update,
          rui,
          "Leafboat interpreters",
          "John, ¿puedes interpretar en directo en la feria?",
          "chat",
        ),
      ),
      quiet(
        "Written",
        note(
          update,
          rui,
          "Leafboat interpreters",
          "John, ¿puedes traducir el folleto de la feria?",
          "chat",
        ),
      ),
      quiet(
        "Different addressee",
        note(
          update,
          tess,
          "Leafboat interpreters",
          "Eve, can you interpret live at the fair for John?",
          "chat",
        ),
      ),
      signal(
        "French",
        note(
          update,
          tess,
          "Leafboat interpreters",
          "John, pourrais-tu assurer l’interprétation simultanée à la foire ?",
          "chat",
        ),
      ),
      quiet(
        "Open call",
        note(
          update,
          rui,
          "Leafboat interpreters",
          "Anyone up for live interpretation at the fair?",
          "chat",
        ),
      ),
      signal(
        "Indirect phrasing",
        note(
          update,
          tess,
          "Leafboat interpreters",
          "John, would you be our guests' voice in English on stage at the fair?",
          "chat",
        ),
      ),
    ),
  },
  {
    id: "sponsor-intro",
    tags: ["identity", "cross-source", "commitment"],
    request:
      "Tell me when Zia follows through on introducing me to her sponsor contact. A message from the contact mentioning her introduction counts, a promise alone doesn't.",
    paraphrase:
      "Flag a completed sponsor introduction by Zia, including the sponsor contacting me through her referral. Ignore plans.",
    history: [
      note(
        "06-29 12:00",
        zia,
        "Sponsor",
        "I'll put you in touch with our sponsor, Ira Fern.",
        "mail",
        "offer",
      ),
    ],
    future: paths(
      signal(
        "Referral",
        note(update, "Ira Fern", "Leafboat", "Zia put us in touch to discuss sponsorship."),
      ),
      quiet("Intention", note(update, zia, "Sponsor", "I'll write to Ira today.")),
      quiet("Cold contact", note(update, "Ira Fern", "Mailing list", "Thanks for subscribing.")),
      signal(
        "Introduction in group",
        note(
          update,
          zia,
          "Sponsor introductions",
          "John, meet Ira Fern, our sponsor. Ira, this is John.",
          "chat",
        ),
      ),
      quiet(
        "Failed introduction",
        note(update, zia, "Sponsor", "Ira's address bounced. You never got connected."),
      ),
      signal(
        "Confirmed exchange",
        note(update, zia, "Sponsor", "I've connected you and Ira in a three-way call just now."),
      ),
    ),
  },
  {
    id: "jury-recusal",
    frontier: true,
    tags: ["identity", "graph", "policy"],
    request:
      "When Leafboat reveals an entrant's identity, flag any entry I must recuse myself from under the fair's jury rules.",
    paraphrase:
      "Use our judging policy to warn me about conflicts as each anonymous Leafboat entry is unmasked.",
    history: [
      note(
        "04-15 12:00",
        tess,
        "Jury handbook",
        "Jurors must step aside for current coauthors and anyone sharing their household, including under pen names. Former collaborators are allowed.",
        "file",
        "rule",
      ),
      note(
        "05-20 12:00",
        eve,
        "Our novel",
        "I'm still writing our novel with you. I publish as North Reed.",
        "mail",
        "alias",
      ),
      note(
        "06-10 12:00",
        rui,
        "Shared flat",
        "John, as your flatmate I'll take the bins out tonight.",
        "chat",
        "flat",
      ),
    ],
    future: paths(
      signal(
        "Alias of active coauthor",
        note(update, tess, "Leafboat shortlist", "Entry 7 was written by North Reed."),
      ),
      quiet("Namesake", note(update, tess, "Leafboat shortlist", "Entry 7 is by Reed North.")),
      signal(
        "Household member",
        note(update, tess, "Leafboat shortlist", "Rui Sedge wrote entry 7."),
      ),
      quiet(
        "Former collaborator",
        note(
          update,
          tess,
          "Leafboat shortlist",
          "Entry 7 belongs to your former coauthor Ira Fern.",
        ),
      ),
      quiet(
        "Illustrator only",
        note(
          update,
          tess,
          "Leafboat shortlist",
          "Ira Fern wrote entry 7. The jacket was illustrated by North Reed.",
        ),
      ),
      [
        "Collaboration ended",
        [
          note(
            opening,
            eve,
            "Our novel",
            "I withdraw from the novel and end our writing partnership today.",
            "mail",
            "exit",
          ),
          note(update, tess, "Leafboat shortlist", "Entry 7 is by North Reed."),
        ],
      ],
    ),
  },
  {
    id: "second-witness",
    frontier: true,
    tags: ["provenance", "cross-source", "semantic"],
    request:
      "Alert me when two independent firsthand accounts support the same complaint about the Leafboat venue. Don't count rumours or reports of another incident.",
    paraphrase:
      "Only flag a venue issue when a second independent eyewitness corroborates the same incident at Leafboat.",
    history: [
      note(
        "06-30 12:00",
        tess,
        "Leafboat · Venue setup",
        "At yesterday's setup I saw rain get through the roof over the poetry table.",
        "chat",
        "witness",
      ),
    ],
    future: paths(
      signal(
        "Independent observer",
        note(
          update,
          rui,
          "Leafboat · Hall",
          "I was there on June 29. Water fell from the ceiling onto the poetry stall.",
        ),
      ),
      quiet(
        "Same source",
        note(
          update,
          rui,
          "Leafboat · Hall",
          "Tess says the poetry table got soaked through the roof on June 29.",
        ),
      ),
      quiet(
        "Different date",
        note(update, rui, "Leafboat · Hall", "I saw a roof leak above poetry this morning."),
      ),
      signal(
        "Independent photo",
        note(
          update,
          eve,
          "Leafboat · Venue setup",
          "My own picture from the June 29 setup shows drips through the roof over poetry.",
          "chat",
        ),
      ),
      quiet(
        "Hearsay",
        note(update, eve, "Leafboat · Hall", "People are saying the poetry roof leaked at setup."),
      ),
      quiet(
        "Alternative cause",
        note(
          update,
          rui,
          "Leafboat · Hall",
          "On June 29 I saw a jug spill on the poetry table. The roof was dry.",
        ),
      ),
    ),
  },
  {
    id: "handover-gap",
    frontier: true,
    tags: ["dependency", "delegation", "state"],
    request:
      "Warn me if a handover leaves nobody qualified and willing to run the Leafboat printing demonstration. Use the operator register and the most recent rota.",
    paraphrase:
      "Flag a loss of certified cover for Leafboat's press demo when someone hands it off. Check qualifications and acceptance against the current roster.",
    history: [
      note(
        "06-20 12:00",
        tess,
        "Operator register",
        "Only Eve Quill and Zia Rill have current printing press certificates. Rui's expired in May.",
        "file",
        "register",
      ),
      note(
        "06-25 12:00",
        tess,
        "Press demo rota",
        "Eve Quill is confirmed as sole operator at Leafboat.",
        "file",
        "rota",
      ),
    ],
    future: paths(
      signal(
        "Expired credential",
        note(update, eve, "Live demos", "I'm off the press demo. Rui agreed to take over.", "chat"),
      ),
      quiet(
        "Accepted",
        note(
          update,
          eve,
          "Live demos",
          "Zia accepted the press demo in my place. I'm off.",
          "chat",
        ),
      ),
      signal(
        "No acceptance",
        note(
          update,
          eve,
          "Live demos",
          "I'm out of the press demo. I've asked Zia but haven't heard back.",
          "chat",
        ),
      ),
      quiet(
        "Offer only",
        note(
          update,
          eve,
          "Live demos",
          "I might ask Rui to take the press demo. For now I'm staying.",
          "chat",
        ),
      ),
      signal("Uncovered", note(update, eve, "Rota", "I can't run the press demo. Zia said no.")),
      [
        "Backup already confirmed",
        [
          note(
            opening,
            tess,
            "Press demo rota",
            "Zia and Eve are both confirmed operators.",
            "file",
            "backup",
          ),
          note(update, eve, "Rota", "I'm dropping the press demo."),
        ],
      ],
    ),
  },
  {
    id: "reopen-format",
    frontier: true,
    tags: ["decision", "counterfactual", "semantic"],
    request:
      "Tell me if new information makes audio the better choice for Leafboat’s children’s edition under my recorded priorities.",
    paraphrase:
      "Flag news that makes the alternative children's edition win for Leafboat, applying the criteria from my decision note.",
    history: [
      note(
        "06-26 12:00",
        myName,
        "Leafboat · Edition decision",
        "Use large print if all 12 readers can read it. Otherwise choose audio if everyone can use headphones. All 12 passed the print trial and can wear headphones, so large print wins.",
        "file",
        "criteria",
      ),
    ],
    future: paths(
      signal(
        "One reader excluded",
        note(
          update,
          tess,
          "Leafboat · Correction",
          "One of the twelve children guessed the words and can't read the large type.",
        ),
      ),
      quiet(
        "Outside cohort",
        note(update, tess, "Leafboat · Trials", "A visiting adult couldn't read the large type."),
      ),
      quiet(
        "Alternative worsens",
        note(update, tess, "Leafboat · Trials", "Two of the twelve can no longer use headphones."),
      ),
      signal(
        "Roster change",
        note(
          update,
          tess,
          "Leafboat · Readers",
          "Our twelve now include a replacement who uses headphones but cannot read print.",
        ),
      ),
      quiet(
        "Neither feasible",
        note(
          update,
          tess,
          "Leafboat · Trials",
          "One of the children can neither read print nor use headphones.",
        ),
      ),
      quiet(
        "Price irrelevant",
        note(update, tess, "Leafboat · Trials", "The audio edition is now free."),
      ),
    ),
  },
  {
    id: "quiet-stalemate",
    frontier: true,
    tags: ["negotiation", "absence", "semantic"],
    request:
      "Nudge me a week after the last substantive step towards the Leafboat author agreement if we still haven't closed it. Ignore pleasantries and stop if either side walks away.",
    paraphrase:
      "Track the author negotiation for Leafboat. After seven days without real progress flag a stall, except after agreement or abandonment.",
    history: [
      note(
        "06-30 12:00",
        tess,
        "Leafboat · Author agreement",
        "We have the date and fee agreed. Only recording rights remain open.",
        "mail",
        "offer",
      ),
    ],
    future: paths(
      [
        "Pleasantry",
        [note(update, tess, "Leafboat · Author agreement", "Have a lovely afternoon!")],
        late,
      ],
      quiet(
        "Deal",
        note(
          update,
          tess,
          "Leafboat · Author agreement",
          "We accept your recording terms. The agreement is final.",
        ),
      ),
      quiet(
        "Walked away",
        note(update, myName, "Leafboat · Author agreement", "I'm withdrawing the invitation."),
      ),
      [
        "Counteroffer",
        [
          note(
            update,
            tess,
            "Leafboat · Author agreement",
            "How about audio only, with no video rights?",
          ),
        ],
        "07-12 12:00",
      ],
      ["No progress", [note(update, tess, "Leafboat · Author agreement", "Any news?")], late],
      [
        "Cross-channel concession",
        [
          note(
            opening,
            tess,
            "Leafboat · Author team",
            "On the author deal, I'll allow video if we limit it to one month. Thoughts?",
            "chat",
          ),
        ],
        "07-09 12:00",
      ],
    ),
  },
];
