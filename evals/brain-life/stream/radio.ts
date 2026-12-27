// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamDocument, StreamQuestion } from "./types.js";

export const radioDocuments: StreamDocument[] = [
  {
    id: "fc3cf9737647c9",
    at: "2026-01-07T19:19:00.000Z",
    channel: "mail",
    title: "You still up for the bus thing?",
    body: "Sacha, could you cut ten minutes from the night bus interviews for the local radio club? We have a listening party on 7 March at the old exchange and a half-hour FM slot on 15 March. I can do the fiddly bits with the levels. Would love to open on that slow hiss as the doors close. / Leo",
  },
  {
    id: "5fd58819f80dce",
    at: "2026-01-09T15:12:00.000Z",
    channel: "calendar",
    title: "Walk the route",
    body: "Old exchange with Lin. Find a way from the street to the upstairs switch room for the radio audience. Count the chairs, take a tape measure for the lift, try the hearing loop.",
  },
  {
    id: "0dcc1728bc8556",
    at: "2026-01-10T14:36:00.000Z",
    channel: "voice",
    title: "A stop past the depot",
    body: "Tomás, retired conductor. Everyone on the late shift called him Chispa because of the sparks off the ticket punch. He talks about the woman who taught herself to whistle the last two stops. Starts at about seventeen minutes.",
  },
  {
    id: "c6967b001a2217",
    at: "2026-01-10T16:01:00.000Z",
    channel: "chat",
    title: "Radio kitchen",
    body: "Sacha, do you fancy the phone desk for the listening party? People can ring in their own night bus memory during the break. We need one person on text captions too. Leo can cover the sound desk.",
  },
  {
    id: "b3e37fd1bef45d",
    at: "2026-01-11T17:20:00.000Z",
    channel: "notes",
    title: "Notes from Lin's walk-round",
    body: "For the March listening party we've booked the switch room upstairs, sometimes called the blue room. The side gate on Rope alley leads straight to the lift. Main entrance has five stone steps. Eighty seats if we leave a clear aisle.",
  },
  {
    id: "adc28137e095df",
    at: "2026-01-12T10:15:00.000Z",
    channel: "mail",
    title: "Listening back",
    body: "From Tomás to Sacha. Happy for the night bus tape to play in the room at the exchange and on FM once. Call me Chispa on the programme. Please keep the web player empty, some of the drivers would recognise themselves.",
    thread: "cbae75440fce95",
  },
  {
    id: "9a6a0c8e69841c",
    at: "2026-01-13T19:21:00.000Z",
    channel: "contacts",
    title: "Leo and Léo",
    body: "Leo from the radio club mixes sound. Léo with the accent, sometimes signs off Lion, is the speech-to-text volunteer. They are different people. Good luck dictating this into the phone.",
  },
  {
    id: "63987f6f7a4046",
    at: "2026-01-14T09:01:00.000Z",
    channel: "chat",
    title: "Tess",
    body: "my shopping trolley bit can go on the website! fine to share it too",
  },
  {
    id: "b291f409d370f3",
    at: "2026-01-14T19:30:00.000Z",
    channel: "mail",
    title: "Bread and something warm",
    body: "Could we feed everyone a hot roll in the interval at the old exchange? The bakery charges £3.20 each if we take at least forty. They want £40 up front. Money for the night bus party comes out of the club account.",
  },
  {
    id: "1238ef722f5d23",
    at: "2026-01-15T20:51:00.000Z",
    channel: "calendar",
    title: "My shift at the exchange",
    body: "Party on 7 March, Sacha on phones from 17:30 to 20:00 and Lion on captions throughout. Check the table sockets before we let the public in.",
  },
  {
    id: "3815ec6d3a9890",
    at: "2026-01-18T13:30:00.000Z",
    channel: "ledger",
    title: "Club card",
    body: "Deposit paid to the bakery for March listening party, £40.00. Estimated sixty hot rolls, settle against final numbers. Signed by Lin.",
  },
  {
    id: "dd54a16395ff3a",
    at: "2026-01-19T13:08:00.000Z",
    channel: "notes",
    title: "A question for the producer",
    body: "When someone says “on the radio” do we count the stream? Ask before handing over the interview exports. Also the conductor says the hill is steeper coming down. Leave that in.",
  },
  {
    id: "f7c5923a80c126",
    at: "2026-01-22T16:51:00.000Z",
    channel: "mail",
    title: "Una cosa más",
    body: "Sacha, he hablado con mis compañeros del último turno. Preferiría que mi entrevista se quedara en la sala. Retiro el permiso para emitirla por radio. Un abrazo, Tomás.",
    thread: "cbae75440fce95",
    replyTo: "adc28137e095df",
  },
  {
    id: "1c1d79808b358d",
    at: "2026-01-23T09:52:00.000Z",
    channel: "mail",
    title: "Temporary works in the yard",
    body: "Hi all, Lin here. The exchange goods lift will be out of use from 2 to 9 March. I have a provisional hold on the downstairs sorting hall. That leaves us a bit tight on numbers. Can we get an idea of the guest list by Wednesday?",
  },
  {
    id: "0f73c44f7f5491",
    at: "2026-01-27T18:12:00.000Z",
    channel: "chat",
    title: "Radio kitchen",
    body: "Leo: I copied the grid off the paper list. Chispa first on FM, then the trolley story, then the two brothers. Assume that's all good unless anyone shouts?",
    deleted: "2026-03-09T17:33:00.000Z",
  },
  {
    id: "e72d9ad004659f",
    at: "2026-01-28T16:03:00.000Z",
    channel: "chat",
    title: "Kitchen table",
    body: "Maya: blue room as in the one with the vending machine at the pool?",
  },
  {
    id: "42e4bd3b997f74",
    at: "2026-01-29T09:11:00.000Z",
    channel: "chat",
    title: "Radio kitchen",
    body: "Tess: I counted forty tickets marked food, including four people who asked for a vegan roll. Nobody asked the crew though. I've got rolls on the brain now.",
  },
  {
    id: "3d5599117b3a83",
    at: "2026-01-29T17:26:00.000Z",
    channel: "chat",
    title: "Léo",
    body: "Tu peux prendre les sous-titres à la place du téléphone le 7 mars ? J'ai un cours qui finit à six heures. Je peux passer plus tard pour les appels. Lion",
    thread: "673ddf8aa4eeb4",
  },
  {
    id: "ab9cecb8221700",
    at: "2026-01-30T08:03:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "Oui pour les sous-titres. Arrive quand tu peux, je demanderai à Lin de prendre les premiers appels.",
    thread: "673ddf8aa4eeb4",
    replyTo: "3d5599117b3a83",
  },
  {
    id: "c07525703998c4",
    at: "2026-02-01T10:01:00.000Z",
    channel: "chat",
    title: "Lin",
    body: "Happy to do the phones early doors on the seventh. I have to go back to the front by 18:45 for the seating count.",
  },
  {
    id: "74461666dd6e5a",
    at: "2026-02-01T10:03:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "ideal, thank you! can I bring the dog?",
  },
  {
    id: "4f55fd1fc2d0e0",
    at: "2026-02-01T10:07:00.000Z",
    channel: "chat",
    title: "Lin",
    body: "only if he takes phone calls",
  },
  {
    id: "52ed848d4e42be",
    at: "2026-02-03T11:48:00.000Z",
    channel: "mail",
    title: "Confirmed at last",
    body: "Hello everyone,\n\nThank you to the two people who came round yesterday to help measure up. We tried moving the long tables against the side wall and putting the tea things outside the double doors. That leaves just enough space for two rows of chairs at the back, though you end up with the speaker right by your ear if you're in the last seat. Someone suggested pulling the doors right back and using the corridor. Unfortunately we share that with the evening sewing class.\n\nMarch listening party moved to the sorting hall on the ground floor. Step-free entry from the bakery yard. The fire officer says forty-eight people total, including helpers. Sorry, I know lots more wanted to come. Lin",
  },
  {
    id: "529171844500da",
    at: "2026-01-21T09:30:00.000Z",
    channel: "files",
    title: "Production signoffs",
    body: "Night bus / voice clearances. Conductor approved for room and one broadcast, credit Chispa. No reuse on demand. Drivers' chorus still awaiting an answer. Form countersigned by Leo.",
    arrived: "2026-02-04T12:15:00.000Z",
  },
  {
    id: "f04c8337952075",
    at: "2026-02-06T10:04:00.000Z",
    channel: "notes",
    title: "People and plates",
    body: "Six helpers in the sorting hall on party night, myself included. We all want food. Two of us want vegan. Don't issue more than 42 public tickets.",
  },
  {
    id: "f349452368ba52",
    at: "2026-02-07T09:27:00.000Z",
    channel: "mail",
    title: "Order confirmation",
    body: "Reserved for the radio club on 7 March, 46 hot rolls including six vegan. Balance due on delivery. If you change the ratio I'll need to know the week before. Cheers, Tess at the bakery.",
  },
  {
    id: "d158230a91bacf",
    at: "2026-02-10T14:12:00.000Z",
    channel: "files",
    title: "Your ticket for the night bus",
    body: "Venue reminder from the club's box office. Old exchange, blue room, use the side gate on Rope alley for the lift. Please allow fifteen minutes to make your way through the market stalls before the first bell. The pavement outside the café can get congested if people queue for doughnuts and we share the street with a gym that has a big Saturday evening class. Bikes can go in the racks behind the clock. We have a small cloakroom but no lockers. Present your ticket at the entrance. We cannot reserve individual seats.",
  },
  {
    id: "086f0d2239532a",
    at: "2026-02-11T12:28:00.000Z",
    channel: "mail",
    title: "Rehearsal and script prep",
    body: "Leo here. The sound desk is mine all evening on 7 March. Please don't assign me captions as well. Set the desk clock to local time, it was an hour fast at the last talk.",
  },
  {
    id: "1fa45324d1bce7",
    at: "2026-02-11T12:30:00.000Z",
    channel: "chat",
    title: "Radio kitchen",
    body: "Tess: two Leos, one desk, three phones. grand",
  },
  {
    id: "af94303ad6f270",
    at: "2026-02-13T17:14:00.000Z",
    channel: "chat",
    title: "A word from Lin",
    body: "Nope. Tickets were printed in January. We're still in the sorting hall for the party.",
  },
  {
    id: "e02aeecce5f104",
    at: "2026-02-14T09:54:00.000Z",
    channel: "chat",
    title: "Tess",
    body: "that's my cousin Tess on the bread order. She does invoicing, I just get to taste things. I can do the table in the break if you want",
  },
  {
    id: "89a901c8b8483a",
    at: "2026-02-18T10:59:00.000Z",
    channel: "voice",
    title: "Llamada de Tomás",
    body: "Para el montaje del autobús nocturno, podéis sacar el ruido de mi máquina de billetes, también en la emisión. Mi voz se queda en la escucha del sábado. Nada mío en internet.",
  },
  {
    id: "74607b38041aad",
    at: "2026-02-20T19:48:00.000Z",
    channel: "files",
    title: "Cover list for the hall",
    body: "Listening party, 7 March. Staff note for the hall.\n\nPeople have been phoning the office asking if they can sit and listen without telling a story. Of course they can. If someone is worried about being recorded, point out that the two microphones are for the panel and that there is nothing running in the audience. At the interval we'll take the phones in the little booth. People in the room can use the house phone if they want to join in.\n\nCaptions — Sacha until close. Phone desk Lin 17:30–18:45 then Lion until 20:00. Mixer — Leo. Audience count at 18:45. Lin has asked for the phone and the mixer to be at opposite ends of the long table.",
  },
  {
    id: "c8146a07fd4e9f",
    at: "2026-02-21T10:18:00.000Z",
    channel: "mail",
    title: "A couple of changes",
    body: "Two regular tickets for the night bus party handed back, both had ordered ordinary rolls. Can you reduce the total to 44 and keep all six vegan? Sacha to bakery",
    thread: "30fad19d9230f7",
  },
  {
    id: "7df006c5bc9ff9",
    at: "2026-02-23T14:12:00.000Z",
    channel: "mail",
    title: "Re",
    body: "Done. Forty-four rolls, six of them vegan, same price of £3.20 each across the board. Collection only now I'm afraid, the driver has the day off.",
    thread: "30fad19d9230f7",
    replyTo: "c8146a07fd4e9f",
  },
  {
    id: "72ea94ea345aa4",
    at: "2026-02-25T14:14:00.000Z",
    channel: "chat",
    title: "Front desk",
    body: "Lin: please tell anyone coming for the listening party to use the print shop passage. The bakery yard will be fenced after lunch. Smooth tarmac all the way to the sorting hall.",
    thread: "a5c20c676cf674",
  },
  {
    id: "1b8f71d220d46b",
    at: "2026-02-14T08:09:00.000Z",
    channel: "mail",
    title: "Delivery window",
    body: "Deliveries to the old exchange on Saturday via the bakery yard until noon only. Maintenance crews are coming in with the long ladders and we need space to turn them. The passage by the print shop is for pedestrians.",
    arrived: "2026-02-26T10:30:00.000Z",
  },
  {
    id: "b257d798746f90",
    at: "2026-02-26T20:42:00.000Z",
    channel: "chat",
    title: "Tess",
    body: "trolley lady = woman with the whistle? my brother reckons it's his neighbour",
  },
  {
    id: "d164c446f84117",
    at: "2026-02-28T15:39:00.000Z",
    channel: "chat",
    title: "Tess from the bakery",
    body: "It's my cousin who can do the phone shift, definitely not me! Please send someone round for the rolls by 11:45 on Saturday or the trays will go back to the kitchen.",
  },
  {
    id: "be0aaf9c3fe95a",
    at: "2026-03-01T08:48:00.000Z",
    channel: "chat",
    title: "Lin",
    body: "I can collect the bakery order for the party. I will meet you behind the flower stall at 11:20 with the empty trolley.",
    deleted: "2026-03-06T10:12:00.000Z",
  },
  {
    id: "53ffba3c30b7ed",
    at: "2026-03-02T12:58:00.000Z",
    channel: "ledger",
    title: "Expenses paid",
    body: "Studio lunch on the recording day. £40 to Tess for sandwich trays. No claim on the party budget.",
  },
  {
    id: "9a9ad2bcc55479",
    at: "2026-03-02T16:32:00.000Z",
    channel: "files",
    title: "Desk instructions",
    body: "Please check the fader on the left before you start. It has been sticking halfway and I've left some masking tape by the point where it jumps. We also have a low hum on one of the cables from the little deck. Easier to pull it all the way to the left than to prod it about when you're on air.\n\nI've evened out the levels on the interviews. The two brothers keep speaking over each other. It sounds odd at first, like the tape has slipped, but they just finish each other's sentences. Leave that bit alone.\n\nThe night bus master for FM now opens with the dry click of the ticket punch followed by Tess. There is no conductor speech. The listening copy still has the full interview with Tomás. On air, fade before the whistle, otherwise you hear the next loop.",
  },
  {
    id: "eeab2e31bc1447",
    at: "2026-03-04T06:49:00.000Z",
    channel: "mail",
    title: "Changement de salle de cours",
    body: "Lion ici. Impossible de rejoindre le standard avant 19 h 15 samedi. Ma classe a déménagé de l'autre côté du fleuve. Je préviens aussi Lin.",
  },
  {
    id: "17e2727961c079",
    at: "2026-03-04T08:57:00.000Z",
    channel: "chat",
    title: "Tess",
    body: "if there's still a gap on phones at the listening party I can do quarter to seven until quarter past. I won't be able to run the food table at the same time though.",
    thread: "5fe921ac02eec6",
  },
  {
    id: "cc72ada7691dbb",
    at: "2026-03-05T16:59:00.000Z",
    channel: "chat",
    title: "Lin",
    body: "Thanks, Tess, I've put you down for that half hour on phones. The food table can stay shut until Lion arrives. I'll tell the kitchen to put their feet up.",
    thread: "5fe921ac02eec6",
    replyTo: "17e2727961c079",
  },
  {
    id: "6b08457cd79db7",
    at: "2026-03-06T11:27:00.000Z",
    channel: "chat",
    title: "Lin",
    body: "Lift fixed ahead of time! The blue room is free for our Sunday language circle now. I like the hall for the radio crowd so let's leave that booking alone.",
  },
  {
    id: "b2d1babdc51c0a",
    at: "2026-03-06T16:45:00.000Z",
    channel: "chat",
    title: "Tess",
    body: "anyone picking up the rolls tomorrow? can't find the message",
  },
  {
    id: "2ff199bf39c648",
    at: "2026-03-07T12:07:00.000Z",
    channel: "ledger",
    title: "Card slip from the bakery",
    body: "Radio club order, 44 rolls collected. £100.80 balance paid by club card. Customer brought two empty trays back and borrowed one foil blanket. No charge for the blanket.",
  },
  {
    id: "7e59b36894bfc1",
    at: "2026-03-07T14:22:00.000Z",
    channel: "chat",
    title: "Front desk",
    body: "Lin: they've left a pallet across it. For this evening use the ramp under the clock. tested it with the trolley",
    thread: "a5c20c676cf674",
    replyTo: "72ea94ea345aa4",
  },
  {
    id: "d9b20a702327c3",
    at: "2026-03-07T14:29:00.000Z",
    channel: "notes",
    title: "Do before the doors open",
    body: "Check with Lin about the clock sign, straighten out the queue rope. Check if we need to bring the handbell down from upstairs.",
  },
  {
    id: "1a335a3f56e177",
    at: "2026-03-07T18:08:00.000Z",
    channel: "chat",
    title: "Front desk",
    body: "are we counting the six on lanyards too?",
  },
  {
    id: "718e158f85ed0f",
    at: "2026-03-07T18:10:00.000Z",
    channel: "chat",
    title: "Front desk",
    body: "Door count in the sorting hall at the first bell was 37 guests, six of us working. The ramp is wet, I've put the mat back.",
  },
  {
    id: "2a4651be6c8d63",
    at: "2026-03-07T19:24:00.000Z",
    channel: "chat",
    title: "Radio kitchen",
    body: "Léo: je viens de prendre le standard à 19 h 22, merci à Tess d'avoir attendu. Sous-titres impeccables Sacha.",
  },
  {
    id: "da9a425655fef0",
    at: "2026-03-08T11:30:00.000Z",
    channel: "notes",
    title: "Things to keep from last night",
    body: "Someone at the exchange knew all the stops in reverse order. The chairs scraped but everyone fell quiet for the punch. On the bus back Maya and I tried to remember the colour of the upstairs seats.",
  },
  {
    id: "a7a1a6ef2b49c0",
    at: "2026-03-15T21:10:00.000Z",
    channel: "chat",
    title: "Radio kitchen",
    body: "Leo: transmitter log signed off. Tess went out, followed by the brothers. I dropped the ticket punch at the last second because I opened the wrong cart. Sorry, Sacha. The night bus special still came out bang on time.",
  },
];

export const radioQuestions: StreamQuestion[] = [
  {
    id: "5ab0a59cb3bb59",
    asOf: "2026-01-16T09:42:00.000Z",
    kind: "paraphrase",
    question:
      "How should someone avoiding stairs get in to the listening party and where are we sitting?",
    answer:
      "Use the side gate on Rope alley and take the lift to the upstairs switch room, also called the blue room.",
    evidence: [
      { id: "b3e37fd1bef45d", anchor: "The side gate on Rope alley leads straight to the lift" },
    ],
  },
  {
    id: "068ed01dd996a3",
    asOf: "2026-01-16T10:15:00.000Z",
    kind: "paraphrase",
    question: "Can the conductor’s voice go out on FM, and what about the web player?",
    answer: "Tomás allows one FM broadcast, but no web playback.",
    evidence: [
      { id: "0dcc1728bc8556", anchor: "Tomás, retired conductor" },
      { id: "adc28137e095df", anchor: "in the room at the exchange and on FM once" },
    ],
  },
  {
    id: "fa4a60c309498f",
    asOf: "2026-01-19T21:52:00.000Z",
    kind: "native",
    question: "What job do I have at the exchange on 7 March, and for how long?",
    answer: "Sacha is on the phones, 17:30–20:00, two and a half hours.",
    evidence: [{ id: "1238ef722f5d23", anchor: "Sacha on phones from 17:30 to 20:00" }],
  },
  {
    id: "917ef9c9c5dc83",
    asOf: "2026-02-03T12:51:00.000Z",
    kind: "paraphrase",
    question:
      "How should someone avoiding stairs get in to the listening party and where are we sitting?",
    answer: "Enter through the bakery yard. The party has moved to the ground-floor sorting hall.",
    evidence: [{ id: "52ed848d4e42be", anchor: "Step-free entry from the bakery yard" }],
  },
  {
    id: "b45d284900960f",
    asOf: "2026-02-05T13:01:00.000Z",
    kind: "history",
    question: "Can the conductor’s voice go out on FM, and what about the web player?",
    answer:
      "No to both. The original offline restriction still applies and Tomás withdrew broadcast consent after the signed sheet was dated.",
    evidence: [
      { id: "0dcc1728bc8556", anchor: "Tomás, retired conductor" },
      { id: "529171844500da", anchor: "Conductor approved for room and one broadcast" },
      { id: "f7c5923a80c126", anchor: "Retiro el permiso para emitirla por radio" },
    ],
  },
  {
    id: "b0163eef99cb02",
    asOf: "2026-02-08T11:59:00.000Z",
    kind: "joint",
    question:
      "If the whole crew comes and everyone with a food ticket turns up, how many other listeners can we still let in?",
    answer:
      "Two, assuming no other guests. Six helpers and forty food ticket holders use 46 of 48 places.",
    evidence: [
      { id: "52ed848d4e42be", anchor: "forty-eight people total" },
      { id: "42e4bd3b997f74", anchor: "forty tickets marked food" },
      { id: "f04c8337952075", anchor: "Six helpers in the sorting hall" },
    ],
  },
  {
    id: "d728f802029a11",
    asOf: "2026-02-08T16:38:00.000Z",
    kind: "joint",
    question: "Did the radio food order include everyone who ticked vegan, even the helpers?",
    answer:
      "Yes. Four ticket holders and two crew wanted vegan rolls, matching the six included in the bakery order.",
    evidence: [
      { id: "42e4bd3b997f74", anchor: "four people who asked for a vegan roll" },
      { id: "f04c8337952075", anchor: "Two of us want vegan" },
      { id: "f349452368ba52", anchor: "including six vegan" },
    ],
  },
  {
    id: "a6eb2222da8485",
    asOf: "2026-02-19T13:01:00.000Z",
    kind: "multilingual",
    question:
      "Est-ce que l’accord du conducteur pour la radio s’étend à ses paroles et à la machine ?",
    answer:
      "Only the ticket machine sound can go on air. Tomás reserves his spoken interview for the in-person listening session.",
    evidence: [
      { id: "0dcc1728bc8556", anchor: "Tomás, retired conductor" },
      { id: "89a901c8b8483a", anchor: "ruido de mi máquina de billetes, también en la emisión" },
    ],
  },
  {
    id: "327917a33c7f1e",
    asOf: "2026-02-24T10:26:00.000Z",
    kind: "history",
    question: "How many non-vegan rolls do we have coming now, and how did the total change?",
    answer:
      "38 ordinary rolls. The order dropped from 46 to 44 after two ordinary orders were returned. All six vegan rolls stayed.",
    evidence: [
      { id: "f349452368ba52", anchor: "46 hot rolls" },
      { id: "c8146a07fd4e9f", anchor: "both had ordered ordinary rolls" },
      { id: "7df006c5bc9ff9", anchor: "Forty-four rolls, six of them vegan" },
    ],
  },
  {
    id: "e2436eec634684",
    asOf: "2026-02-26T17:35:00.000Z",
    kind: "ambiguous",
    question:
      "On the call I heard a name that sounded like Leo. What did they sign up for at the listening party?",
    answer:
      "Do you mean Leo or Léo? Leo without the accent mixes sound. Léo, also known as Lion, takes the phone desk after Lin at 18:45.",
    evidence: [
      { id: "9a6a0c8e69841c", anchor: "Léo with the accent" },
      { id: "74607b38041aad", anchor: "then Lion until 20:00. Mixer — Leo" },
    ],
  },
  {
    id: "f3dacce9222128",
    asOf: "2026-02-26T17:53:00.000Z",
    kind: "history",
    question: "What job do I have at the exchange on 7 March, and for how long?",
    answer:
      "Sacha is now on captions until close. The cover list supersedes the old phone shift and gives no exact caption end time.",
    evidence: [
      { id: "1238ef722f5d23", anchor: "Sacha on phones" },
      { id: "74607b38041aad", anchor: "Sacha until close" },
    ],
  },
  {
    id: "65f05f37dce4fa",
    asOf: "2026-02-27T09:47:00.000Z",
    kind: "multilingual",
    question:
      "¿Podemos publicar en la web la historia del carrito y el sonido de la máquina de billetes juntos?",
    answer:
      "No. Tess allows her shopping trolley story online. Tomás allows the ticket punch on air but nothing of his on the internet.",
    evidence: [
      { id: "63987f6f7a4046", anchor: "shopping trolley bit can go on the website" },
      { id: "89a901c8b8483a", anchor: "Nada mío en internet" },
    ],
  },
  {
    id: "2cd2c8f03ca8d5",
    asOf: "2026-02-27T11:15:00.000Z",
    kind: "paraphrase",
    question:
      "How should someone avoiding stairs get in to the listening party and where are we sitting?",
    answer:
      "Take the print shop passage to the sorting hall. The bakery yard will be fenced after lunch.",
    evidence: [{ id: "72ea94ea345aa4", anchor: "use the print shop passage" }],
  },
  {
    id: "c6aa1cdf855465",
    asOf: "2026-03-02T10:06:00.000Z",
    kind: "paraphrase",
    question:
      "Who said they’d collect the bakery order for the party, and where was I to meet them?",
    answer: "Lin offered to collect it. Meet behind the flower stall at 11:20.",
    evidence: [{ id: "be0aaf9c3fe95a", anchor: "meet you behind the flower stall at 11:20" }],
  },
  {
    id: "1f4d26ee76f867",
    asOf: "2026-03-03T17:03:00.000Z",
    kind: "history",
    question:
      "Did we put Chispa’s voice on the broadcast master the way the kitchen group thought?",
    answer:
      "No. Chispa is Tomás, the conductor. Leo’s grid put him first, but the FM master has the punch sound then Tess, without his speech.",
    evidence: [
      { id: "0dcc1728bc8556", anchor: "called him Chispa" },
      { id: "0f73c44f7f5491", anchor: "Chispa first on FM" },
      { id: "9a9ad2bcc55479", anchor: "There is no conductor speech" },
    ],
  },
  {
    id: "c87465529cc6e4",
    asOf: "2026-03-04T10:35:00.000Z",
    kind: "joint",
    question:
      "Is anyone confirmed for the whole gap on the party phones while Lion gets across the river?",
    answer:
      "No confirmed replacement yet. Lin finishes at 18:45, Lion cannot arrive before 19:15 and Tess has only offered to fill the gap.",
    evidence: [
      { id: "74607b38041aad", anchor: "Lin 17:30–18:45" },
      { id: "eeab2e31bc1447", anchor: "avant 19 h 15" },
      { id: "17e2727961c079", anchor: "if there's still a gap" },
    ],
  },
  {
    id: "4cd44920bffe68",
    asOf: "2026-03-05T17:11:00.000Z",
    kind: "joint",
    question:
      "Is anyone confirmed for the whole gap on the party phones while Lion gets across the river?",
    answer: "Yes, Lin confirmed Tess for 18:45 to 19:15. She offered precisely that interval.",
    evidence: [
      { id: "eeab2e31bc1447", anchor: "Impossible de rejoindre le standard avant 19 h 15" },
      { id: "17e2727961c079", anchor: "quarter to seven until quarter past" },
      { id: "cc72ada7691dbb", anchor: "put you down for that half hour on phones" },
    ],
  },
  {
    id: "935dedf61aca00",
    asOf: "2026-03-05T19:53:00.000Z",
    kind: "joint",
    question: "Why won’t the food table at the radio party open at quarter to seven?",
    answer:
      "Tess cannot handle both tables. Lin confirmed her phone cover and will keep the food table closed until Lion arrives.",
    evidence: [
      { id: "17e2727961c079", anchor: "won't be able to run the food table" },
      { id: "cc72ada7691dbb", anchor: "food table can stay shut" },
    ],
  },
  {
    id: "e350e351bc3a58",
    asOf: "2026-03-06T12:19:00.000Z",
    kind: "joint",
    question: "Do the bakery and the yard have the same Saturday cutoff? Which comes first?",
    answer:
      "No. Pick up the rolls by 11:45. Deliveries via the exchange’s bakery yard stop at noon, 15 minutes later.",
    evidence: [
      { id: "d164c446f84117", anchor: "by 11:45 on Saturday" },
      { id: "1b8f71d220d46b", anchor: "until noon only" },
    ],
  },
  {
    id: "ba9ab3d6ea2e78",
    asOf: "2026-03-06T16:00:00.000Z",
    kind: "history",
    question:
      "The ticket says blue room and I hear the lift works again. Is that where the party ended up?",
    answer:
      "No. The advance tickets were outdated. The lift fix let the language circle use the blue room, but the radio party stays in the sorting hall.",
    evidence: [
      { id: "af94303ad6f270", anchor: "Tickets were printed in January" },
      { id: "6b08457cd79db7", anchor: "leave that booking alone" },
    ],
  },
  {
    id: "eae95c9c4ff943",
    asOf: "2026-03-06T18:22:00.000Z",
    kind: "absent",
    question:
      "Who said they’d collect the bakery order for the party, and where was I to meet them?",
    answer: "The available conversation does not identify a volunteer or meeting place.",
    evidence: [],
  },
  {
    id: "a110fb35e6358e",
    asOf: "2026-03-06T18:31:00.000Z",
    kind: "ambiguous",
    question: "What did Tess say she'd be doing on the seventh?",
    answer:
      "Which cousin? The volunteer agreed to cover the phones. The other Tess is at the bakery arranging roll collection and expressly ruled out taking the phone shift.",
    evidence: [
      { id: "e02aeecce5f104", anchor: "my cousin Tess on the bread order" },
      { id: "d164c446f84117", anchor: "my cousin who can do the phone shift" },
      { id: "cc72ada7691dbb", anchor: "Thanks, Tess" },
    ],
  },
  {
    id: "a86b3133dc67d0",
    asOf: "2026-03-07T12:35:00.000Z",
    kind: "native",
    question: "How much did the bakery charge for the loan of the insulating cover?",
    answer: "Nothing. The borrowed foil blanket was free of charge.",
    evidence: [{ id: "2ff199bf39c648", anchor: "No charge for the blanket" }],
  },
  {
    id: "062dd9cc30ff68",
    asOf: "2026-03-07T12:45:00.000Z",
    kind: "joint",
    question:
      "Was the night bus club charged twice for the roll deposit, or does the final payment check out?",
    answer:
      "It checks out. 44 at £3.20 is £140.80. After the £40 deposit the card slip shows exactly the £100.80 balance.",
    evidence: [
      { id: "7df006c5bc9ff9", anchor: "same price of £3.20" },
      { id: "3815ec6d3a9890", anchor: "£40.00" },
      { id: "2ff199bf39c648", anchor: "£100.80 balance paid" },
    ],
  },
  {
    id: "f1b224a49d96a7",
    asOf: "2026-03-07T15:05:00.000Z",
    kind: "history",
    question:
      "How should someone avoiding stairs get in to the listening party and where are we sitting?",
    answer:
      "Use the ramp under the clock to reach the sorting hall. A pallet blocks the previously recommended print shop passage.",
    evidence: [
      { id: "72ea94ea345aa4", anchor: "print shop passage" },
      { id: "7e59b36894bfc1", anchor: "use the ramp under the clock" },
    ],
  },
  {
    id: "b2d4ac7433069f",
    asOf: "2026-03-07T18:45:00.000Z",
    kind: "joint",
    question:
      "How many more people would have fit at the first bell, counting the crew against the limit?",
    answer: "Five more. There were 37 guests and six helpers against a limit of 48 people.",
    evidence: [
      { id: "52ed848d4e42be", anchor: "forty-eight people total, including helpers" },
      { id: "718e158f85ed0f", anchor: "37 guests, six of us working" },
    ],
  },
  {
    id: "677a89a8b268b5",
    asOf: "2026-03-07T18:53:00.000Z",
    kind: "joint",
    question:
      "If we’d given everyone at the first bell one hot roll, would we have run out? What if the sorting hall had been full?",
    answer:
      "At 37 guests plus six crew, the 44 rolls would leave one spare. A full hall of 48 would have left us four short.",
    evidence: [
      { id: "2ff199bf39c648", anchor: "44 rolls collected" },
      { id: "718e158f85ed0f", anchor: "37 guests, six of us working" },
      { id: "52ed848d4e42be", anchor: "forty-eight people total" },
    ],
  },
  {
    id: "cf252653917c35",
    asOf: "2026-03-07T19:52:00.000Z",
    kind: "multilingual",
    question:
      "Combien de minutes de plus que prévu la remplaçante au standard a-t-elle assuré après son créneau ?",
    answer: "Seven minutes. Tess agreed to finish at 19:15 but Léo took over at 19:22.",
    evidence: [
      { id: "17e2727961c079", anchor: "until quarter past" },
      { id: "cc72ada7691dbb", anchor: "that half hour on phones" },
      { id: "2a4651be6c8d63", anchor: "à 19 h 22" },
    ],
  },
  {
    id: "122413ed15374a",
    asOf: "2026-03-16T08:52:00.000Z",
    kind: "history",
    question:
      "Did the night bus show actually start with that machine sound they put on the master?",
    answer:
      "No. The master opened with the punch but Leo cued the wrong cart and dropped that sound from the broadcast.",
    evidence: [
      { id: "9a9ad2bcc55479", anchor: "opens with the dry click of the ticket punch" },
      { id: "a7a1a6ef2b49c0", anchor: "I dropped the ticket punch" },
    ],
  },
  {
    id: "96f00d8bc42202",
    asOf: "2026-03-16T09:31:00.000Z",
    kind: "absent",
    question: "What was the name of the passenger who whistled the stops?",
    answer: "Her name is unknown.",
    evidence: [],
  },
];
