// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamDocument, StreamQuestion } from "./types.js";

export const officeDocuments: StreamDocument[] = [
  {
    id: "716309fd90ab1c",
    at: "2026-02-01T16:16:00.000Z",
    channel: "chat",
    title: "Coffee and words",
    body: "Jules: I'd like to get my English moving again before the summer. Do you still want help with Dutch, Sacha? I finish in the bookshop at five on Wednesdays, can usually be online by half past.",
    thread: "10dc4e4d25c762",
  },
  {
    id: "104051db8147a5",
    at: "2026-02-01T17:17:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "yes please. twenty minutes each way?",
    thread: "10dc4e4d25c762",
    replyTo: "716309fd90ab1c",
  },
  {
    id: "fce458bd109d2a",
    at: "2026-02-02T09:34:00.000Z",
    channel: "mail",
    title: "Things customers pin",
    body: "Sacha, before we demo in Brussels can you untangle “favourites” for me? We promised the partner librarians they could keep their place in a catalogue search. They don't want a weekly attachment with two thousand books on it. / Noor",
  },
  {
    id: "21575ff248953b",
    at: "2026-02-03T15:02:00.000Z",
    channel: "files",
    title: "Spec review",
    body: "Working name for the feature is bookmarks. In customer copy use saved views. A view remembers filters and sort order and runs the search again when opened. A shelf is a fixed list of titles. Neither sends mail. Scheduled exports live in a different menu and continue to need a manager account.",
  },
  {
    id: "28b7e2fb153e7c",
    at: "2026-02-04T18:03:00.000Z",
    channel: "notes",
    title: "First swap",
    body: "Jules helps with Dutch, I listen to the English version of his little book reviews. We agreed on alternate Wednesdays at 17:30 London time from today. Only got through about three sentences each. He has a very funny way of doing all the voices.",
  },
  {
    id: "c6ad63f0a07958",
    at: "2026-02-09T08:31:00.000Z",
    channel: "chat",
    title: "Partner support",
    body: "Noor: staff can try saved views today. For partner libraries, please leave the switch off until after the Thursday review. The demo uses our staff login.",
  },
  {
    id: "e6f34d6fc3b625",
    at: "2026-02-12T16:00:00.000Z",
    channel: "transcript",
    title: "Thursday design review",
    body: "Noor: I think it sounded much more impressive when we called it a bookshelf.\nSacha: bookshelf is nice if the thing you're pinning is a book. Except last week someone pinned a search for something we haven't got. What do we draw on the shelf in that case?\nIris: can we stop naming things for a minute? I need to tell the three library managers what their staff can do when they open up in the morning.\nNoor: sorry, yes. Are we including the little branch in the park?\nIris: turn bookmarks on for the three pilot branches tomorrow. I want one week of normal opening hours first. Noor: and the export? Iris: no change there. Managers only. Sacha: I'll send a note with two pictures after they go live.",
  },
  {
    id: "c6b00acc635655",
    at: "2026-02-13T11:07:00.000Z",
    channel: "ledger",
    title: "Change history",
    body: "Saved views. Enabled for all staff of the three pilot branches at 11:05 Friday. Existing internal access unchanged. Scheduled exports untouched.",
  },
  {
    id: "bdcc4687b94f09",
    at: "2026-02-14T17:36:00.000Z",
    channel: "mail",
    title: "A small surprise",
    body: "When I pin a search for the new large print books and then reopen it at our smaller branch, the list opens on the previous building's location filter. It looks as though we have their stock. Could the feature remember the person but forget the desk? From the east branch, Iris.",
  },
  {
    id: "26edf5af42e197",
    at: "2026-02-16T10:21:00.000Z",
    channel: "chat",
    title: "Incident room",
    body: "Sacha: disabled saved views for partner accounts at 10:18 after the wrong-branch reports. Existing views are still stored. Internal users keep the button. Nobody needs to delete their bookmarks.",
    thread: "5b7a39cb4b545f",
  },
  {
    id: "001ade6b0967ab",
    at: "2026-02-19T12:21:00.000Z",
    channel: "chat",
    title: "On duty",
    body: "Sacha, you're pencilled in for catalogue support Sunday 29 March, from 01:00 until 07:00 UTC. Same six hours even though the clocks change. You're also the one we have down for the Monday library demo abroad. Can you make that work?",
  },
  {
    id: "fd8fe039ca252a",
    at: "2026-02-13T19:12:00.000Z",
    channel: "mail",
    title: "Pilot handout",
    body: "Partner librarians, bookmarks are now open to all three test branches. Save as many versions as you like. If you see a grey button when you are on a public terminal, check that your badge has registered. Let the local branch manager know if it persists.",
    arrived: "2026-02-21T07:30:00.000Z",
  },
  {
    id: "4ea69beeb657f9",
    at: "2026-02-21T17:13:00.000Z",
    channel: "mail",
    title: "Travel desk",
    body: "We've held a standard return from London to Brussels for the library visit. Out 09:12 Saturday 28 March, back 18:20 on Monday 30 March. Total £186 on the company card. Tell us now if you want to move the return, changes after ticketing are at cost.",
  },
  {
    id: "5208acd8506aeb",
    at: "2026-02-23T09:09:00.000Z",
    channel: "calendar",
    title: "Home after the library demo",
    body: "Brussels to London on Monday 30 March. Leave the venue by 16:30, train 18:20 local. Reserved seat 32, coach six. Carry the printed workshop passes back for Noor.",
  },
  {
    id: "07c99e2ac0507b",
    at: "2026-02-23T15:28:00.000Z",
    channel: "calendar",
    title: "Watch the help desk",
    body: "Recurring shift on Sundays, 01:00–07:00 London time. Sacha first call, Noor backup. Calendar series created in January. Ask the rota owner about clock changes.",
  },
  {
    id: "0d476b6a0a6c5c",
    at: "2026-02-26T10:35:00.000Z",
    channel: "chat",
    title: "Iris, product",
    body: "I can pick up the first two hours of that Sunday watch for you if you take my breakfast slot on the following Saturday. I'll already be up for the airport run.",
    thread: "f05703bd73fc00",
  },
  {
    id: "fd8f4b066ddf8a",
    at: "2026-02-26T11:04:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "yes to swapping. I'll do breakfast on 4 April. UTC on the sheet this time please!",
    thread: "f05703bd73fc00",
    replyTo: "0d476b6a0a6c5c",
  },
  {
    id: "20c9cc8fe4fa40",
    at: "2026-02-26T11:10:00.000Z",
    channel: "chat",
    title: "Iris, product",
    body: "thank you! owe you a croissant",
  },
  {
    id: "35bc4b5284221d",
    at: "2026-03-03T14:50:00.000Z",
    channel: "files",
    title: "Release sign-off",
    body: "What we checked\n\nStart from the desk at the big east branch, find any title the smaller branch does not have, pin the search and then sign out. Sign back in at the other desk. Check that your account still has the star beside the search. Open it, change the sort order, close the tab, start again. Repeat on a shared terminal with two badges in succession. There should be no change to the result returned by the original desk when the first user goes back there.\n\nWe now discard the old building filter on opening a saved view. QA passed in both catalogue languages. Production rollout needs a separate go-ahead from the partner team. Do not confuse the test result with an enabled feature.",
  },
  {
    id: "f47670e91ee7fa",
    at: "2026-03-04T09:01:00.000Z",
    channel: "mail",
    title: "Welcome to the pilot",
    body: "Hello, Sacha. I’m Iris, the librarian at the east branch. Could we spend an hour looking at the help desk scripts while you're in town? The name is a coincidence, your product lead and I have already compared notes.",
  },
  {
    id: "0b478dd9b70a65",
    at: "2026-03-04T18:19:00.000Z",
    channel: "voice",
    title: "Word from Jules",
    body: "For the demo call a saved view a bewaarde zoekopdracht. Keep plank for an actual shelf of books. If you mean the clickable star next to the search box just call that ster. I keep wanting to say it with an extra syllable.",
  },
  {
    id: "fb1b74aa0f78c6",
    at: "2026-03-06T16:49:00.000Z",
    channel: "chat",
    title: "Noor",
    body: "Agreed with the branches. Bookmarks back on for the east branch on Monday morning, everyone else stays paused until we hear how it goes. Can you make the change, Sacha?",
    thread: "5b7a39cb4b545f",
    replyTo: "26edf5af42e197",
  },
  {
    id: "0e692c3f94e36e",
    at: "2026-03-09T09:05:00.000Z",
    channel: "ledger",
    title: "Change history",
    body: "Saved views reopened for staff at the east pilot branch at 09:04. Other two partner branches remain off. Internal staff unchanged. Export permissions read-only during maintenance.",
  },
  {
    id: "81c9a107cb5ff1",
    at: "2026-03-11T14:10:00.000Z",
    channel: "files",
    title: "Support rota, exceptions",
    body: "Sunday 29 March. Iris from product takes catalogue support 01:00 to 03:00 UTC, Sacha from 03:00 to 07:00 UTC, Noor on standby. Breakfast shift on 4 April moves to Sacha. Calendar series not being regenerated for single swaps.",
  },
  {
    id: "fb2244893e7ef8",
    at: "2026-03-11T15:50:00.000Z",
    channel: "mail",
    title: "Extra practice over lunch?",
    body: "Sacha, I have a school visit on Wednesday the 18th. Could we borrow your lunch hour on the 19th instead for the next language swap and go back to Wednesdays after that? Jules",
  },
  {
    id: "c6143b6e3f3236",
    at: "2026-03-11T15:58:00.000Z",
    channel: "calendar",
    title: "A change for this week",
    body: "One-off language exchange with Jules on Thursday 19 March at 12:30 London time, accepted by both. Replaces 18 March. Next regular slot Wednesday 1 April at 17:30 London time.",
  },
  {
    id: "343db4f71f7cda",
    at: "2026-03-12T20:13:00.000Z",
    channel: "mail",
    title: "Horaires modifiés",
    body: "Votre train de retour du 30 mars à 18 h 20 au départ de Bruxelles est supprimé pour travaux. Réservation transférée au départ de 16 h 50 le même jour. Aucun supplément. Votre billet aller reste valable.",
  },
  {
    id: "579c2b40d2ea8e",
    at: "2026-03-13T08:23:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "If I leave Brussels at 16:50 I can't cover questions after the demo. Asked travel for something later. Can anyone else bring the workshop passes home?",
  },
  {
    id: "188aed53d000cf",
    at: "2026-03-13T08:25:00.000Z",
    channel: "chat",
    title: "Partner support",
    body: "the blue passes or those little folded maps?",
  },
  {
    id: "aa8360ee9d36f0",
    at: "2026-03-16T13:07:00.000Z",
    channel: "mail",
    title: "One night or a long wait?",
    body: "Thanks for waiting while I got a second opinion from the travel desk. We can see a departure just after six on the public timetable but if you click all the way through, the replacement service includes a coach transfer and a long walk between the two stops. That's why it didn't appear when I checked direct trains. I have a provisional hold on a room near the station as a precaution. I can release it without charge until the end of the day.\n\nThe only later direct return for the library booking is 20:10 on Monday with a £24 fare difference. A Tuesday morning service is free but you'd have to book another night. Finance will reimburse the fare difference against a receipt if you choose Monday and pay personally. Which would you prefer?",
    thread: "5ab13e814845a3",
  },
  {
    id: "b0724a47b4c181",
    at: "2026-03-16T13:21:00.000Z",
    channel: "mail",
    title: "Re",
    body: "Please book the late one that same evening. I'll pay the difference myself and claim it back. Sacha",
    thread: "5ab13e814845a3",
    replyTo: "aa8360ee9d36f0",
  },
  {
    id: "0ed66b8a60d5a9",
    at: "2026-03-17T07:59:00.000Z",
    channel: "files",
    title: "Replacement travel coupon",
    body: "Brussels to London, Monday 30 March, depart 20:10 local. Standard, coach eight, seat 23. Fare supplement £24.00 paid on traveller's personal card. Original seat released.",
  },
  {
    id: "041b7d6a9ac0b5",
    at: "2026-03-18T15:34:00.000Z",
    channel: "chat",
    title: "On duty",
    body: "Noor: possible to get the rest of Sacha's shift covered? The hotel desk is pointing out they don't have a private room for calls overnight. I can do the last hour if needed.",
  },
  {
    id: "533bd4d3bb3139",
    at: "2026-02-18T18:25:00.000Z",
    channel: "files",
    title: "Practice cards",
    body: "The old welcome card says “plank” for the place where you pin a favourite search in Dutch. Jules thinks that sounds like a wooden shelf. Bring a screenshot next time, there are too many English words for the same thing.",
    arrived: "2026-03-18T18:08:00.000Z",
  },
  {
    id: "b1b09050db2d7a",
    at: "2026-03-19T13:15:00.000Z",
    channel: "notes",
    title: "After lunch",
    body: "Jules caught me saying the shelf gets updated on every visit. It's the saved search that runs again. He made me tell the story of a book that's there one week and gone the next in about six different tenses.",
  },
  {
    id: "2b482067d7fd60",
    at: "2026-03-19T15:13:00.000Z",
    channel: "chat",
    title: "Noor",
    body: "East happy. no more wrong building. other two next week? nothing agreed yet",
  },
  {
    id: "ab01433d335391",
    at: "2026-03-20T11:08:00.000Z",
    channel: "mail",
    title: "Cover agreed",
    body: "Rota owner here. Noor staying as backup. Dev, our evening duty lead, has agreed to take the entire 03:00–07:00 UTC catalogue block on 29 March from Sacha. Iris keeps the first two hours. No further change to the April breakfast exchange.",
  },
  {
    id: "8972a23115e02b",
    at: "2026-03-22T16:54:00.000Z",
    channel: "chat",
    title: "Noor",
    body: "It's me in seat 32 on the early service now. I can bring the workshop passes on my train, give them to me at coffee. Pleased they found you something after questions.",
  },
  {
    id: "5ad6ae9e3a05f1",
    at: "2026-03-23T18:37:00.000Z",
    channel: "chat",
    title: "Coffee and words",
    body: "Jules: 1 April I have to be at the shop late to help them move the big table. Can we do the same time on the Thursday again? I mean the time from last Thursday, not our usual evening.",
    thread: "78bd63d4ba153b",
  },
  {
    id: "1ea8a51f10fb3c",
    at: "2026-03-23T20:15:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "fine by me, I'll send the invite after the library trip.",
    thread: "78bd63d4ba153b",
    replyTo: "5ad6ae9e3a05f1",
  },
  {
    id: "1cfdd83df40c35",
    at: "2026-03-26T10:44:00.000Z",
    channel: "mail",
    title: "Présentation de lundi",
    body: "Pour la démo de Bruxelles, je vais utiliser le compte de la bibliothèque de l’est. Le comité n’a toujours pas donné son feu vert pour les deux autres sites. Le bouton des favoris doit rester caché chez eux. Noor",
  },
  {
    id: "2074c521c76c21",
    at: "2026-03-27T11:01:00.000Z",
    channel: "notes",
    title: "Quiet space at the hotel",
    body: "Overnight booth bookings for guests go through the night porter. Knock on the blue door behind the lobby aquarium. My morning coffee voucher is in my notebook.",
    deleted: "2026-03-31T15:30:00.000Z",
  },
  {
    id: "0e093d40dfd534",
    at: "2026-03-11T16:23:00.000Z",
    channel: "files",
    title: "First draft for print",
    body: "Desk near the emergency exit. Sunday 29 March, Sacha on catalogue cover from 03:00 UTC after Iris. Keep this list by the phone in case the rota page won't load.",
    arrived: "2026-03-27T13:45:00.000Z",
    deleted: "2026-04-02T17:38:00.000Z",
  },
  {
    id: "b4b89316245a3b",
    at: "2026-03-28T15:37:00.000Z",
    channel: "ledger",
    title: "Card notification",
    body: "Foreign purchase of €24.00, bookshop by the station. One pocket atlas of city trams and a roll of sticky dots. Personal card, £20.81 after conversion.",
  },
  {
    id: "400e9f83e9f350",
    at: "2026-03-28T18:40:00.000Z",
    channel: "chat",
    title: "Direct from Dev",
    body: "I'm on the train, might have to ask you for a hand if it turns into another night in the sidings. Will let you know by midnight if I need cover.",
    thread: "9fc1d59abf635e",
  },
  {
    id: "1bbf9b21b182f8",
    at: "2026-03-28T22:27:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "found a booth at the hotel. let me know either way before I fall asleep",
    thread: "9fc1d59abf635e",
    replyTo: "400e9f83e9f350",
  },
  {
    id: "412a21db0085ec",
    at: "2026-03-28T23:04:00.000Z",
    channel: "chat",
    title: "Direct from Dev",
    body: "Home. Sleep in. I've got the whole four hours.",
    thread: "9fc1d59abf635e",
    replyTo: "1bbf9b21b182f8",
  },
  {
    id: "af6f244050e508",
    at: "2026-03-28T23:07:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "excellent. pillow here I come",
  },
  {
    id: "9526d52eb9165d",
    at: "2026-03-29T07:09:00.000Z",
    channel: "files",
    title: "Handoff report",
    body: "Sunday catalogue queue. Iris through 03:00 UTC, Dev through 07:00 UTC. One call from the pilot about how to save a view, referred to Noor for Monday. No interruptions to overnight cover.",
  },
  {
    id: "2762b00e916241",
    at: "2026-03-31T08:35:00.000Z",
    channel: "calendar",
    title: "Words over lunch",
    body: "Thursday 2 April with Jules at 12:30 London time. We each bring a book with a bright cover. Resumes alternate Wednesdays on 15 April.",
  },
  {
    id: "38f93c0bb0b6ff",
    at: "2026-03-31T10:22:00.000Z",
    channel: "files",
    title: "Travel expenses",
    body: "Brussels, local bus to venue £6 and change to return train £24. Claim £30, receipts attached. No claim for original ticket paid by travel desk. Sacha.",
  },
  {
    id: "74169d108fadb4",
    at: "2026-04-01T14:27:00.000Z",
    channel: "mail",
    title: "Claim review",
    body: "Your £30 reimbursement is approved. The supplement and bus fare will appear as separate credits. If you have other outstanding items please allow a few working days for them to appear.",
  },
  {
    id: "793789c54c0c9b",
    at: "2026-04-02T12:16:00.000Z",
    channel: "chat",
    title: "Jules",
    body: "how was my cookbook review in English? you looked hungry so it must've worked",
  },
  {
    id: "55fea55f41c915",
    at: "2026-04-02T13:11:00.000Z",
    channel: "ledger",
    title: "Change history",
    body: "Saved views active for all three partner branches again from 14:10 local time. Existing bookmarks retained. Scheduled exports still restricted to managers.",
  },
  {
    id: "581936954f8bb4",
    at: "2026-04-03T14:41:00.000Z",
    channel: "mail",
    title: "Thanks for translating",
    body: "Noor: partner demo went so well we'd like to borrow the bilingual welcome card. Did the bookshop chap ever settle on the Dutch words for the star and for the shelf? We need to print by Thursday. There is one final page where we show the start of a new search and the library card sign-in side by side. When the photographer came in we had the library assistant’s fingers all over the search box so there's a rather larger star than in real life. We could do the shot again if you think it'll confuse people, though the east branch has been quiet about it.",
  },
  {
    id: "4f535928d4d3a9",
    at: "2026-04-04T09:43:00.000Z",
    channel: "voice",
    title: "Walking home",
    body: "Breakfast support done. Sacha for Iris on the fourth, one call about thumbnails and three about library card photos. I think the word breakfast means tea from the machine.",
  },
  {
    id: "3bd02b8b38654b",
    at: "2026-04-06T11:09:00.000Z",
    channel: "ledger",
    title: "Current account",
    body: "Company expenses, bus in Brussels, +£6.00 posted. Train supplement £24.00 scheduled for next pay run. Available balance excludes scheduled credits.",
  },
  {
    id: "e0c43a8ad92bb8",
    at: "2026-04-10T16:24:00.000Z",
    channel: "ledger",
    title: "Current account",
    body: "Company expenses, Brussels rail supplement, +£24.00 posted. Message from payer, rescheduled return. No fees.",
  },
];

export const officeQuestions: StreamQuestion[] = [
  {
    id: "d97fe4dcc78018",
    asOf: "2026-02-06T14:51:00.000Z",
    kind: "joint",
    question:
      "Are the “favourites” Noor mentioned a collection of books or an email I get every week?",
    answer:
      "Neither. Noor means keeping a place in a catalogue search. Saved views remember filters and ordering and rerun the search. A shelf is a fixed list and scheduled emails are separate.",
    evidence: [
      { id: "fce458bd109d2a", anchor: "keep their place in a catalogue search" },
      { id: "21575ff248953b", anchor: "remembers filters and sort order" },
    ],
  },
  {
    id: "12df57c1501141",
    asOf: "2026-02-13T14:01:00.000Z",
    kind: "native",
    question: "Which pilot libraries actually have the saved search button switched on?",
    answer: "All three pilot branches. It was enabled for their staff on Friday.",
    evidence: [
      { id: "c6b00acc635655", anchor: "Enabled for all staff of the three pilot branches" },
    ],
  },
  {
    id: "588a469691d5d8",
    asOf: "2026-02-22T11:54:00.000Z",
    kind: "history",
    question: "Which pilot libraries actually have the saved search button switched on?",
    answer:
      "None. The handout announcing access predates the wrong-branch incident. Sacha disabled saved views for all partner accounts while leaving internal access intact.",
    evidence: [
      { id: "fd8fe039ca252a", anchor: "open to all three test branches" },
      { id: "26edf5af42e197", anchor: "disabled saved views for partner accounts" },
    ],
  },
  {
    id: "5e50415289ff1b",
    asOf: "2026-03-05T13:06:00.000Z",
    kind: "joint",
    question:
      "What made the pinned searches look like they had books they didn’t, and what did QA check?",
    answer:
      "A previous building’s location filter made another branch’s stock appear local. Opening a saved view now clears that filter. QA checked reopening across branches, changing the sort order and using successive badges on a shared terminal. The checks passed in both catalogue languages.",
    evidence: [
      { id: "bdcc4687b94f09", anchor: "previous building's location filter" },
      { id: "35bc4b5284221d", anchor: "discard the old building filter" },
    ],
  },
  {
    id: "2f85f7ff60e4d1",
    asOf: "2026-03-08T16:10:00.000Z",
    kind: "joint",
    question: "Which pilot libraries actually have the saved search button switched on?",
    answer:
      "None confirmed back on yet. The partner switch was turned off. Reopening for the east branch is agreed for Monday morning, still in the future.",
    evidence: [
      {
        id: "21575ff248953b",
        anchor: "Working name for the feature is bookmarks. In customer copy use saved views",
      },
      { id: "26edf5af42e197", anchor: "disabled saved views" },
      { id: "fb1b74aa0f78c6", anchor: "east branch on Monday morning" },
    ],
  },
  {
    id: "9c5f744b28044e",
    asOf: "2026-03-13T12:12:00.000Z",
    kind: "native",
    question: "Which part of catalogue support on the clock change Sunday is still mine, in UTC?",
    answer:
      "Sacha has 03:00–07:00 UTC on 29 March. Iris covers the first two hours under the swap.",
    evidence: [{ id: "81c9a107cb5ff1", anchor: "Sacha from 03:00 to 07:00 UTC" }],
  },
  {
    id: "1178ecfd6ca092",
    asOf: "2026-03-14T13:22:00.000Z",
    kind: "ambiguous",
    question: "What did Iris want me to do for her?",
    answer:
      "Which one do you mean? The product lead proposed trading early Sunday cover for breakfast support. The east branch librarian wanted an hour on help desk scripts during the visit.",
    evidence: [
      { id: "0d476b6a0a6c5c", anchor: "take my breakfast slot" },
      { id: "f47670e91ee7fa", anchor: "Iris, the librarian at the east branch" },
    ],
  },
  {
    id: "387c733d595499",
    asOf: "2026-03-14T16:05:00.000Z",
    kind: "multilingual",
    question:
      "¿A qué hora sale mi tren de vuelta de Bruselas del lunes? ¿Puedo quedarme a las preguntas?",
    answer:
      "The booked departure is now 16:50, replacing 18:20. Sacha says that is too early for questions. A later train has been requested but not confirmed.",
    evidence: [
      { id: "343db4f71f7cda", anchor: "départ de 16 h 50" },
      { id: "579c2b40d2ea8e", anchor: "can't cover questions after the demo" },
    ],
  },
  {
    id: "9adeb0b86980e8",
    asOf: "2026-03-20T18:00:00.000Z",
    kind: "joint",
    question:
      "For my library demo, how did Jules say to distinguish a rerun of a query from a static row of books in Dutch?",
    answer:
      "Use bewaarde zoekopdracht for a saved view, which reruns the search. Use plank for the actual shelf of books.",
    evidence: [
      { id: "21575ff248953b", anchor: "runs the search again" },
      { id: "0b478dd9b70a65", anchor: "a saved view a bewaarde zoekopdracht" },
    ],
  },
  {
    id: "669b294c8767b6",
    asOf: "2026-03-24T13:58:00.000Z",
    kind: "multilingual",
    question:
      "¿A qué hora sale mi tren de vuelta de Bruselas del lunes? ¿Puedo quedarme a las preguntas?",
    answer:
      "20:10 local on Monday 30 March, with time for the questions. Noor is on the earlier service.",
    evidence: [
      { id: "0ed66b8a60d5a9", anchor: "depart 20:10 local" },
      { id: "8972a23115e02b", anchor: "found you something after questions" },
    ],
  },
  {
    id: "ca9e2884f72f6c",
    asOf: "2026-03-25T09:06:00.000Z",
    kind: "joint",
    question:
      "When am I speaking with Jules instead of our first April evening? He said the same time as last Thursday.",
    answer:
      "Thursday 2 April at 12:30 London time. Jules suggested Thursday instead of 1 April at the one-off March lunch time. Sacha agreed.",
    evidence: [
      { id: "c6143b6e3f3236", anchor: "Thursday 19 March at 12:30 London time" },
      { id: "5ad6ae9e3a05f1", anchor: "the time from last Thursday" },
      { id: "1ea8a51f10fb3c", anchor: "fine by me" },
    ],
  },
  {
    id: "fc2eab63111f86",
    asOf: "2026-03-27T09:00:00.000Z",
    kind: "multilingual",
    question: "Which pilot libraries actually have the saved search button switched on?",
    answer: "Only the east branch. The two others remain paused pending approval.",
    evidence: [
      { id: "0e692c3f94e36e", anchor: "reopened for staff at the east pilot branch" },
      { id: "1cfdd83df40c35", anchor: "pas donné son feu vert pour les deux autres sites" },
    ],
  },
  {
    id: "c62b4797b31c82",
    asOf: "2026-03-27T10:55:00.000Z",
    kind: "joint",
    question:
      "What carriage and seat should I look for on the way home from the library demo? Who has my old seat number?",
    answer:
      "The replacement is coach eight, seat 23. Sacha originally had seat 32, which Noor now has on the earlier train.",
    evidence: [
      { id: "0ed66b8a60d5a9", anchor: "coach eight, seat 23" },
      { id: "5208acd8506aeb", anchor: "Reserved seat 32" },
      { id: "8972a23115e02b", anchor: "me in seat 32" },
    ],
  },
  {
    id: "3cf0f15b197d0f",
    asOf: "2026-03-28T13:52:00.000Z",
    kind: "joint",
    question:
      "Will the account Noor picked for the Monday demo let me pin a search? Does that also let me send weekly files to everyone?",
    answer:
      "The east branch account can use saved views. That does not grant scheduled exports, which require a manager account. The demo account’s manager status is unknown.",
    evidence: [
      { id: "1cfdd83df40c35", anchor: "compte de la bibliothèque de l’est" },
      { id: "0e692c3f94e36e", anchor: "reopened for staff at the east pilot branch" },
      { id: "21575ff248953b", anchor: "need a manager account" },
    ],
  },
  {
    id: "5d356a9ce8d0c8",
    asOf: "2026-03-28T15:00:00.000Z",
    kind: "history",
    question: "Which part of catalogue support on the clock change Sunday is still mine, in UTC?",
    answer:
      "None. The rota owner moved Sacha’s 03:00–07:00 UTC block to Dev. The printed draft predates the change. Iris keeps the first two hours.",
    evidence: [
      { id: "ab01433d335391", anchor: "entire 03:00–07:00 UTC catalogue block" },
      { id: "0e093d40dfd534", anchor: "Sacha on catalogue cover from 03:00 UTC" },
    ],
  },
  {
    id: "cf3dc2eb3c91bf",
    asOf: "2026-03-28T21:53:00.000Z",
    kind: "paraphrase",
    question: "Who at the hotel can reserve a private booth overnight, and where do I go?",
    answer: "The night porter. Knock on the blue door behind the lobby aquarium.",
    evidence: [{ id: "2074c521c76c21", anchor: "go through the night porter" }],
  },
  {
    id: "8c85b2f6796d0f",
    asOf: "2026-03-28T23:48:00.000Z",
    kind: "joint",
    question: "Did the night train scare put me back on the Sunday shift or can I sleep in?",
    answer:
      "Sleep in. Dev had the four-hour handoff and confirmed getting home and taking all four hours after the train scare.",
    evidence: [
      { id: "ab01433d335391", anchor: "Dev, our evening duty lead" },
      { id: "400e9f83e9f350", anchor: "another night in the sidings" },
      { id: "412a21db0085ec", anchor: "I've got the whole four hours" },
    ],
  },
  {
    id: "36e445420a74b9",
    asOf: "2026-03-29T13:04:00.000Z",
    kind: "joint",
    question:
      "Did the overnight desk swap actually leave me free, and who is picking up the query about favourites from that shift?",
    answer:
      "Yes. Sacha’s block went to Dev, who worked it. The query about saving a view was referred to Noor for Monday. That feature is called favourites in the partner request.",
    evidence: [
      { id: "ab01433d335391", anchor: "catalogue block on 29 March from Sacha" },
      { id: "9526d52eb9165d", anchor: "referred to Noor for Monday" },
      { id: "fce458bd109d2a", anchor: "untangle “favourites”" },
    ],
  },
  {
    id: "84d31cf3c94726",
    asOf: "2026-03-30T15:44:00.000Z",
    kind: "joint",
    question:
      "Who actually worked the first hours of the Sunday watch, and do I still owe the breakfast swap?",
    answer:
      "Iris worked through 03:00 UTC on 29 March. Sacha still owes the 4 April breakfast slot, unchanged when Dev took the rest of Sunday.",
    evidence: [
      { id: "9526d52eb9165d", anchor: "Iris through 03:00 UTC" },
      { id: "81c9a107cb5ff1", anchor: "Breakfast shift on 4 April moves to Sacha" },
      { id: "ab01433d335391", anchor: "No further change to the April breakfast exchange" },
    ],
  },
  {
    id: "dd5bc0eca8a9d4",
    asOf: "2026-04-01T08:00:00.000Z",
    kind: "absent",
    question: "Who at the hotel can reserve a private booth overnight, and where do I go?",
    answer: "The booking contact and directions are unknown.",
    evidence: [],
  },
  {
    id: "17c605b83782ab",
    asOf: "2026-04-03T08:51:00.000Z",
    kind: "native",
    question: "Which pilot libraries actually have the saved search button switched on?",
    answer: "All three partner branches have access again.",
    evidence: [{ id: "55fea55f41c915", anchor: "active for all three partner branches again" }],
  },
  {
    id: "29881517f5461f",
    asOf: "2026-04-03T09:52:00.000Z",
    kind: "native",
    question:
      "Did the fix erase people's existing bookmarks or give ordinary branch staff the right to schedule exports?",
    answer:
      "Neither. Existing bookmarks were retained and scheduled exports remain managers-only after all three branches reopened.",
    evidence: [
      {
        id: "55fea55f41c915",
        anchor: "Existing bookmarks retained. Scheduled exports still restricted to managers",
      },
    ],
  },
  {
    id: "1475c3c33418e4",
    asOf: "2026-04-03T18:06:00.000Z",
    kind: "native",
    question: "When does the regular midweek book chat resume after those two lunches?",
    answer: "Wednesday 15 April, when the alternate Wednesday schedule resumes.",
    evidence: [{ id: "2762b00e916241", anchor: "Resumes alternate Wednesdays on 15 April" }],
  },
  {
    id: "cb74c9228c1fe1",
    asOf: "2026-04-04T12:33:00.000Z",
    kind: "joint",
    question:
      "What pair of words should I send Noor in reply to her note about the bilingual welcome card?",
    answer:
      "Noor asked for the star and shelf. Jules gave ster for the clickable star and plank for a shelf of books.",
    evidence: [
      { id: "581936954f8bb4", anchor: "Dutch words for the star and for the shelf" },
      { id: "0b478dd9b70a65", anchor: "just call that ster" },
    ],
  },
  {
    id: "101489deb37777",
    asOf: "2026-04-04T15:26:00.000Z",
    kind: "history",
    question:
      "Who actually worked the first hours of the Sunday watch, and do I still owe the breakfast swap?",
    answer:
      "Iris worked the first hours through 03:00 UTC. Sacha has now covered breakfast on the fourth, so that swap is fulfilled.",
    evidence: [
      { id: "9526d52eb9165d", anchor: "Iris through 03:00 UTC" },
      { id: "4f535928d4d3a9", anchor: "Breakfast support done" },
    ],
  },
  {
    id: "0694e4aafbfc8a",
    asOf: "2026-04-05T11:17:00.000Z",
    kind: "ambiguous",
    question: "That 24 on my own card for the Brussels trip, what was it for?",
    answer:
      "Which currency? £24 was the change to the return train. €24 bought a tram atlas and sticky dots and converted to £20.81.",
    evidence: [
      { id: "0ed66b8a60d5a9", anchor: "£24.00 paid on traveller's personal card" },
      { id: "b4b89316245a3b", anchor: "Foreign purchase of €24.00" },
    ],
  },
  {
    id: "7286c25c02fcf4",
    asOf: "2026-04-05T11:22:00.000Z",
    kind: "absent",
    question: "What was the title of the cookbook Jules reviewed in English at our April lunch?",
    answer: "The cookbook's title is not recorded.",
    evidence: [],
  },
  {
    id: "bfbed056638fa5",
    asOf: "2026-04-06T12:00:00.000Z",
    kind: "joint",
    question:
      "How much of my approved Brussels travel claim has actually hit my account and how much is still due?",
    answer:
      "Of the approved £30, only £6 for the bus has posted. The remaining £24 rail supplement is scheduled.",
    evidence: [
      { id: "74169d108fadb4", anchor: "£30 reimbursement is approved" },
      { id: "3bd02b8b38654b", anchor: "+£6.00 posted" },
    ],
  },
  {
    id: "f5093557a995d8",
    asOf: "2026-04-11T09:00:00.000Z",
    kind: "joint",
    question:
      "How much of my approved Brussels travel claim has actually hit my account and how much is still due?",
    answer: "All £30 has posted. £6 for the bus plus £24 for rail leaves nothing outstanding.",
    evidence: [
      { id: "74169d108fadb4", anchor: "£30 reimbursement is approved" },
      { id: "3bd02b8b38654b", anchor: "+£6.00 posted" },
      { id: "e0c43a8ad92bb8", anchor: "+£24.00 posted" },
    ],
  },
];
