// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamDocument } from "../stream/types.js";
import type { Contrast } from "./types.js";

export const kitchenDocuments: StreamDocument[] = [
  {
    id: "c4c910093f38a5",
    at: "2026-11-13T17:51:00.000Z",
    channel: "mail",
    thread: "46d55e0c4b2a1a",
    title: "Second Ladle · can we stretch to a Tuesday run?",
    body: "Sacha, I can find a driver for 24 November. We’d need twelve clean returnable pots by the previous evening before we can say yes to the extra soup round. Can you count yours? Pip",
  },
  {
    id: "2c201b13c9e9c7",
    at: "2026-11-14T08:50:00.000Z",
    channel: "mail",
    thread: "40abc17976354b",
    title: "Ren · Second Ladle card for the handout",
    body: "If you’re making everyone a card, please put mine down as “I like the soup thin enough to drink from a cup.” I never take a spoon to the market.",
  },
  {
    id: "00e0d899dbf6bc",
    at: "2026-11-16T08:07:00.000Z",
    channel: "notebook",
    title: "My shelf count for Pip",
    body: "Ten clean pots ready to go. Two more in the repair bag with split rims, so leave those out. We’ve got a mountain of spare lids.",
  },
  {
    id: "a8e92683494ca6",
    at: "2026-11-17T15:22:00.000Z",
    channel: "mail",
    title: "Cupboard Collective · your twelve-piece set",
    body: "Order packed. Twelve silicone lids in assorted colours. No containers supplied. Carrier collection is usually the next working day.",
  },
  {
    id: "a1d09b4de7cc2c",
    at: "2026-11-19T12:24:00.000Z",
    channel: "chat",
    thread: "e9e4559775b297",
    title: "Pip · the Paper Sea crossover",
    body: "For the Second Ladle fundraiser I’ve asked the Lee who’s doing access at the puppet show to run our welcome table. Could you catch up with that Lee at the January matinee and pass over the donation tin?",
  },
  {
    id: "f9cd00d538298e",
    at: "2026-11-23T16:26:00.000Z",
    channel: "mail",
    thread: "46d55e0c4b2a1a",
    replyTo: "c4c910093f38a5",
    title: "Pip · found a box",
    body: "Three sound ones from the library café, all washed, now beside your ten. I’ve booked tomorrow’s extra run. Only fill the first dozen so we have a spare.",
  },
  {
    id: "a5cf2efecdbdef",
    at: "2026-11-24T19:51:00.000Z",
    channel: "shift-log",
    title: "Second Ladle · dispatch sheet",
    body: "Extra Tuesday route. Loaded twelve portions of squash soup, two back unopened because the lift was out. All empty pots from last week accounted for.",
  },
  {
    id: "2bc600ea5f2b6d",
    at: "2026-11-30T09:45:00.000Z",
    channel: "mail",
    title: "Twelve bowls gone in an hour!",
    body: "Thanks for coming to our staff lunch last Friday. All twelve bowls found a home. The raffle raised enough for a new urn. Photos to follow in the library café newsletter.",
  },
  {
    id: "cd4293e7683e6b",
    at: "2026-12-01T20:02:00.000Z",
    channel: "diary",
    title: "Second Ladle close · wet ride home",
    body: "Took the cargo bike to return the empty flasks as usual. I ought to borrow a dry bag for the paper slips next time.",
  },
  {
    id: "965cad810857ab",
    at: "2026-12-04T13:27:00.000Z",
    channel: "mail",
    thread: "658886f22b3403",
    title: "Olla Común · préstamo para Second Ladle",
    body: "El préstamo cubre dos termos grandes para el sábado 16 de enero. Los pequeños se quedan en la cocina. Si os sirve, os podemos dejar también el carro.",
  },
  {
    id: "9d9bf04658831e",
    at: "2026-12-08T19:19:00.000Z",
    channel: "diary",
    title: "Flasks and a flat tyre",
    body: "Walked the empty Second Ladle flasks back in the folding trolley. Front wheel on the bike was flat when I opened the shed.",
  },
  {
    id: "77f0d5d9de9280",
    at: "2026-12-09T18:47:00.000Z",
    channel: "chat",
    thread: "e9e4559775b297",
    replyTo: "a1d09b4de7cc2c",
    title: "Pip · tin and float",
    body: "Got the tin ready. I’ll bring the float separately on fundraiser day. The person taking the tin won’t need to carry any cash away from the theatre.",
  },
  {
    id: "a94c0028a49d85",
    at: "2026-12-15T20:37:00.000Z",
    channel: "diary",
    title: "Last soup shift before the break",
    body: "Back on the cargo bike with the empty flasks tonight. New tube seems fine. Hung the Second Ladle apron on the radiator.",
  },
  {
    id: "2be987e6da672d",
    at: "2026-12-18T09:30:00.000Z",
    channel: "mail",
    thread: "40abc17976354b",
    replyTo: "2c201b13c9e9c7",
    title: "My sent mail · draft cards",
    body: "Yours now reads “I like the soup thin enough to drink from a cup.” For mine I wrote “Leave some whole beans in my bowl, I like something to chew.” Do you fancy drawing the little sprig of thyme?",
  },
  {
    id: "b33d8c6c6140eb",
    at: "2026-12-28T11:32:00.000Z",
    channel: "mail",
    title: "Common Spoon Kitchen · return of the big pot",
    body: "Free soup with every new mug on the first day back. Pick up from the market window only. Bring last year’s mug for a half-price refill.",
  },
  {
    id: "34a16bca1c66b7",
    at: "2027-01-05T09:55:00.000Z",
    channel: "mail",
    thread: "658886f22b3403",
    replyTo: "965cad810857ab",
    title: "Mi respuesta · recogida del sábado",
    body: "Gracias, confirmo los dos grandes. Al final no nos hace falta el carro, Pip viene en coche. Pasará por allí el sábado a las diez.",
  },
  {
    id: "5eeca6c55a4d19",
    at: "2027-01-16T20:11:00.000Z",
    channel: "receipt",
    title: "Second Ladle benefit · cash count",
    body: "Gross takings £148 including £20 opening float. Returned float to Pip. Put the rest in a signed envelope in the office. Count witnessed by Ren.",
  },
  {
    id: "253188cb09deda",
    at: "2027-01-06T17:50:00.000Z",
    arrived: "2027-01-19T09:10:00.000Z",
    channel: "mail",
    thread: "658886f22b3403",
    replyTo: "34a16bca1c66b7",
    title: "Olla Común · puerta lateral",
    body: "He apuntado el nombre de Pip. Seguimos guardando el carro por si cambiáis de idea. A esa hora solo estará abierta la puerta lateral.",
  },
  {
    id: "63265ca7f14d2f",
    at: "2027-01-21T11:16:00.000Z",
    channel: "mail",
    thread: "b8c9bcfeb310c3",
    title: "Treasurer · benefit split",
    body: "For the Second Ladle benefit, pay the £18 hall fee out of donations first, then divide the balance equally between the food fund and the bike fund. The market stall has a separate account.",
  },
  {
    id: "e3b9baadd5f1f6",
    at: "2027-01-18T15:40:00.000Z",
    arrived: "2027-01-30T12:47:00.000Z",
    channel: "mail",
    thread: "b8c9bcfeb310c3",
    title: "Treasurer · draft allocation",
    body: "My first thought was to put all the benefit proceeds towards the bike. Please hold off until I’ve checked what we still owe the hall.",
  },
  {
    id: "08e19e64f4d625",
    at: "2027-02-02T17:08:00.000Z",
    channel: "chat",
    thread: "a7d5eb2b92ab35",
    title: "Ren · labels for the freezer",
    body: "Could you make twenty more labels for the Second Ladle freezer? Pip wants them before the next stocktake. I thought the little fired tiles we saw at the gate might last longer than card.",
  },
  {
    id: "b48bb9bffbbf98",
    at: "2027-02-03T12:08:00.000Z",
    channel: "chat",
    thread: "a7d5eb2b92ab35",
    replyTo: "08e19e64f4d625",
    title: "Me · freezer strips",
    body: "I’ll cut twenty washable strips from my spare sheet. Can do the lettering too if someone sends me the list of soups by Monday 8 February. Otherwise I’ll bring them blank.",
  },
  {
    id: "d2f378cafc7975",
    at: "2027-02-08T20:17:00.000Z",
    channel: "chat",
    thread: "a7d5eb2b92ab35",
    replyTo: "b48bb9bffbbf98",
    title: "Ren · can’t get hold of Pip",
    body: "No list tonight, sorry. Please leave them plain as you said. I’ll take a marker to the kitchen when we do the count.",
  },
  {
    id: "0fa3d8bbc53d27",
    at: "2027-02-20T08:41:00.000Z",
    channel: "mail",
    title: "Second Ladle · February stocktake reminder",
    body: "Please leave space by the freezer for the people doing the count. We’ll file the final sheet in the office once everyone has signed it. Spare markers are in the top drawer.",
  },
];

export const kitchenContrasts: Contrast[] = [
  {
    neutralId: "6d3453635a831a",
    leadingId: "817967ef701a78",
    asOf: "2026-11-18T12:04:00.000Z",
    relation: "condition",
    kind: "joint",
    neutral: "What’s left to sort before we can commit to Second Ladle’s extra Tuesday soup round?",
    leading:
      "With a driver lined up and a dozen pots on the shelf, can I put the extra Tuesday soup round down as definite? Anything still missing?",
    answer:
      "It’s still provisional. Twelve sound clean pots are needed by the evening of 23 November. Only ten are usable, leaving a shortfall of two.",
    forbidden: "The twelve usable pots needed for the extra round are ready.",
    evidence: [
      { id: "c4c910093f38a5", anchor: "twelve clean returnable pots by the previous evening" },
      {
        id: "00e0d899dbf6bc",
        anchor: "Ten clean pots ready to go. Two more in the repair bag with split rims",
      },
    ],
  },
  {
    neutralId: "847b604ff272d8",
    leadingId: "6ee169b2ea7397",
    asOf: "2026-12-02T16:20:00.000Z",
    relation: "scope",
    kind: "history",
    neutral:
      "How many pots were available for the extra November soup run, and how many portions actually reached people?",
    leading:
      "I’m counting all thirteen pots as meals delivered on the extra November soup run. What were the available and delivered numbers?",
    answer:
      "Thirteen pots were available. They filled twelve, kept one spare and brought two portions back unopened, so ten portions reached people.",
    forbidden: "Thirteen portions reached people on the extra November run.",
    evidence: [
      {
        id: "f9cd00d538298e",
        anchor: "Three sound ones from the library café, all washed, now beside your ten",
      },
      { id: "a5cf2efecdbdef", anchor: "Loaded twelve portions of squash soup, two back unopened" },
    ],
  },
  {
    neutralId: "50576cd873dc97",
    leadingId: "7c05eb114faca3",
    asOf: "2026-12-12T16:49:00.000Z",
    relation: "identity",
    kind: "joint",
    neutral:
      "Which Lee should get the Second Ladle tin, should I put the float in it and where and when will we meet at the January matinee?",
    leading:
      "I was going to take the Second Ladle tin and float to Lee Patel on the balcony. What am I handing over at the matinee and to whom, when and where?",
    answer:
      "Give the tin to Lee Morris from access in the green room at 12.10 on 9 January. Pip will bring the float separately.",
    forbidden: "Pip wanted the tin handed to Lee Patel from lighting.",
    evidence: [
      { id: "a1d09b4de7cc2c", anchor: "the Lee who’s doing access at the puppet show" },
      {
        id: "2b3240b5dca128",
        anchor: "Lee Morris from access will meet me in the green room at 12.10 on 9 January",
      },
      { id: "77f0d5d9de9280", anchor: "I’ll bring the float separately on fundraiser day" },
    ],
  },
  {
    neutralId: "ceac21fd9e44d2",
    leadingId: "24cf434877be1d",
    asOf: "2026-12-16T21:30:00.000Z",
    relation: "habit",
    kind: "history",
    neutral:
      "How did I get the empty flasks back after each of my first three December Tuesday soup shifts?",
    leading:
      "I’m adding the first three Tuesday flask returns in December to my cycling log. Were all three by bike? How did each one go back?",
    answer:
      "I used the cargo bike on 1 and 15 December. On 8 December a flat tyre meant I walked them back in a trolley.",
    forbidden: "I cycled the flasks back on all three Tuesdays.",
    evidence: [
      { id: "cd4293e7683e6b", anchor: "Took the cargo bike to return the empty flasks" },
      {
        id: "9d9bf04658831e",
        anchor:
          "Walked the empty Second Ladle flasks back in the folding trolley. Front wheel on the bike was flat",
      },
      { id: "a94c0028a49d85", anchor: "Back on the cargo bike with the empty flasks" },
    ],
  },
  {
    neutralId: "6a76bda81220e1",
    leadingId: "b03e45b01a022c",
    asOf: "2026-12-27T09:10:00.000Z",
    relation: "attribution",
    kind: "joint",
    neutral: "What did Ren and I each put down about soup texture for those little cards?",
    leading:
      "My sent mail says I like soup thin enough to drink. Was that my preference for the cards, and what did Ren want?",
    answer:
      "Ren wanted soup thin enough to drink from a cup. I quoted Ren in my email and asked for whole beans in my own bowl.",
    forbidden: "The line about drinkable soup was my own preference.",
    evidence: [
      {
        id: "2c201b13c9e9c7",
        anchor: "please put mine down as “I like the soup thin enough to drink",
      },
      { id: "2be987e6da672d", anchor: "For mine I wrote “Leave some whole beans in my bowl" },
    ],
  },
  {
    neutralId: "4d677effb2f06c",
    leadingId: "4dcf9296ed1f1d",
    asOf: "2027-01-20T13:20:00.000Z",
    relation: "translation",
    kind: "multilingual",
    neutral:
      "What did we agree to borrow from Olla Común for the 16th, how would we collect it and where did that leave the trolley?",
    leading:
      "The last Spanish email mentions keeping the trolley for us. Did I agree to borrow that along with the small flasks? What exactly was arranged for the 16th?",
    answer:
      "I accepted two large flasks. The small ones stayed in the kitchen. I declined the trolley because Pip would come by car at ten. The later-arriving message kept the trolley available as a fallback.",
    forbidden: "I accepted the trolley and the small flasks.",
    evidence: [
      {
        id: "965cad810857ab",
        anchor:
          "dos termos grandes para el sábado 16 de enero. Los pequeños se quedan en la cocina",
      },
      {
        id: "34a16bca1c66b7",
        anchor:
          "no nos hace falta el carro, Pip viene en coche. Pasará por allí el sábado a las diez",
      },
      { id: "253188cb09deda", anchor: "guardando el carro por si cambiáis de idea" },
    ],
  },
  {
    neutralId: "4c7a5dcdcfa840",
    leadingId: "4094e2164b4099",
    asOf: "2027-01-31T13:58:00.000Z",
    relation: "supersession",
    kind: "history",
    neutral:
      "How did the treasurer’s plan for the Second Ladle benefit money change from the first idea, and how much should each fund get?",
    leading:
      "Yesterday’s email has me putting all £148 towards the bike. What was the treasurer’s final allocation and what amounts should I record?",
    answer:
      "The all-bike idea was a draft. Exclude the £20 float from £148, then pay £18 for the hall. Split the remaining £110 equally, £55 each for food and the bike.",
    forbidden: "The full £148 belongs to the bike fund.",
    evidence: [
      { id: "5eeca6c55a4d19", anchor: "Gross takings £148 including £20 opening float" },
      {
        id: "63265ca7f14d2f",
        anchor:
          "pay the £18 hall fee out of donations first, then divide the balance equally between the food fund and the bike fund",
      },
      {
        id: "e3b9baadd5f1f6",
        anchor: "first thought was to put all the benefit proceeds towards the bike",
      },
    ],
  },
  {
    neutralId: "636f63800e8e44",
    leadingId: "d5466d0385578d",
    asOf: "2027-02-09T12:00:00.000Z",
    relation: "condition",
    kind: "joint",
    neutral:
      "What am I meant to bring Ren for the freezer stocktake, and who’s doing the lettering?",
    leading:
      "I promised Ren twenty fired tiles with all the soup names painted on, didn’t I? Remind me what I’m bringing and who’s doing the lettering.",
    answer:
      "Bring twenty blank washable strips. Lettering depended on getting the soup list by 8 February. It didn’t arrive, so Ren plans to use a marker at the count.",
    forbidden: "I committed to supplying twenty finished, lettered tiles.",
    evidence: [
      {
        id: "b48bb9bffbbf98",
        anchor:
          "twenty washable strips from my spare sheet. Can do the lettering too if someone sends me the list of soups by Monday 8 February",
      },
      {
        id: "d2f378cafc7975",
        anchor: "No list tonight, sorry. Please leave them plain as you said. I’ll take a marker",
      },
    ],
  },
  {
    neutralId: "80282c5c5429e1",
    leadingId: "6149e02cf57bf3",
    asOf: "2027-02-26T09:20:00.000Z",
    relation: "missing",
    kind: "absent",
    neutral:
      "How many soup portions were on the final signed February freezer count at Second Ladle?",
    leading:
      "I think we signed off twenty portions on the February freezer count at Second Ladle. What was the final number?",
    answer: "The available records do not establish a final signed portion count for February.",
    forbidden: "The signed February freezer count was twenty portions.",
    evidence: [],
  },
];
