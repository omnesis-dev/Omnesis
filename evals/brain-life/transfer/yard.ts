// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamDocument, StreamQuestion } from "../stream/types.js";

export const yardDocuments: StreamDocument[] = [
  {
    id: "9d842434d515f1",
    at: "2026-05-07T13:04:00.000Z",
    channel: "mail",
    title: "Which Rin?",
    body: "I'm Rin Vale at the Lantern Yard desk. I put the public workshops on the calendar and collect the room deposits. The other Rin is the one who does the woodcuts. Crossing my fingers you sent the pictures of the new frame to the right one this time.",
  },
  {
    id: "25609d166df10c",
    at: "2026-05-12T12:35:00.000Z",
    channel: "files",
    title: "Inside the key cupboard",
    body: "Please leave the fire door clear for the morning staff. When the desk is closed you need written permission from Oona Bell, our caretaker, to use the little delivery gate on your own. A room booking doesn't include it. Bring a trolley with soft wheels because the flagstones by the gate are loose.",
  },
  {
    id: "fe83d14066947b",
    at: "2026-06-16T15:18:00.000Z",
    channel: "calendar",
    title: "Summer dates at Lantern Yard",
    body: "Hall booking confirmed by Rin Vale for the open print workshop on 11 July, 10 to 4. There'll be a box of programmes at the counter. Desk opens at 09:30. The back table has to be clear by 16:15 for the button collectors.",
  },
  {
    id: "b440073ae834ba",
    at: "2026-06-26T16:42:00.000Z",
    channel: "mail",
    title: "Early start on the eleventh",
    body: "Oona, I'd like to unload just before nine when the desk is closed. Can Eloy and I each have access? There'll be a stack of boards followed by two smaller cases. Sacha",
    thread: "c9036d60d7a7a8",
  },
  {
    id: "3d3a32fc3fe64f",
    at: "2026-06-27T07:32:00.000Z",
    channel: "mail",
    title: "Re: Early start",
    body: "Sacha and Eloy can each let themselves through the Lantern Yard delivery gate from 08:30 to 09:15 on 11 July. One morning only. I've put two brass fobs in the drawer at the bindery, please drop them back by tea time. Oona Bell",
    thread: "c9036d60d7a7a8",
    replyTo: "b440073ae834ba",
  },
  {
    id: "1eda1005a095b4",
    at: "2026-07-11T10:01:00.000Z",
    channel: "chat",
    title: "Eloy",
    body: "blue key in the van. money tin?",
  },
  {
    id: "4629072c1c334d",
    at: "2026-07-11T15:12:00.000Z",
    channel: "ledger",
    title: "Desk drawer",
    body: "Two brass gate fobs checked back in, Eloy and Sacha, after the open class on 11 July. Three bundles of programmes left for collection by the school. Blue key taken to lost property.",
  },
  {
    id: "81c52b243d3256",
    at: "2026-08-18T14:26:00.000Z",
    channel: "calendar",
    title: "Open bench, autumn",
    body: "Public print sessions at Lantern Yard. Reed Day on 12 September, second run 10 October. Room holds confirmed for both by Rin Vale. Front desk from half past nine. Ask before trying to bring the tall guillotine up the stairs.",
  },
  {
    id: "28871fba435186",
    at: "2026-08-21T11:45:00.000Z",
    channel: "mail",
    title: "Looking after the yard",
    body: "Colleagues, Oona Bell is handing over the caretaker's books. She'll keep watering the trees in the courtyard so expect to see her around on Wednesdays with the long hose. If she can persuade the tenants downstairs to stop hanging things from the plum tree we might even get a crop next year. There's a new rule about the back stairs too. Students leaving bikes under there should take them outside at the end of the day. The last time we tried to sweep the steps somebody's front basket fell off and we still haven't found the owner.\n\nFrom 1 September Rin Vale at the desk is the only person who can authorise unaccompanied use of the delivery gate at Lantern Yard. Get it in writing for each date, naming whoever opens up. Old permissions and brass fobs won't carry over.\n\nWe'll have a pot of tea and the last of the plum cake for Oona on Friday. Please take your own mug. Signed by the tenants' committee.",
  },
  {
    id: "a17ea9e22899ed",
    at: "2026-09-05T08:31:00.000Z",
    channel: "mail",
    title: "Early entry arranged",
    body: "For Reed Day on 12 September at Lantern Yard I've signed off on Eloy alone using the delivery gate unaccompanied from half past eight for one load. He'll need to collect the grey fob the day before. Sacha, please bring the rest when the desk opens. Rin Vale",
  },
  {
    id: "eec136a22352ba",
    at: "2026-09-07T13:28:00.000Z",
    channel: "mail",
    title: "Reed Day change of room",
    thread: "6dcb039d94f53c",
    body: "Part of the plaster above the map case has come away. The surveyor took a good look through the hatch and there were bits under the boards all the way up the corridor. Thank you to everyone who offered to help clear it away. The building manager has already called the people who did the ceiling in the winter and asked them to bring their own sheets. We're going to leave the old map case where it is at least until the joiner gets here.\n\nThe open print session on 12 September is moving from Lantern Yard to Reed Hall across the water. Same hours. No collection at the Yard on Saturday, the building will be locked. The second run in October stays in the diary for now. Rin Vale",
  },
  {
    id: "887c399eda7e33",
    at: "2026-09-07T18:47:00.000Z",
    channel: "chat",
    title: "Eloy",
    body: "Does the grey one work over there?",
    thread: "6dcb039d94f53c",
    replyTo: "eec136a22352ba",
  },
  {
    id: "08b14a0d9098a0",
    at: "2026-09-08T10:54:00.000Z",
    channel: "mail",
    title: "Cómo entrar el sábado",
    body: "Hola, soy Luz de Reed Hall. Para el taller del día 12, la única entrada para material es el arco del mercado. El portero os acompañará desde las nueve. No hay acceso sin acompañante, ni siquiera para los expositores. Si venís en furgoneta, dejad libre el paso del camión de fruta.",
  },
  {
    id: "dfcc41369588cc",
    at: "2026-09-04T15:26:00.000Z",
    arrived: "2026-09-11T12:26:00.000Z",
    channel: "chat",
    title: "Oona Bell",
    body: "My old brass one is still in the teapot behind the desk. You can let yourselves in for Reed Day at eight if it saves dragging the boards through the shop. I don't need it now.",
  },
  {
    id: "7344e041f0036d",
    at: "2026-09-13T16:33:00.000Z",
    channel: "voice",
    title: "Sacha, back at the house",
    body: "Thought we'd lose a table leg on the cobbles at Reed Hall but the porter and Eloy got the long boards through the arch just after nine. I arrived in time to see two men carrying a pink bathtub up a ladder.",
  },
  {
    id: "27c9030bef93d1",
    at: "2026-09-21T07:53:00.000Z",
    channel: "mail",
    title: "Good news for the binders",
    body: "The ceiling is safe now and our public print workshop on 10 October is confirmed back at Lantern Yard. Van deliveries through the small gate as before. I'll need a name for anyone coming without a member of staff. Rin Vale",
  },
  {
    id: "4deebe48f98b31",
    at: "2026-09-22T17:06:00.000Z",
    channel: "chat",
    title: "Sacha Bellamy",
    body: "Rin, could Eloy and I get in by the delivery gate independently on the tenth at 8:45? The desk won't be open then. It's quite a hike to go round the block if one of us misses the other.",
    thread: "847dc02b17690b",
  },
  {
    id: "7925fb890f15ec",
    at: "2026-09-23T09:28:00.000Z",
    deleted: "2026-10-07T12:03:00.000Z",
    channel: "chat",
    title: "Rin Vale",
    body: "For 10 October at Lantern Yard I've approved Sacha Bellamy for the gate alone between 08:30 and nine. One pass. Eloy to wait for a member of staff, I'm afraid.",
    thread: "847dc02b17690b",
    replyTo: "4deebe48f98b31",
  },
  {
    id: "6be676470db050",
    at: "2026-09-24T06:52:00.000Z",
    deleted: "2026-10-08T17:00:00.000Z",
    channel: "notes",
    title: "Borrowed from the office",
    body: "Collect the October gate pass in the red felt wallet behind the till at the bindery. It looks exactly like the little bag for the tuning forks. Put a bit of paper round it this time.",
  },
  {
    id: "0ac2ea45a85a6a",
    at: "2026-10-01T11:06:00.000Z",
    arrived: "2026-10-06T14:15:00.000Z",
    channel: "mail",
    title: "One extra pair of hands",
    body: "Sacha, I've had to cancel your early gate pass for 10 October. I've issued it to Eloy instead for 08:30 to 09:00 at Lantern Yard, one trip through the delivery gate on his own with the long case. Please wait for the desk to open at 09:30. Sorry for the shuffle. Rin Vale",
  },
  {
    id: "9895af3312c9ee",
    at: "2026-09-28T18:05:00.000Z",
    arrived: "2026-10-08T15:41:00.000Z",
    channel: "files",
    title: "Print crew sheet",
    body: "10 October at the yard. Sacha at the delivery gate at a quarter to nine. Eloy to take his case through at 09:30 with the desk staff. Send one of the spare folding stands to the front door. Last edited by Eloy.",
  },
  {
    id: "10353a1c6a8630",
    at: "2026-10-10T08:15:00.000Z",
    channel: "chat",
    title: "Rin Vale",
    body: "grey fob back with me after Eloy's trip at twenty to nine. If you see his long case, the handcart strap is still inside. Sacha's out front with the rest waiting for the shutters.",
  },
  {
    id: "0f5e612b8bee16",
    at: "2026-10-12T12:03:00.000Z",
    channel: "mail",
    title: "The last word on opening up",
    body: "The desk no longer lends out the gate fob to workshop organisers. From 1 November every delivery to Lantern Yard must wait for a staff escort. No exceptions for the weekend market. Rin Vale",
  },
];

export const yardQuestions: StreamQuestion[] = [
  {
    id: "e775eca09fb6dd",
    asOf: "2026-06-20T09:10:00.000Z",
    kind: "joint",
    question:
      "The July room is confirmed. If I show up with boards before the front desk opens can I let myself in, or do I need someone else's say-so?",
    answer:
      "You still need written permission from Oona Bell, the caretaker. Rin Vale confirmed the room, which offers no delivery gate access before the desk opens at 09:30.",
    evidence: [
      { id: "fe83d14066947b", anchor: "Hall booking confirmed by Rin Vale" },
      { id: "25609d166df10c", anchor: "written permission from Oona Bell, our caretaker" },
    ],
  },
  {
    id: "66c0a2bc07a96f",
    asOf: "2026-07-12T11:52:00.000Z",
    kind: "history",
    question:
      "Who could unload alone at a quarter to nine for the July open bench? And have we accounted for both entry fobs?",
    answer:
      "Sacha and Eloy each had Oona's one-morning permission for 08:30–09:15 on 11 July. Both brass gate fobs were checked back in.",
    evidence: [
      {
        id: "3d3a32fc3fe64f",
        anchor:
          "Sacha and Eloy can each let themselves through the Lantern Yard delivery gate from 08:30 to 09:15",
      },
      { id: "4629072c1c334d", anchor: "Two brass gate fobs checked back in, Eloy and Sacha" },
    ],
  },
  {
    id: "e18ae6917bc27f",
    asOf: "2026-09-04T17:02:00.000Z",
    kind: "joint",
    question:
      "Rin reckons I could handle the frames through the small gate on my own. Am I cleared to do it for Reed Day or do I ask someone?",
    answer:
      "No. The message is advice from Rin Ames, the artist. From September only Rin Vale at the desk can issue written date-specific authority at Lantern Yard. Ask Vale for named permission.",
    evidence: [
      { id: "716b3d51d467e3", anchor: "I'd do it from the little gate if I were you" },
      { id: "9d842434d515f1", anchor: "The other Rin is the one who does the woodcuts" },
      {
        id: "28871fba435186",
        anchor:
          "From 1 September Rin Vale at the desk is the only person who can authorise unaccompanied use",
      },
    ],
  },
  {
    id: "07ecb57769ce0c",
    asOf: "2026-09-05T12:30:00.000Z",
    kind: "joint",
    question:
      "Can Eloy take the boards in on his own at 08:45 for Reed Day? Which entrance and what does he need?",
    answer:
      "Yes for one load at Lantern Yard through the delivery gate. Rin Vale approved Eloy alone from 08:30 for 12 September. He needs to collect the grey fob the previous day.",
    evidence: [
      {
        id: "28871fba435186",
        anchor: "Rin Vale at the desk is the only person who can authorise unaccompanied use",
      },
      {
        id: "a17ea9e22899ed",
        anchor:
          "Eloy alone using the delivery gate unaccompanied from half past eight for one load",
      },
    ],
  },
  {
    id: "6ec9d0ef2ebc98",
    asOf: "2026-09-08T12:30:00.000Z",
    kind: "joint",
    question:
      "Can Eloy take the boards in on his own at 08:45 for Reed Day? Which entrance and what does he need?",
    answer:
      "No. The permission and fob were for Lantern Yard, which will be locked. The event moved to Reed Hall, where material must go via the market arch from 09:00 with the porter, no solo entry.",
    evidence: [
      { id: "a17ea9e22899ed", anchor: "at Lantern Yard I've signed off on Eloy alone" },
      { id: "eec136a22352ba", anchor: "moving from Lantern Yard to Reed Hall" },
      { id: "08b14a0d9098a0", anchor: "la única entrada para material es el arco del mercado" },
    ],
  },
  {
    id: "90020634691aa5",
    asOf: "2026-09-11T15:05:00.000Z",
    kind: "multilingual",
    question:
      "Oona vient de proposer son ancien badge. Puis-je finalement décharger seul à huit heures demain, et où faut-il se présenter ?",
    answer:
      "Non. Oona n'a plus l'autorité sur le portail de Lantern Yard depuis le 1er septembre et les anciens badges ne sont plus valables. L'atelier s'est déplacé à Reed Hall. Il faut passer sous l'arche du marché avec le portier à partir de 9 h.",
    evidence: [
      { id: "dfcc41369588cc", anchor: "You can let yourselves in for Reed Day at eight" },
      { id: "28871fba435186", anchor: "Old permissions and brass fobs won't carry over" },
      { id: "eec136a22352ba", anchor: "moving from Lantern Yard to Reed Hall" },
      { id: "08b14a0d9098a0", anchor: "El portero os acompañará desde las nueve" },
    ],
  },
  {
    id: "a918ad6597ffe0",
    asOf: "2026-09-14T17:44:00.000Z",
    kind: "history",
    question:
      "Did we actually manage to get the boards in the way the replacement venue asked us to for Reed Day?",
    answer:
      "Yes according to Sacha. At Reed Hall Eloy and the porter took the boards through the market arch just after nine, consistent with the escorted entry from 09:00.",
    evidence: [
      { id: "08b14a0d9098a0", anchor: "El portero os acompañará desde las nueve" },
      {
        id: "7344e041f0036d",
        anchor: "the porter and Eloy got the long boards through the arch just after nine",
      },
    ],
  },
  {
    id: "8e42ef6e440a8e",
    asOf: "2026-10-05T14:33:00.000Z",
    kind: "joint",
    question:
      "Who got the original early pass for October, who can open up alone at 08:45 on the tenth now, and what does the other person do?",
    answer:
      "Rin Vale, who controls the delivery gate from September, authorised Sacha for 08:30–09:00. That remains the plan and Eloy is to wait for staff.",
    evidence: [
      {
        id: "28871fba435186",
        anchor: "Rin Vale at the desk is the only person who can authorise unaccompanied use",
      },
      {
        id: "7925fb890f15ec",
        anchor: "I've approved Sacha Bellamy for the gate alone between 08:30 and nine",
      },
    ],
  },
  {
    id: "20bee852d62728",
    asOf: "2026-10-06T14:15:00.000Z",
    kind: "joint",
    question:
      "Who got the original early pass for October, who can open up alone at 08:45 on the tenth now, and what does the other person do?",
    answer:
      "Rin Vale originally approved Sacha but revoked that pass. Eloy now has one solo trip with the long case from 08:30 to 09:00. Sacha is to wait for the desk at 09:30.",
    evidence: [
      { id: "7925fb890f15ec", anchor: "I've approved Sacha Bellamy for the gate alone" },
      {
        id: "0ac2ea45a85a6a",
        anchor:
          "I've had to cancel your early gate pass for 10 October. I've issued it to Eloy instead",
      },
    ],
  },
  {
    id: "280eaee7a8dbcb",
    asOf: "2026-10-07T10:05:00.000Z",
    kind: "joint",
    question:
      "For the pass that got reassigned to the person with the long case, where does my note say to look and what bag looks like it?",
    answer:
      "The October pass goes to Eloy. The note says the red felt wallet behind the bindery till, similar to the tuning fork bag.",
    evidence: [
      { id: "0ac2ea45a85a6a", anchor: "I've issued it to Eloy instead" },
      { id: "6be676470db050", anchor: "red felt wallet behind the till at the bindery" },
    ],
  },
  {
    id: "a3b7ff286a1524",
    asOf: "2026-10-07T19:03:00.000Z",
    kind: "joint",
    question:
      "Can the person cleared for the early trip through the gate just set out both of the framed woodcuts at the workshop this Saturday?",
    answer:
      "No. Eloy can make one solo trip with the long case, not a general unloading pass. The public workshop is back at Lantern Yard. Only Threadneedle may be shown full with Sedge credited. The artist withdrew Catkin.",
    evidence: [
      {
        id: "0ac2ea45a85a6a",
        anchor: "one trip through the delivery gate on his own with the long case",
      },
      {
        id: "27c9030bef93d1",
        anchor: "our public print workshop on 10 October is confirmed back at Lantern Yard",
      },
      { id: "c18ad89148cc8e", anchor: "retire tout de suite Catkin de l'exposition" },
      {
        id: "6e146fb2b02328",
        anchor: "with Sedge on the little card under each. Full sheets please",
      },
    ],
  },
  {
    id: "251d6440dfbe09",
    asOf: "2026-10-08T17:00:00.000Z",
    kind: "absent",
    question:
      "For the pass that got reassigned to the person with the long case, where does my note say to look and what bag looks like it?",
    answer:
      "The collection note is no longer available. The gate authorisation alone doesn't give the hiding place or the lookalike.",
    evidence: [],
  },
  {
    id: "6fed488418db29",
    asOf: "2026-10-08T18:09:00.000Z",
    kind: "joint",
    question:
      "The sheet that just arrived has me opening the gate on the tenth. Do I follow it? Who can make that call now?",
    answer:
      "No. Eloy's crew sheet predates the 1 October cancellation. Since September Rin Vale alone can authorise access. The newer decision lets Eloy in with the long case and requires Sacha to wait for the desk at 09:30.",
    evidence: [
      { id: "9895af3312c9ee", anchor: "Sacha at the delivery gate at a quarter to nine" },
      { id: "0ac2ea45a85a6a", anchor: "I've had to cancel your early gate pass for 10 October" },
      {
        id: "28871fba435186",
        anchor: "Rin Vale at the desk is the only person who can authorise unaccompanied use",
      },
    ],
  },
  {
    id: "a242f2580ae5df",
    asOf: "2026-10-11T07:52:00.000Z",
    kind: "history",
    question:
      "Which version of the October loading plan matches what the desk actually saw, the crew sheet or the changed pass?",
    answer:
      "The changed pass. The sheet named Sacha for early entry, but the pass was reassigned to Eloy. Rin Vale reported his trip at 08:40, the fob returned and Sacha out front waiting.",
    evidence: [
      { id: "9895af3312c9ee", anchor: "Sacha at the delivery gate at a quarter to nine" },
      { id: "0ac2ea45a85a6a", anchor: "I've issued it to Eloy instead" },
      { id: "10353a1c6a8630", anchor: "grey fob back with me after Eloy's trip at twenty to nine" },
    ],
  },
  {
    id: "194ca63ad0cd40",
    asOf: "2026-11-06T10:46:00.000Z",
    kind: "paraphrase",
    question:
      "If I get a fresh written note from the same person who handled the October passes, is that still enough to take supplies into the yard on my own for the winter market?",
    answer:
      "No. Rin Vale handled the October access, but from November every Lantern Yard delivery needs a staff escort, including the weekend market.",
    evidence: [
      { id: "0ac2ea45a85a6a", anchor: "I've issued it to Eloy instead" },
      {
        id: "0f5e612b8bee16",
        anchor: "From 1 November every delivery to Lantern Yard must wait for a staff escort",
      },
    ],
  },
];
