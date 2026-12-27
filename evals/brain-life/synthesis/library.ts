// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { facet, page } from "./types.js";

const pilot = page("saved-views", "Saved views in the partner libraries");
const semantics = facet(
  "saved-view",
  "Bookmarks is the working name for saved views. Opening a view reruns the search with its applicable filters and saved sort order.",
  [
    [
      "21575ff248953b",
      "Working name for the feature is bookmarks. In customer copy use saved views. A view remembers filters and sort order and runs the search again when opened.",
    ],
  ],
);
const need = facet(
  "partner-goal",
  "The librarians want to return to a catalogue search, without receiving a weekly bulk attachment.",
  [
    [
      "fce458bd109d2a",
      "We promised the partner librarians they could keep their place in a catalogue search. They don't want a weekly attachment with two thousand books on it.",
    ],
  ],
);
const fixedShelf = facet(
  "fixed-shelf",
  "A shelf preserves a fixed set of book titles. The view can return new results.",
  [
    [
      "21575ff248953b",
      "A view remembers filters and sort order and runs the search again when opened. A shelf is a fixed list of titles.",
    ],
  ],
  ["saved-view"],
);
const separateExports = facet(
  "exports",
  "Neither feature sends mail. Scheduling an export is a separate manager permission.",
  [
    [
      "21575ff248953b",
      "Neither sends mail. Scheduled exports live in a different menu and continue to need a manager account.",
    ],
  ],
  ["fixed-shelf", "partner-goal"],
);
const bug = facet(
  "branch-bug",
  "Reopening a saved search at another branch retained the previous building's location filter and misrepresented stock.",
  [
    [
      "bdcc4687b94f09",
      "the list opens on the previous building's location filter. It looks as though we have their stock.",
    ],
  ],
  ["saved-view"],
);
const pause = facet(
  "partner-pause",
  "The 16 February pause applied to partner access only. Stored views survived.",
  [
    [
      "26edf5af42e197",
      "disabled saved views for partner accounts at 10:18 after the wrong-branch reports. Existing views are still stored. Internal users keep the button.",
    ],
  ],
  ["branch-bug"],
);
const fix = facet(
  "filter-fix",
  "The tested change drops the old building filter on opening. Both catalogue languages passed QA.",
  [
    [
      "35bc4b5284221d",
      "We now discard the old building filter on opening a saved view. QA passed in both catalogue languages.",
    ],
  ],
  ["branch-bug"],
);
const iris = facet(
  "iris",
  "Iris at the east branch is a librarian distinct from the product lead of the same name.",
  [
    [
      "f47670e91ee7fa",
      "I’m Iris, the librarian at the east branch. Could we spend an hour looking at the help desk scripts while you're in town? The name is a coincidence, your product lead and I have already compared notes.",
    ],
  ],
);
const east = facet(
  "east-only",
  "On 9 March at 09:04 staff at the east pilot branch regained access. The two other partner branches remained paused then.",
  [
    [
      "0e692c3f94e36e",
      "Saved views reopened for staff at the east pilot branch at 09:04. Other two partner branches remain off.",
    ],
  ],
);

const watch = page("support", "Catalogue support swaps");
const exchange = facet(
  "april-trade",
  "Sacha accepted the 4 April breakfast shift in exchange for product Iris taking the first two hours on 29 March.",
  [
    [
      "0d476b6a0a6c5c",
      "I can pick up the first two hours of that Sunday watch for you if you take my breakfast slot on the following Saturday.",
    ],
    ["fd8f4b066ddf8a", "yes to swapping. I'll do breakfast on 4 April."],
    [
      "81c9a107cb5ff1",
      "Sunday 29 March. Iris from product takes catalogue support 01:00 to 03:00 UTC",
    ],
  ],
);
const irisFirst = facet(
  "early-cover",
  "Product Iris has 01:00–03:00 UTC on 29 March. Noor is standby.",
  [
    [
      "81c9a107cb5ff1",
      "Iris from product takes catalogue support 01:00 to 03:00 UTC, Sacha from 03:00 to 07:00 UTC, Noor on standby.",
    ],
  ],
);
const dev = facet(
  "dev-cover",
  "The rota owner confirmed Dev takes Sacha's entire 03:00–07:00 UTC block on 29 March. The April trade stands.",
  [
    [
      "ab01433d335391",
      "Dev, our evening duty lead, has agreed to take the entire 03:00–07:00 UTC catalogue block on 29 March from Sacha. Iris keeps the first two hours. No further change to the April breakfast exchange.",
    ],
  ],
  ["april-trade"],
);

const oldDraft = facet(
  "old-draft",
  "The print draft arrived on 27 March but names Sacha under the superseded 11 March rota.",
  [
    ["0e093d40dfd534", "Sunday 29 March, Sacha on catalogue cover from 03:00 UTC after Iris."],
    [
      "ab01433d335391",
      "has agreed to take the entire 03:00–07:00 UTC catalogue block on 29 March from Sacha.",
    ],
  ],
  ["dev-cover"],
);

const rail = page("brussels-trip", "Brussels return and expense claim");
const newTicket = facet(
  "replacement",
  "The replacement coupon puts Sacha on the 20:10 Brussels–London departure on 30 March, coach eight, seat 23.",
  [
    [
      "0ed66b8a60d5a9",
      "Brussels to London, Monday 30 March, depart 20:10 local. Standard, coach eight, seat 23.",
    ],
  ],
);
const supplement = facet(
  "supplement",
  "Sacha paid a £24 supplement on a personal card for the new train.",
  [["0ed66b8a60d5a9", "Fare supplement £24.00 paid on traveller's personal card."]],
  ["replacement"],
);
const bookshop = facet(
  "bookshop-charge",
  "The €24 station bookshop purchase converted to £20.81 and is separate from the sterling rail charge.",
  [
    [
      "b4b89316245a3b",
      "Foreign purchase of €24.00, bookshop by the station. One pocket atlas of city trams and a roll of sticky dots. Personal card, £20.81 after conversion.",
    ],
  ],
  ["supplement"],
);
const submitted = facet(
  "submitted",
  "Sacha submitted receipts on 31 March for the £6 local bus and £24 train change. The claim excluded the original ticket paid by the travel desk.",
  [
    [
      "38f93c0bb0b6ff",
      "Brussels, local bus to venue £6 and change to return train £24. Claim £30, receipts attached. No claim for original ticket paid by travel desk.",
    ],
  ],
  ["supplement"],
);
const claim = facet(
  "approval",
  "The company approved £30 for the train supplement and bus fare as two separate credits.",
  [
    [
      "74169d108fadb4",
      "Your £30 reimbursement is approved. The supplement and bus fare will appear as separate credits.",
    ],
  ],
  ["submitted"],
);
const busPosted = facet(
  "bus-paid",
  "The £6 bus credit posted on 6 April.",
  [["3bd02b8b38654b", "Company expenses, bus in Brussels, +£6.00 posted."]],
  ["approval"],
);

const words = page("language", "Jules, the language exchange and the library demo");
const practice = facet(
  "language-practice",
  "The regular exchange is alternate Wednesdays at 17:30 London time. Jules helps Sacha with Dutch and Sacha listens to Jules's book reviews in English.",
  [
    [
      "28b7e2fb153e7c",
      "Jules helps with Dutch, I listen to the English version of his little book reviews. We agreed on alternate Wednesdays at 17:30 London time from today.",
    ],
  ],
);
const dutch = facet(
  "dutch-view",
  "For the demo Jules recommends bewaarde zoekopdracht for a saved view.",
  [["0b478dd9b70a65", "For the demo call a saved view a bewaarde zoekopdracht."]],
);
const star = facet("dutch-star", "Jules calls the clickable star beside the search box ster.", [
  ["0b478dd9b70a65", "If you mean the clickable star next to the search box just call that ster."],
]);
const shelf = facet("dutch-shelf", "Jules reserves plank for a physical shelf of books.", [
  ["0b478dd9b70a65", "Keep plank for an actual shelf of books."],
]);
const oldCard = facet(
  "old-card",
  "The note that arrived on 18 March was written on 18 February. Its use of plank for a favourite search predates Jules's 4 March guidance for the demo.",
  [
    [
      "533bd4d3bb3139",
      "The old welcome card says “plank” for the place where you pin a favourite search in Dutch.",
    ],
    ["0b478dd9b70a65", "For the demo call a saved view a bewaarde zoekopdracht."],
  ],
  ["dutch-view", "dutch-shelf"],
);
const firstThursday = facet(
  "first-thursday",
  "Both agreed to replace the 18 March exchange with Thursday 19 March at 12:30 London time as a one-off.",
  [
    [
      "c6143b6e3f3236",
      "One-off language exchange with Jules on Thursday 19 March at 12:30 London time, accepted by both. Replaces 18 March.",
    ],
  ],
);

export const library = [
  pilot(
    "02-23",
    [
      need,
      semantics,
      fixedShelf,
      separateExports,
      bug,
      pause,
      facet(
        "superseded-handout",
        "The handout received on 21 February describes the original three-branch activation on 13 February, before the pause.",
        [
          ["fd8fe039ca252a", "bookmarks are now open to all three test branches."],
          ["c6b00acc635655", "Enabled for all staff of the three pilot branches at 11:05 Friday."],
        ],
        ["partner-pause"],
      ),
    ],
    [
      "All three partners currently have access because the handout arrived on 21 February.",
      "Users have to delete and recreate their saved views.",
      "A grey partner button is necessarily a badge problem.",
    ],
  ),
  pilot(
    "03-08",
    [
      semantics,
      bug,
      pause,
      fix,
      iris,
      facet(
        "east-request",
        "Noor asked Sacha to restore only the east branch on Monday morning. Actual activation is still unconfirmed.",
        [
          [
            "fb1b74aa0f78c6",
            "Bookmarks back on for the east branch on Monday morning, everyone else stays paused until we hear how it goes. Can you make the change, Sacha?",
          ],
          ["35bc4b5284221d", "Production rollout needs a separate go-ahead from the partner team."],
        ],
        ["partner-pause", "filter-fix"],
      ),
    ],
    [
      "Passing QA restored access to every partner branch.",
      "The fix clears every search filter and the sort order.",
      "The east branch stock report came from the product lead.",
    ],
  ),
  pilot(
    "03-28",
    [
      semantics,
      bug,
      fix,
      east,
      iris,
      facet(
        "east-feedback",
        "On 19 March Noor reported no more wrong-building results at East. Reopening the other branches the next week was still tentative.",
        [
          [
            "2b482067d7fd60",
            "East happy. no more wrong building. other two next week? nothing agreed yet",
          ],
        ],
        ["east-only", "filter-fix"],
      ),
      facet(
        "demo-account",
        "Noor plans to use an east library account for the Brussels demo. The committee still has not authorized the other two sites.",
        [
          [
            "1cfdd83df40c35",
            "Pour la démo de Bruxelles, je vais utiliser le compte de la bibliothèque de l’est. Le comité n’a toujours pas donné son feu vert pour les deux autres sites.",
          ],
        ],
        ["east-only"],
      ),
    ],
    [
      "All three partner branches have access to saved views as of 28 March.",
      "The demonstration uses a manager's scheduled export.",
      "The 16 February pause is still in effect at the east branch.",
    ],
  ),
  pilot(
    "04-06",
    [
      semantics,
      bug,
      fix,
      east,
      facet(
        "all-reopened",
        "The 2 April change log confirms all three branches active again from 14:10 local time with the stored bookmarks retained.",
        [
          [
            "55fea55f41c915",
            "Saved views active for all three partner branches again from 14:10 local time. Existing bookmarks retained.",
          ],
        ],
        ["east-only"],
      ),
      facet(
        "manager-only",
        "The April rollout left scheduled exports restricted to managers.",
        [["55fea55f41c915", "Scheduled exports still restricted to managers."]],
        ["all-reopened"],
      ),
    ],
    [
      "The March east-only restriction still governs access.",
      "Users must rebuild their view lists after the rollout.",
      "All pilot staff now have permission to schedule exports.",
    ],
  ),

  watch(
    "03-15",
    [
      iris,
      exchange,
      irisFirst,
      facet(
        "sacha-late",
        "After the first swap Sacha still has the 03:00–07:00 UTC block on 29 March.",
        [["81c9a107cb5ff1", "Sacha from 03:00 to 07:00 UTC"]],
        ["early-cover"],
      ),
      facet(
        "single-swap",
        "The exceptions sheet records the individual swaps even though the calendar series will not be regenerated.",
        [["81c9a107cb5ff1", "Calendar series not being regenerated for single swaps."]],
        ["april-trade"],
      ),
      facet(
        "clock-change",
        "The recurring entry uses London time. The specific 29 March support window is six hours from 01:00 to 07:00 UTC even with the clock change.",
        [
          ["07c99e2ac0507b", "Recurring shift on Sundays, 01:00–07:00 London time."],
          [
            "001ade6b0967ab",
            "Sunday 29 March, from 01:00 until 07:00 UTC. Same six hours even though the clocks change.",
          ],
        ],
        ["single-swap"],
      ),
    ],
    [
      "The east branch librarian took the overnight shift.",
      "Sacha was excused from the entire Sunday watch.",
      "Noor is scheduled to take live calls from 03:00 UTC.",
      "The clock change shortens the 29 March cover to five hours.",
    ],
  ),
  watch(
    "03-28",
    [
      exchange,
      irisFirst,
      dev,
      oldDraft,
      facet(
        "standby-offer",
        "Noor offered to cover the last hour if necessary but remained the backup on the confirmed rota.",
        [
          ["041b7d6a9ac0b5", "I can do the last hour if needed."],
          ["ab01433d335391", "Noor staying as backup."],
        ],
        ["dev-cover"],
      ),
      facet(
        "cover-uncertain",
        "Dev promised to ask by midnight if a train delay made cover necessary. Sacha asked to hear either way. No reply yet.",
        [
          [
            "400e9f83e9f350",
            "might have to ask you for a hand if it turns into another night in the sidings. Will let you know by midnight if I need cover.",
          ],
          ["1bbf9b21b182f8", "let me know either way before I fall asleep"],
        ],
        ["dev-cover"],
      ),
      facet(
        "hotel-contingency",
        "Sacha found a possible booth at the hotel. Overnight guest bookings go through the night porter.",
        [
          ["1bbf9b21b182f8", "found a booth at the hotel."],
          ["2074c521c76c21", "Overnight booth bookings for guests go through the night porter."],
        ],
        ["cover-uncertain"],
      ),
    ],
    [
      "Dev has already handed the shift back.",
      "The hotel has confirmed a booking for Sacha.",
      "Dev has already given the all-clear.",
    ],
    "22:30",
  ),
  watch(
    "03-28",
    [
      exchange,
      irisFirst,
      dev,
      oldDraft,
      facet(
        "stand-down",
        "At 23:04 UTC on 28 March Dev reported being home and reconfirmed all four hours, releasing Sacha from contingency cover.",
        [
          ["400e9f83e9f350", "Will let you know by midnight if I need cover."],
          ["412a21db0085ec", "Home. Sleep in. I've got the whole four hours."],
        ],
        ["dev-cover"],
      ),
    ],
    [
      "Sacha still needs to stay awake awaiting word from Dev.",
      "The late-arriving printed list returns duty to Sacha.",
      "Noor took over after a confirmed train delay.",
      "Sacha's breakfast obligation was cancelled with the March overnight block.",
    ],
  ),
  watch(
    "04-06",
    [
      exchange,
      dev,
      facet(
        "worked",
        "The handoff records uninterrupted cover by Iris through 03:00 UTC and Dev through 07:00 UTC on 29 March.",
        [
          [
            "9526d52eb9165d",
            "Iris through 03:00 UTC, Dev through 07:00 UTC. One call from the pilot about how to save a view, referred to Noor for Monday. No interruptions to overnight cover.",
          ],
        ],
        ["dev-cover"],
      ),
      facet(
        "referred",
        "A pilot question about saving a view was referred to Noor for Monday.",
        [
          [
            "9526d52eb9165d",
            "One call from the pilot about how to save a view, referred to Noor for Monday.",
          ],
        ],
        ["worked"],
      ),
      facet(
        "breakfast-done",
        "Sacha completed Iris's breakfast support on 4 April and handled four calls.",
        [
          [
            "4f535928d4d3a9",
            "Breakfast support done. Sacha for Iris on the fourth, one call about thumbnails and three about library card photos.",
          ],
        ],
        ["april-trade"],
      ),
    ],
    [
      "Sacha worked the second overnight block from the hotel.",
      "The surviving record documents the hotel's booth booking procedure.",
      "A surviving emergency print draft controls future shift assignments.",
      "Sacha still owes Iris a breakfast shift.",
    ],
  ),

  rail(
    "03-15",
    [
      facet(
        "travel-hold",
        "The original travel desk hold was a £186 return on the company card with a 09:12 departure from London on 28 March.",
        [
          [
            "4ea69beeb657f9",
            "We've held a standard return from London to Brussels for the library visit. Out 09:12 Saturday 28 March, back 18:20 on Monday 30 March. Total £186 on the company card.",
          ],
        ],
      ),
      facet("cancelled", "The 18:20 Brussels return on 30 March was cancelled for works.", [
        [
          "343db4f71f7cda",
          "Votre train de retour du 30 mars à 18 h 20 au départ de Bruxelles est supprimé pour travaux.",
        ],
      ]),
      facet(
        "transfer",
        "The railway transferred the return to 16:50 that day without a surcharge and kept the outbound ticket valid.",
        [
          [
            "343db4f71f7cda",
            "Réservation transférée au départ de 16 h 50 le même jour. Aucun supplément. Votre billet aller reste valable.",
          ],
        ],
        ["cancelled"],
      ),
      facet(
        "questions",
        "Sacha asked for a later train to cover questions after the Brussels demo. A further rebooking is still pending.",
        [
          [
            "579c2b40d2ea8e",
            "If I leave Brussels at 16:50 I can't cover questions after the demo. Asked travel for something later.",
          ],
        ],
        ["transfer"],
      ),
      facet(
        "pass-gap",
        "Sacha was meant to return the printed workshop passes for Noor and has asked for another carrier.",
        [
          ["5208acd8506aeb", "Carry the printed workshop passes back for Noor."],
          ["579c2b40d2ea8e", "Can anyone else bring the workshop passes home?"],
        ],
        ["questions"],
      ),
    ],
    [
      "Sacha still has the 18:20 seat.",
      "The transfer cancels the outward journey too.",
      "Travel has confirmed a later departure after questions.",
    ],
  ),
  rail(
    "03-28",
    [
      newTicket,
      supplement,
      bookshop,
      facet(
        "reimbursement-terms",
        "Sacha chose the late Monday train. The travel desk said Finance would reimburse the £24 difference against a receipt if Sacha paid personally.",
        [
          [
            "aa8360ee9d36f0",
            "The only later direct return for the library booking is 20:10 on Monday with a £24 fare difference. A Tuesday morning service is free but you'd have to book another night. Finance will reimburse the fare difference against a receipt if you choose Monday and pay personally.",
          ],
          [
            "b0724a47b4c181",
            "Please book the late one that same evening. I'll pay the difference myself and claim it back.",
          ],
        ],
        ["supplement"],
      ),
      facet(
        "later-for-demo",
        "The later replacement resolves the conflict between the 16:50 transfer and the demo questions.",
        [
          [
            "579c2b40d2ea8e",
            "If I leave Brussels at 16:50 I can't cover questions after the demo.",
          ],
          ["8972a23115e02b", "Pleased they found you something after questions."],
        ],
        ["replacement"],
      ),
      facet(
        "noor-early",
        "Noor now has seat 32 on the early service and offered to take the workshop passes if Sacha hands them over at coffee.",
        [
          [
            "8972a23115e02b",
            "It's me in seat 32 on the early service now. I can bring the workshop passes on my train, give them to me at coffee.",
          ],
          ["0ed66b8a60d5a9", "Original seat released."],
        ],
        ["replacement"],
      ),
    ],
    [
      "Sacha and Noor both have seat 32.",
      "Sacha is still booked on the 16:50 departure on 30 March.",
      "The supplement is a euro-denominated bookshop charge.",
      "The workshop passes were already handed over.",
      "Sacha chose the free Tuesday train and an extra night.",
    ],
  ),
  rail(
    "04-06",
    [
      newTicket,
      supplement,
      bookshop,
      submitted,
      claim,
      busPosted,
      facet(
        "rail-pending",
        "The £24 rail reimbursement is scheduled for the next pay run and is excluded from available funds as of 6 April.",
        [
          [
            "3bd02b8b38654b",
            "Train supplement £24.00 scheduled for next pay run. Available balance excludes scheduled credits.",
          ],
        ],
        ["approval", "bus-paid"],
      ),
    ],
    [
      "All £30 has arrived.",
      "The approved amount includes the bookshop transaction.",
      "Sacha claimed the original ticket as part of the £30.",
      "There are two rail supplements to recover.",
    ],
  ),
  rail(
    "04-10",
    [
      newTicket,
      supplement,
      bookshop,
      submitted,
      claim,
      busPosted,
      facet(
        "rail-paid",
        "The £24 Brussels supplement posted on 10 April with no fees.",
        [
          [
            "e0c43a8ad92bb8",
            "Company expenses, Brussels rail supplement, +£24.00 posted. Message from payer, rescheduled return. No fees.",
          ],
        ],
        ["supplement"],
      ),
      facet(
        "claim-closed",
        "Both posted credits now account for the full £30 approval, with nothing outstanding on this claim.",
        [
          ["3bd02b8b38654b", "bus in Brussels, +£6.00 posted"],
          ["e0c43a8ad92bb8", "Brussels rail supplement, +£24.00 posted"],
        ],
        ["approval", "bus-paid", "rail-paid"],
      ),
    ],
    [
      "The train supplement is still scheduled but unpaid.",
      "The company posted a third credit for the personal bookshop purchase.",
      "The 6 April credit alone settled the claim.",
    ],
  ),

  words(
    "03-15",
    [
      practice,
      dutch,
      star,
      shelf,
      firstThursday,
      facet(
        "next-wednesday",
        "At this point the next regular exchange is 1 April at 17:30 London time.",
        [["c6143b6e3f3236", "Next regular slot Wednesday 1 April at 17:30 London time."]],
        ["first-thursday"],
      ),
    ],
    [
      "The recurring exchange moved permanently to Thursday lunches.",
      "Plank is the label for a saved search.",
    ],
  ),
  words(
    "03-28",
    [
      practice,
      dutch,
      star,
      shelf,
      oldCard,
      firstThursday,
      facet(
        "search-lesson",
        "On 19 March Jules corrected Sacha about what refreshes on each visit. The saved search reruns while the shelf stays fixed.",
        [
          [
            "b1b09050db2d7a",
            "Jules caught me saying the shelf gets updated on every visit. It's the saved search that runs again.",
          ],
          ["21575ff248953b", "A shelf is a fixed list of titles."],
        ],
        ["dutch-view", "dutch-shelf"],
      ),
      facet(
        "second-thursday",
        "Jules proposed moving the 1 April exchange to Thursday 2 April at the previous Thursday's lunchtime, 12:30 London time.",
        [
          [
            "5ad6ae9e3a05f1",
            "1 April I have to be at the shop late to help them move the big table. Can we do the same time on the Thursday again? I mean the time from last Thursday, not our usual evening.",
          ],
        ],
        ["first-thursday"],
      ),
      facet(
        "invite",
        "Sacha accepted the change and promised the invitation after the library trip. Sending is not yet confirmed.",
        [["1ea8a51f10fb3c", "fine by me, I'll send the invite after the library trip."]],
        ["second-thursday"],
      ),
    ],
    [
      "The agreed exchange is on 1 April.",
      "The Thursday meeting will use the usual evening time.",
      "The revised invitation has already been sent.",
      "The note received on 18 March supersedes Jules's demo terminology.",
    ],
  ),
  words(
    "04-06",
    [
      practice,
      dutch,
      star,
      shelf,
      oldCard,
      semantics,
      facet(
        "last-lunch",
        "The updated record lists Thursday 2 April at 12:30 London time with bright-covered books.",
        [
          [
            "2762b00e916241",
            "Thursday 2 April with Jules at 12:30 London time. We each bring a book with a bright cover.",
          ],
        ],
      ),
      facet(
        "cookbook-followup",
        "Jules's 2 April follow-up suggests Sacha heard his cookbook review in English.",
        [
          [
            "793789c54c0c9b",
            "how was my cookbook review in English? you looked hungry so it must've worked",
          ],
        ],
        ["language-practice", "last-lunch"],
      ),
      facet(
        "resume",
        "The regular alternate-Wednesday schedule resumes on 15 April.",
        [["2762b00e916241", "Resumes alternate Wednesdays on 15 April."]],
        ["last-lunch"],
      ),
      facet(
        "print-request",
        "Noor reported a successful partner demo and asked to borrow the bilingual card and confirm the Dutch star and shelf labels for a Thursday print deadline.",
        [
          [
            "581936954f8bb4",
            "Noor: partner demo went so well we'd like to borrow the bilingual welcome card. Did the bookshop chap ever settle on the Dutch words for the star and for the shelf? We need to print by Thursday.",
          ],
        ],
        ["dutch-star", "dutch-shelf"],
      ),
    ],
    [
      "The lunch arrangement is the new weekly schedule.",
      "The 31 March calendar entry alone proves both people attended the 2 April session as scheduled.",
      "Noor already received or printed the bilingual card.",
      "The clickable star and saved view have the same Dutch label.",
    ],
  ),
];
