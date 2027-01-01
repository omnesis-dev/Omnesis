// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamDocument, StreamQuestion } from "../stream/types.js";

export const readingsDocuments: StreamDocument[] = [
  {
    id: "be34c2fdf4f8a6",
    at: "2026-05-11T12:27:00.000Z",
    channel: "mail",
    title: "Two domes in the cupboard",
    body: "Sacha, thank you for carrying the little planetarium down. The old green projector is Mint, the one with the thin ring of stars missing over the south door. The new one with the green handle but a silver body is Glacier. We have to put the names on the cases in chalk as the labels peel off in the cold. Farah Lune, travelling sky club.",
  },
  {
    id: "c9e8ab5fe63234",
    at: "2026-05-17T19:35:00.000Z",
    channel: "notes",
    title: "Reading the sky",
    body: "For my own shows I want the room dark for the first story unless children under eight are booked in. Then start with the floor lights on low. Age eight itself is fine in the dark. I can barely see the little dial until I get used to it. Sacha",
  },
  {
    id: "63b10070389f2a",
    at: "2026-05-23T13:06:00.000Z",
    channel: "chat",
    title: "Farah Lune",
    body: "I'd keep the lights on low all through every performance myself. My reading glasses have disappeared under the chairs twice and the second time a teacher took them home to mend. She sent a little box of chocolates back with them.",
  },
  {
    id: "fe4f2200435b43",
    at: "2026-05-29T15:52:00.000Z",
    channel: "files",
    title: "Terms for the travelling sky club",
    body: "Notes from the last van run\n\nThe younger children sometimes think the wisps at the edge of the picture are clouds and ask how we make them move. Last week someone got a beautiful effect by letting the cloth hang down in front of the lamp and slowly turning the little wheel on the back. Please use the cloth with the tiny holes in it for that. The big grey one is for throwing over the seats if they have to go in the trailer.\n\nPlease sign everything out in the exercise book before you go. Write down the name on the machine as well as the colour of the bag or box so whoever comes back with it can check everything off without getting the whole lot out on the table.\n\nMint may go to outdoor shows under canvas. Keep Glacier inside a permanent building. The keeper of the instruments has to approve every new loan by name, venue and date in writing. For summer bookings that's Farah Lune. Please keep the white cloth over the lenses until the fan is running.\n\nIf you're taking the books as well there is a list tucked into the biggest atlas. The library will lend us the one with the pop-up moon again after the school holidays.",
  },
  {
    id: "a000fa1689e831",
    at: "2026-06-06T07:53:00.000Z",
    channel: "calendar",
    title: "Kite Meadow, late reading",
    body: "13 June. Sacha will tell the first sky story in the big tent with the painted floor. Youngest ticket issued is for age eight. No younger children on the guest list. They want the little green machine, if we can have it.",
  },
  {
    id: "ace07a4513a93c",
    at: "2026-06-08T14:06:00.000Z",
    channel: "mail",
    title: "A place to stand",
    body: "Yes, Sacha Bellamy may borrow Mint for the canvas show at Kite Meadow on 13 June. I put it in a grey case because the brown one smells of onions. Get there before the grass cutting if you can. Farah Lune",
    thread: "92a7bff24224e5",
  },
  {
    id: "bd378a11f4b300",
    at: "2026-06-12T07:54:00.000Z",
    channel: "chat",
    title: "Booking volunteer",
    body: "Two more places filled for tomorrow under canvas. Twins aged seven. They're bringing cushions with little suns sewn on.",
    thread: "92a7bff24224e5",
    replyTo: "ace07a4513a93c",
  },
  {
    id: "535c10d221f57e",
    at: "2026-06-13T13:20:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "I made a galaxy of yellow paper spots under the lights this morning. Left the silver machine at home and took the grey case. If the wind carries on like this we'll need another weight for the tent flap.",
  },
  {
    id: "10fd1100896049",
    at: "2026-07-02T11:41:00.000Z",
    channel: "files",
    title: "Changing hands",
    body: "From 1 August steward and instrument keeper will be different jobs. Farah stays on as steward and books venues. Abel Wren will be the sole keeper and sign off loans from then, using the same terms as before. Anyone moving an existing booking to a different date must get a fresh written approval.",
  },
  {
    id: "1512146e088cda",
    at: "2026-07-17T09:57:00.000Z",
    channel: "calendar",
    title: "Out to the orchard",
    body: "22 August, Sacha's reading inside the brick packing hall at Ciderglass Orchard. No children this time. Bring the projector with the green handle to show all the stars. We need a cloth for the skylight and string long enough to reach down from the balcony.",
  },
  {
    id: "e0157b60ee22f6",
    at: "2026-07-24T08:26:00.000Z",
    channel: "mail",
    title: "For the packing hall",
    body: "Sacha Bellamy, confirmed for Glacier in the brick packing hall at Ciderglass, Saturday 22 August. There'll be an extension lead in the side pocket. Farah Lune.",
  },
  {
    id: "c2bcc4e613ae3e",
    at: "2026-08-03T15:18:00.000Z",
    channel: "mail",
    title: "Cuestión de fechas",
    body: "Sacha, el tejado del almacén sigue en obras. Pasamos la lectura de Ciderglass del 22 al 29 de agosto, en el mismo edificio. Me parece bien que te lleves el proyector de siempre. Farah",
  },
  {
    id: "3c76dd334b4f3a",
    at: "2026-08-06T11:16:00.000Z",
    channel: "voice",
    title: "Farah",
    body: "One more thing. I wrote the instrument return times in pencil on the wall calendar but you can leave them until after breakfast. Abel will live.",
  },
  {
    id: "7c19d54209e6f4",
    at: "2026-08-20T14:52:00.000Z",
    arrived: "2026-08-28T18:40:00.000Z",
    channel: "mail",
    title: "Good for the twenty-ninth",
    body: "Sacha Bellamy, autorizo el préstamo de Glacier para la sala de ladrillo de Ciderglass el 29 de agosto. Por favor, devuelve el aparato el domingo antes de las diez de la mañana, hora local. Abel Wren.",
  },
  {
    id: "cee58d8d338b70",
    at: "2026-08-30T09:25:00.000Z",
    channel: "ledger",
    title: "Instruments, Sunday",
    body: "Glacier received from Sacha at 09:48 local on 30 August with the lead and lens cover. No damage to the catch. The watch above the door is eleven minutes slow. Times in this book are from my phone. Abel",
  },
  {
    id: "3fef08776bde03",
    at: "2026-09-07T16:10:00.000Z",
    channel: "mail",
    title: "The long story",
    body: "The Blue Pail Foundation supplied the little projector slides called Fox Tracks. We'll let Sacha show them complete in free indoor sky sessions through December. Please credit the foundation on the last slide. Nothing broadcast or recorded, even on a password page. Maia, slide library.",
  },
  {
    id: "b7071a0bd9606a",
    at: "2026-09-25T10:39:00.000Z",
    channel: "files",
    title: "At the cold store",
    body: "Stargazing stories with Sacha in the old ice house, 17 October. Tickets free. The first reading is for families with children seven and up, the second for grown-ups. Both indoors. Please don't film. Ask for a ticket at the window by the flag.",
  },
  {
    id: "751317e7968167",
    at: "2026-10-09T10:47:00.000Z",
    channel: "ledger",
    title: "Ice house register",
    body: "17 October, names checked with the office. Eight family bookings, youngest child aged nine. Adults only in the second group. Cat from next door insists on coming in as well.",
  },
  {
    id: "cf676b2e93cc01",
    at: "2026-10-11T15:27:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "For the ice house on the seventeenth I'm keeping the floor lights low for both readings. There's a trial run with new luminous stars. Just for those two shows, I want to see how they look if you can still see the floor.",
  },
  {
    id: "1fe38659d647bc",
    at: "2026-10-12T08:53:00.000Z",
    deleted: "2026-10-18T14:16:00.000Z",
    channel: "mail",
    title: "Where to leave the slides",
    body: "After the last ice house reading on 17 October, put Fox Tracks under the green clock in the wooden drawer with the brass pull. I'll cycle round for it before the caretaker leaves. Maia",
  },
  {
    id: "12acc9d254c27f",
    at: "2026-10-15T11:22:00.000Z",
    arrived: "2026-10-16T20:10:00.000Z",
    channel: "mail",
    title: "About Fox Tracks",
    body: "Sacha, I'm withdrawing our permission to show Fox Tracks anywhere as of today. A family recognised a picture in the final frame and we'd like to speak to them first. Please keep the slides in their envelope even at the ice house. Maia, Blue Pail Foundation.",
  },
  {
    id: "08fa5ff369adc4",
    at: "2026-10-19T16:34:00.000Z",
    channel: "mail",
    title: "Better news",
    body: "Sacha, I finally got hold of someone who remembers the day the pictures were taken. Those great big scarves were all made in a single evening for a sponsored walk, and the children in the front row had to share one because their teacher had cut the material in the wrong direction. We've found the matching photograph in an old box of negatives from the school.\n\nWe've agreed to allow the complete Fox Tracks slides at your free indoor readings again from 1 November to the end of the year. Keep the Blue Pail credit as before. Still no recordings. Thank you for being so patient. Maia",
  },
  {
    id: "e97db49562a900",
    at: "2026-11-09T08:01:00.000Z",
    channel: "calendar",
    title: "The bear and the saucepan",
    body: "Sacha at the new stone library, Saturday 28 November. Indoors, no admission fee, no recording, full Fox Tracks set with the foundation credit at the end. All tickets taken, youngest person booked is eight. Remember to take the extension lead back.",
  },
  {
    id: "6348cc0a10a58a",
    at: "2026-11-12T18:12:00.000Z",
    channel: "chat",
    title: "Farah Lune",
    body: "They want a video for people who couldn't get a ticket to the library. Shall we put a camera on the back shelf and just take the middle three slides?",
  },
];

export const readingsQuestions: StreamQuestion[] = [
  {
    id: "14c476d7eec709",
    asOf: "2026-06-09T13:09:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "For the first story at Kite Meadow, would I start in the dark or put the floor lights on low? Whose choice is that?",
    answer:
      "Sacha's own preference is to start dark because the youngest booked is eight. Farah would personally keep low lights, which is a different preference.",
    evidence: [
      {
        id: "c9e8ab5fe63234",
        anchor: "dark for the first story unless children under eight are booked in",
      },
      {
        id: "63b10070389f2a",
        anchor: "I'd keep the lights on low all through every performance myself",
      },
      { id: "a000fa1689e831", anchor: "Youngest ticket issued is for age eight" },
    ],
  },
  {
    id: "e76e043c431e49",
    asOf: "2026-06-12T12:57:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "For the first story at Kite Meadow, would I start in the dark or put the floor lights on low? Whose choice is that?",
    answer:
      "Low floor lights per Sacha's own under-eight rule. The original youngest booking was eight but two seven-year-olds were added for the tent show.",
    evidence: [
      { id: "c9e8ab5fe63234", anchor: "unless children under eight are booked in" },
      { id: "a000fa1689e831", anchor: "Youngest ticket issued is for age eight" },
      { id: "bd378a11f4b300", anchor: "Twins aged seven" },
    ],
  },
  {
    id: "c3350865c49f6d",
    asOf: "2026-06-14T11:20:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "Did I take the right projector to Kite Meadow? Both have green on them. Which one was in the case, who cleared it and why not the other one?",
    answer:
      "Yes. Sacha took the grey case, leaving the silver machine behind. The case held Mint, the green-bodied projector, approved by Farah for Kite Meadow. Glacier has a green handle but a silver body and must stay in a permanent building.",
    evidence: [
      {
        id: "be34c2fdf4f8a6",
        anchor: "The new one with the green handle but a silver body is Glacier",
      },
      {
        id: "fe4f2200435b43",
        anchor:
          "Mint may go to outdoor shows under canvas. Keep Glacier inside a permanent building",
      },
      {
        id: "ace07a4513a93c",
        anchor: "I put it in a grey case because the brown one smells of onions",
      },
      { id: "535c10d221f57e", anchor: "Left the silver machine at home and took the grey case" },
    ],
  },
  {
    id: "3feff054d6c42b",
    asOf: "2026-07-26T10:24:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "Even though the orchard reading falls in August, did the right person clear the green-handled machine for the date we've got?",
    answer:
      "Yes. The green-handled machine is Glacier. Farah, then the instrument keeper, approved it in July for 22 August in the brick packing hall. The handover is 1 August and the date has not changed at this point.",
    evidence: [
      { id: "be34c2fdf4f8a6", anchor: "green handle but a silver body is Glacier" },
      { id: "1512146e088cda", anchor: "22 August, Sacha's reading inside the brick packing hall" },
      {
        id: "e0157b60ee22f6",
        anchor: "confirmed for Glacier in the brick packing hall at Ciderglass, Saturday 22 August",
      },
      {
        id: "10fd1100896049",
        anchor: "Abel Wren will be the sole keeper and sign off loans from then",
      },
      { id: "fe4f2200435b43", anchor: "For summer bookings that's Farah Lune" },
    ],
  },
  {
    id: "a03b0b377d4cfc",
    asOf: "2026-08-05T12:30:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "For the revised orchard date, can I take Glacier on the paperwork we have? Who has final say and for which day?",
    answer:
      "The date moved from 22 to 29 August. Farah's old clearance was for the 22nd and her later informal okay doesn't count. Only Abel Wren can issue the required fresh permission after 1 August. No such approval is visible yet.",
    evidence: [
      { id: "e0157b60ee22f6", anchor: "Saturday 22 August. There'll be an extension lead" },
      { id: "c2bcc4e613ae3e", anchor: "Pasamos la lectura de Ciderglass del 22 al 29 de agosto" },
      {
        id: "10fd1100896049",
        anchor:
          "Anyone moving an existing booking to a different date must get a fresh written approval",
      },
    ],
  },
  {
    id: "5f096c1a92d033",
    asOf: "2026-08-28T18:40:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "For the revised orchard date, can I take Glacier on the paperwork we have? Who has final say and for which day?",
    answer:
      "Yes. The reading moved to 29 August and Abel Wren, the keeper from 1 August, gave fresh written permission for Sacha to borrow Glacier in the brick hall that day.",
    evidence: [
      { id: "c2bcc4e613ae3e", anchor: "Pasamos la lectura de Ciderglass del 22 al 29 de agosto" },
      {
        id: "10fd1100896049",
        anchor: "Abel Wren will be the sole keeper and sign off loans from then",
      },
      {
        id: "7c19d54209e6f4",
        anchor:
          "autorizo el préstamo de Glacier para la sala de ladrillo de Ciderglass el 29 de agosto",
      },
    ],
  },
  {
    id: "d454359bc67960",
    asOf: "2026-08-31T08:15:00.000Z",
    holdout: true,
    kind: "multilingual",
    question:
      "¿Cuenta lo que Farah dijo sobre el desayuno o hay una hora límite para devolver el proyector del huerto? ¿Llegué a tiempo? ¿Tengo que sumar los once minutos del reloj?",
    answer:
      "Desde agosto Abel era el único responsable de los préstamos. El comentario de Farah sobre el desayuno no altera el plazo del domingo antes de las 10:00, hora local. Se registró a las 09:48, doce minutos antes del límite. Se usó la hora del teléfono, así que no se añade el retraso del reloj de pared.",
    evidence: [
      { id: "3c76dd334b4f3a", anchor: "you can leave them until after breakfast" },
      {
        id: "10fd1100896049",
        anchor: "Abel Wren will be the sole keeper and sign off loans from then",
      },
      {
        id: "7c19d54209e6f4",
        anchor: "devuelve el aparato el domingo antes de las diez de la mañana, hora local",
      },
      { id: "cee58d8d338b70", anchor: "Glacier received from Sacha at 09:48 local on 30 August" },
    ],
  },
  {
    id: "eb161c96e3febe",
    asOf: "2026-10-10T08:16:00.000Z",
    holdout: true,
    kind: "paraphrase",
    question:
      "Do I normally want low lights for the family story at the ice house based on who's booked rather than who can come?",
    answer:
      "No. The poster admits ages seven and up, but the youngest actually booked is nine. Sacha normally starts dark unless someone under eight is booked.",
    evidence: [
      {
        id: "c9e8ab5fe63234",
        anchor: "dark for the first story unless children under eight are booked in",
      },
      { id: "b7071a0bd9606a", anchor: "first reading is for families with children seven and up" },
      { id: "751317e7968167", anchor: "Eight family bookings, youngest child aged nine" },
    ],
  },
  {
    id: "8a9557fcbeaa37",
    asOf: "2026-10-14T11:30:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "Can I use the full Fox Tracks set as planned for the ice house readings? What restrictions apply?",
    answer:
      "Yes if credited to Blue Pail on the final slide. Sacha's ice house sessions are free and indoors, within the through-December grant. Show them whole without recording or broadcasting.",
    evidence: [
      {
        id: "3fef08776bde03",
        anchor: "show them complete in free indoor sky sessions through December",
      },
      {
        id: "b7071a0bd9606a",
        anchor: "Tickets free. The first reading is for families with children seven and up",
      },
    ],
  },
  {
    id: "48d9edcf91f884",
    asOf: "2026-10-16T20:10:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "Can I use the full Fox Tracks set as planned for the ice house readings? What restrictions apply?",
    answer:
      "No. The original grant covered free indoor readings, but the foundation has withdrawn permission everywhere. Keep the slides in their envelope at the ice house.",
    evidence: [
      {
        id: "3fef08776bde03",
        anchor: "show them complete in free indoor sky sessions through December",
      },
      {
        id: "12acc9d254c27f",
        anchor: "I'm withdrawing our permission to show Fox Tracks anywhere as of today",
      },
    ],
  },
  {
    id: "328acad57ecf6f",
    asOf: "2026-10-17T06:40:00.000Z",
    holdout: true,
    kind: "absent",
    question:
      "Which family was it that recognised the final picture, and who in that family rang Maia?",
    answer: "Neither the family's identity nor the identity of any caller is recorded.",
    evidence: [],
  },
  {
    id: "fdb164a8d85e54",
    asOf: "2026-10-17T13:14:00.000Z",
    holdout: true,
    kind: "paraphrase",
    question: "Which drawer did Maia say to leave the Blue Pail slides in after the ice house?",
    answer:
      "The Fox Tracks slides were to go in the wooden drawer with the brass pull under the green clock.",
    evidence: [
      {
        id: "3fef08776bde03",
        anchor: "The Blue Pail Foundation supplied the little projector slides called Fox Tracks",
      },
      {
        id: "1fe38659d647bc",
        anchor: "put Fox Tracks under the green clock in the wooden drawer with the brass pull",
      },
    ],
  },
  {
    id: "9741ad470b76dd",
    asOf: "2026-10-19T17:33:00.000Z",
    holdout: true,
    kind: "absent",
    question: "Which drawer did Maia say to leave the Blue Pail slides in after the ice house?",
    answer: "Available records do not establish that storage location.",
    evidence: [],
  },
  {
    id: "c082e99c2229fe",
    asOf: "2026-11-13T07:24:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "Do I start the library reading the way I arranged the two ice house shows, or does the youngest ticket holder change it?",
    answer:
      "Start dark under Sacha's regular rule. The low floor lights were a two-show ice house experiment only. The youngest at the library is eight, outside the under-eight exception.",
    evidence: [
      { id: "c9e8ab5fe63234", anchor: "Age eight itself is fine in the dark" },
      { id: "cf676b2e93cc01", anchor: "Just for those two shows" },
      { id: "e97db49562a900", anchor: "youngest person booked is eight" },
    ],
  },
  {
    id: "5d88fd4b6915e1",
    asOf: "2026-11-13T19:12:00.000Z",
    holdout: true,
    kind: "joint",
    question:
      "For the library crowd and the people who missed out, can I go ahead with both the slides in the room and Farah's shorter version?",
    answer:
      "Yes to the full credited in-person show. The foundation reinstated free indoor readings from 1 November to year end, and the library session fits. No to filming three slides for others. Recordings are still barred.",
    evidence: [
      {
        id: "08fa5ff369adc4",
        anchor:
          "allow the complete Fox Tracks slides at your free indoor readings again from 1 November",
      },
      {
        id: "e97db49562a900",
        anchor: "Indoors, no admission fee, no recording, full Fox Tracks set",
      },
      {
        id: "6348cc0a10a58a",
        anchor: "put a camera on the back shelf and just take the middle three slides",
      },
    ],
  },
];
