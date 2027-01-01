// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Probe } from "./index.js";

// The key is the native fixture row, including nested message lists. No
// question needs to know how the connector names or numbers its records.
export const records: Probe[] = [
  {
    id: "q067",
    kind: "native",
    question:
      "Robin and Maya both messaged me about our spring 2023 move. What happened on 1 March, what date slipped by a week, and when did Maya say we actually slept at the new place?",
    evidence: [
      {
        key: "whatsapp-messages/messages.json/8003",
        part: "native",
        anchor: "keys collected 1 March",
      },
      {
        key: "whatsapp-messages/messages.json/8004",
        part: "native",
        anchor: "Saturday 22 April, not 15 April",
      },
      {
        key: "whatsapp-messages/messages.json/8005",
        part: "native",
        anchor: "First night in Fictional Gardens",
      },
    ],
    answer:
      "We got the keys on 1 March and still lived in Example Street. The planned 15 April move slipped to 22 April 2023, when Maya confirmed our first night.",
  },
  {
    id: "q068",
    kind: "native",
    question:
      "If I go to the place and time in my calendar for Daniel’s October birthday, what will I get wrong? How early did I promise Nora I’d help that day?",
    evidence: [
      { key: "google-calendar/events.json/702", part: "native", anchor: "19:00 at 18 Sample Walk" },
      {
        key: "whatsapp-messages/messages.json/8018",
        part: "native",
        anchor: "Guests arrive at 18:15, surprise at 18:30",
      },
    ],
    answer:
      "The calendar’s 19:00 at 18 Sample Walk is obsolete. On 10 October 2026 I promised to help at 10:00. Guests arrive at Example Hall, 88 Sample Road at 18:15 for the 18:30 surprise.",
  },
  {
    id: "q069",
    kind: "native",
    question:
      "I offered to help with Daniel’s surprise. Is the wrapping paper still on my shopping list just because its due date is before the party?",
    evidence: [{ key: "things/tasks.json/201", part: "native", anchor: "Already bought" }],
    answer: "No. The wrapping paper is already bought and the task is complete.",
  },
  {
    id: "q070",
    kind: "native",
    question:
      "Priya, Elliot and Jamie borrowed the compact, the railway book and the green bag. Which return is still only a promise, and what proof did I give for the other two?",
    evidence: [
      {
        key: "apple-imessage/messages.json/2503",
        part: "native",
        anchor: "silver Lumina camera is still with me",
      },
      { key: "apple-imessage/messages.json/2505", part: "native", anchor: "Found it, thanks" },
      { key: "apple-imessage/messages.json/2507", part: "native", anchor: "back in the cupboard" },
    ],
    answer:
      "Priya promised to return my camera the next Thursday. I confirmed finding Elliot’s book on the kitchen table and said Jamie’s bag was back in the cupboard.",
  },
  {
    id: "q071",
    kind: "native",
    question:
      "How much did the little coffee machine cost, when did I log that it stopped heating, and does its warranty still have time left on that date?",
    evidence: [
      { key: "gmail/messages.json/2517", part: "native", anchor: "£249 paid" },
      {
        key: "apple-notes/notes.json/202",
        part: "native",
        anchor: "stopped heating on 2026-09-26",
      },
      {
        key: "google-drive/files.json/504",
        part: "native",
        anchor: "two years from original purchase",
      },
    ],
    answer:
      "The Ember Mini cost £249. The 26 September 2026 fault falls within two years of the 29 June 2026 purchase. Manufacturing fault coverage still needs proof and matching serial.",
  },
  {
    id: "q072",
    kind: "native",
    question:
      "Is the £18 book credit in September evidence that the climbing school kept its promise? Which amount and statement label did they actually tell me to look for?",
    evidence: [
      { key: "gmail/messages.json/2518", part: "native", anchor: "ROCKLIGHT LEARNING" },
      { key: "gmail/messages.json/2519", part: "native", anchor: "£18 refund" },
    ],
    answer:
      "No. The book refund concerns a separate order. The cancelled course was due £84 under ROCKLIGHT LEARNING.",
  },
  {
    id: "q073",
    kind: "native",
    question:
      "I remember a France trip in May with the car only in the middle. Can you use our arrival and home texts to count calendar days away and the rental confirmation for the number of days we had the car?",
    evidence: [
      {
        key: "whatsapp-messages/messages.json/8015",
        part: "native",
        anchor: "just arrived off the train",
      },
      {
        key: "whatsapp-messages/messages.json/8016",
        part: "native",
        anchor: "Back home in London",
      },
      { key: "gmail/messages.json/2512", part: "native", anchor: "Four-day rental" },
    ],
    answer:
      "Eight calendar days including arrival on 1 May and return on 8 May 2025. The car was booked for four days from 2 to 6 May.",
  },
  {
    id: "q074",
    kind: "native",
    question:
      "For that May stay in Saint-Malo, Rennes and near Paris, what did the final room bookings add up to in pounds, and should the stray £90 from April go on top?",
    evidence: [
      { key: "gmail/messages.json/2514", part: "native", anchor: "£210 booked GBP" },
      { key: "gmail/messages.json/2513", part: "native", anchor: "£90 refund" },
    ],
    answer:
      "The final bookings total £530 from £240, £210 and £80. The duplicate room was cancelled and the £90 returned, so leave it out.",
  },
  {
    id: "q075",
    kind: "native",
    question:
      "How much did Maya say she actually sent over for our France split and which out-of-pocket expenses did she specifically leave separate?",
    evidence: [
      { key: "whatsapp-messages/messages.json/8017", part: "native", anchor: "transferred £565" },
    ],
    answer:
      "She sent £565 towards half of the shared travel and card costs. Cash snacks were separate and their cost is unknown.",
  },
  {
    id: "q076",
    kind: "native",
    question:
      "I’ve found an old itinerary to Stockholm for August 2024. What dates was it for and can I count it as a trip or a charge?",
    evidence: [
      {
        key: "gmail/messages.json/2535",
        part: "native",
        anchor: "12 August 2024, return 18 August",
      },
      { key: "gmail/messages.json/2534", part: "native", anchor: "voided before any charge" },
    ],
    answer:
      "It was planned for 12–18 August 2024. The booking was cancelled before any charge. It supports neither a completed journey nor an expense.",
  },
  {
    id: "q077",
    kind: "native",
    question:
      "From the messages I sent Marc in summer 2019, where was my work placement, when did I get home, and had I given up my London flat?",
    evidence: [
      {
        key: "whatsapp-messages/messages.json/8024",
        part: "native",
        anchor: "I arrived in San Francisco",
      },
      {
        key: "whatsapp-messages/messages.json/8025",
        part: "native",
        anchor: "back at the London flat",
      },
    ],
    answer:
      "It was a ten-week placement in San Francisco and I kept my London residence. I reported returning on 8 September 2019.",
  },
  {
    id: "q078",
    kind: "native",
    question:
      "What did I agree with Thomas about a drink before the October show and what start time in London is printed on the reservation?",
    evidence: [
      {
        key: "whatsapp-messages/messages.json/8006",
        part: "native",
        anchor: "The Three Greyhounds",
      },
      { key: "gmail/messages.json/2505", part: "native", anchor: "20:00 Europe/London" },
    ],
    answer:
      "We agreed to meet at The Three Greyhounds at 19:00 on 3 October 2026. The Criterion booking starts at 20:00 London time.",
  },
  {
    id: "q079",
    kind: "native",
    question:
      "For the two winter visits to Lyon in 2017 and 2022, what dates did I tell Celine I’d arrived and what did I say each trip was for?",
    evidence: [
      {
        key: "whatsapp-messages/messages.json/8020",
        part: "native",
        anchor: "Visit parents for winter break",
      },
      {
        key: "whatsapp-messages/messages.json/8026",
        part: "native",
        anchor: "Winter family visit with Maya",
      },
    ],
    answer:
      "On 20 December 2017 I arrived for a winter break with my parents. On 21 December 2022 I arrived for a winter family visit with Maya.",
  },
  {
    id: "q080",
    kind: "native",
    question:
      "Did we actually reach Porto on our honeymoon, and how many days after our wedding was the arrival? Use the biography and a message from the trip.",
    evidence: [
      {
        key: "apple-notes/notes.json/200",
        part: "native",
        anchor: "Married Maya Reeves on 15 June 2024",
      },
      {
        key: "whatsapp-messages/messages.json/8028",
        part: "native",
        anchor: "I arrived in Porto today",
      },
    ],
    answer:
      "Yes. The wedding was 15 June 2024 and I confirmed arrival in Porto on 23 June, eight days later.",
  },
];
