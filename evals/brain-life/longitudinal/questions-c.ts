// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamQuestion } from "../stream/types.js";

export const questionsC: StreamQuestion[] = [
  {
    id: "ef517b3b77c789caefad6392",
    asOf: "2019-07-18T06:05:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "For my first picnic ride with Pip, where do I wait for the passenger boat, and what has to come off before that bit of kit folds?",
    answer:
      "Wait at Reed Steps, not by the lion. Pip is Jo Ridley's trailer and you have to remove its wheels first.",
    evidence: [
      {
        id: "e2de81f7f1bff5b7033ad055",
        anchor: "The regular boat goes from Reed Steps. The big car boat uses the lion quay.",
      },
      {
        id: "4db64927926ca2731f1d7471",
        anchor: "everyone calls it Pip. It folds, but you have to take the wheels off first.",
      },
      {
        id: "6cad52d940186abc614de49a",
        anchor: "I'll use Pip for the picnic boxes.",
      },
    ],
  },
  {
    id: "d3dd41edcddd593724f3d000",
    asOf: "2020-04-29T18:03:00.000Z",
    kind: "paraphrase",
    holdout: true,
    question:
      "I'm sorting puncture spares and found a tube with a red band. Can I keep it as a spare for the yellow bird trailer?",
    answer:
      "No. The red-banded 20-inch tube belongs on your folding bike. Pip, the yellow bird trailer, takes 16-inch tyres.",
    evidence: [
      {
        id: "4db64927926ca2731f1d7471",
        anchor: "The kids painted a yellow pipit on it and now everyone calls it Pip.",
      },
      {
        id: "45fae7103674436f42eedf90",
        anchor:
          "Pip runs on sixteen-inch tyres. The twenty-inch inner tube with the red band is for my folding bike",
      },
    ],
  },
  {
    id: "31dd7d04bfa82f9bcf0e3a73",
    asOf: "2020-07-20T09:18:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "Quel chemin Jo m'a-t-elle conseillé pour éviter les marches et combien de temps dois-je prévoir depuis l'horloge avec le pique-nique ?",
    answer:
      "Follow the willow promenade to the end, then go under the railway. Allow half an hour from the clock when loaded.",
    evidence: [
      {
        id: "e3f239be142f42f176bceace",
        anchor: "prends la promenade des saules jusqu'au bout et passe sous la voie ferrée.",
      },
      {
        id: "77f00fc14db635feb2ecc1e0",
        anchor:
          "With the trailer and the picnic I had to walk the last bend. Allow half an hour loaded from the clock.",
      },
    ],
  },
  {
    id: "5e45033adb9f915787fd6151",
    asOf: "2021-06-21T13:04:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Has Jo sorted both directions for the trailer on our first July Saturday? How should I present it at the ferry?",
    answer:
      "Only the outward trip was booked, under Bellamy. A Saturday trailer must be booked by phone and folded, which means taking off Pip's wheels.",
    evidence: [
      {
        id: "7bcf879000b932c680ce557d",
        anchor: "I booked the first Saturday in July, outward only, under Bellamy.",
      },
      {
        id: "18e094e72984747c545535c8",
        anchor: "On Saturdays we can take one folded trailer, booked by phone.",
      },
      {
        id: "4db64927926ca2731f1d7471",
        anchor: "It folds, but you have to take the wheels off first.",
      },
    ],
  },
  {
    id: "aace87db56c1d1ea2954af69",
    asOf: "2022-06-03T07:26:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "I remember spending a whole crossing hugging two wheels. Did we ever pack something to stop that happening again, and where is it?",
    answer:
      "Yes. Jo put the green straps in Pip's drawbar bag. They were meant to tie the removed wheels to the frame after folding.",
    evidence: [
      {
        id: "f1f144b4ad6678d1b25872f6",
        anchor: "leave two green straps in the drawbar bag so we can tie the wheels to the frame",
      },
      {
        id: "11824587c7950ad943310564",
        anchor: "She put the green straps and a fresh tube in its drawbar bag.",
      },
      {
        id: "4db64927926ca2731f1d7471",
        anchor: "It folds, but you have to take the wheels off first.",
      },
    ],
  },
  {
    id: "88614f68dc60f553b9271f6c",
    asOf: "2022-06-05T14:22:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Both transfers in my lunch break had the same wheel picture. Which one actually went towards the cycling group kit and did the new part get fitted?",
    answer:
      "The £12 payment to Jo Ridley bought the trailer light clips, which were fitted to Pip. The £30 to Ren was for the serving trolley.",
    evidence: [
      {
        id: "7273a16bb6f2524cce8e1a35",
        anchor:
          "Sent Ren £30 for my share of the trolley. The second payment, £12 to Jo Ridley, is for a set of light clips for the trailer.",
      },
      {
        id: "11824587c7950ad943310564",
        anchor: "Jo got the clips on Pip last week.",
      },
    ],
  },
  {
    id: "611a7f38fdd6430dbdd37b64",
    asOf: "2022-09-16T10:43:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Should I still treat the picnic trailer as Jo's personal loan and leave it with her each time I use it?",
    answer:
      "No. Jo originally lent you Pip but gave it to the estuary cycling group in September. Return it to the group's cage at the rowing shed.",
    evidence: [
      {
        id: "4db64927926ca2731f1d7471",
        anchor: "you can borrow my two-wheel trailer for the Wednesday rides.",
      },
      {
        id: "a88e9dbb4843ab445655e4e2",
        anchor: "Jo Ridley has given Pip to the estuary cycling group as of 4 September.",
      },
      {
        id: "a88e9dbb4843ab445655e4e2",
        anchor: "Return it after each outing to the group's cage at the rowing shed.",
      },
    ],
  },
  {
    id: "5829338b3144b03323d364cf",
    asOf: "2023-06-04T13:11:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "How much do I need on my card for both of us on the Brindle boat on the tenth, including the kit?",
    answer:
      "£24 in total. Two adult returns cost £16, two cycle supplements £6 and Pip's outbound-only crossing £2.",
    evidence: [
      {
        id: "698ccfde1d11f52f85b19d26",
        anchor: "10 June, me and Ivo, two grown-ups and two bikes.",
      },
      {
        id: "698ccfde1d11f52f85b19d26",
        anchor: "Pip goes over with us but stays at the island workshop for the week.",
      },
      {
        id: "b905c3beba5762b7d511b53c",
        anchor:
          "a day return for a foot passenger costs £8. Add £3 per cycle for the return. A folded trailer on a reserved Saturday crossing costs £2 each way.",
      },
    ],
  },
  {
    id: "faa177bdf7ed3a1bede3c80f",
    asOf: "2023-06-09T14:06:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "How much do I need on my card for both of us on the Brindle boat on the tenth, including the kit?",
    answer:
      "£21. Both adults are still returning, but Ivo dropped his bike, so it is £16 for two passengers, £3 for one cycle and £2 for Pip going one way.",
    evidence: [
      {
        id: "698ccfde1d11f52f85b19d26",
        anchor:
          "Pip goes over with us but stays at the island workshop for the week. Both of us riding home the same evening.",
      },
      {
        id: "c12ee48b3a78c085acd702c6",
        anchor:
          "I'm still coming on the tenth, but I'll be on foot both ways. Please cancel my bike slot.",
      },
      {
        id: "b905c3beba5762b7d511b53c",
        anchor:
          "a day return for a foot passenger costs £8. Add £3 per cycle for the return. A folded trailer on a reserved Saturday crossing costs £2 each way.",
      },
    ],
  },
  {
    id: "a661339af8fa91b874cab5dc",
    asOf: "2023-06-09T18:47:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Do I need to split the payments for tomorrow's boat tickets because Ivo's travelling later? What's the rule if he changes his mind again?",
    answer:
      "No. Ivo dropped the later-boat idea and plans to come early with you. If he travels later he needs separate arrangements, since the office only accepts one payment when everyone is together.",
    evidence: [
      {
        id: "23067b209775bbe1b784ccc9",
        anchor: "What if I take the second boat out and meet you there?",
      },
      {
        id: "b4bd87ef1c003c645f4a3057",
        anchor: "Scrap that. I'll be there early with you.",
      },
      {
        id: "b905c3beba5762b7d511b53c",
        anchor:
          "You can pay one fare for the whole party if everyone is there together. If anyone comes on a later sailing they'll have to make their own arrangements.",
      },
    ],
  },
  {
    id: "bf9ea96c70eb04e0fe9577aa",
    asOf: "2023-06-12T08:32:00.000Z",
    kind: "absent",
    holdout: true,
    question: "Exactly how much did Ivo pay for our lunch on Brindle on Saturday?",
    answer:
      "Ivo bought lunch but the amount is unknown. Settling up informally does not establish the price.",
    evidence: [],
  },
  {
    id: "cfd4388d86e83ef70f523f32",
    asOf: "2024-03-14T15:14:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Ivo brought me a leather-tag key. Can I use that one to drop the trailer in its temporary home after the flood?",
    answer:
      "No. He brought the blue tag for the first aid locker. The temporary net loft on Ash Lane takes the red tag, which Ivo left with the boat builder.",
    evidence: [
      {
        id: "50716e5c26ec6164619383bf",
        anchor:
          "For now drop the trailer at the old net loft on Ash Lane, by the pots. My spare key for it has a red leather tag.",
      },
      {
        id: "b99cd2b7af66f2c7e8a7769d",
        anchor: "I left the red one with the boat builder in the end.",
      },
      {
        id: "b99cd2b7af66f2c7e8a7769d",
        anchor:
          "The one I brought you is the blue leather tag. Jo says that one's for the cycle group's little first aid locker.",
      },
    ],
  },
  {
    id: "386db300eadd683f75a0fd28",
    asOf: "2024-05-06T18:41:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "I'm leading a ride this week. Do I keep the key we used after the flood, and where do I put Pip now?",
    answer:
      "Return the red-tag net loft key to Jo Ridley by 10 May even as ride leader. Pip goes back to the group cage at the reopened rowing shed.",
    evidence: [
      {
        id: "50716e5c26ec6164619383bf",
        anchor:
          "the old net loft on Ash Lane, by the pots. My spare key for it has a red leather tag.",
      },
      {
        id: "6f6779d171fbbb7e02ba4a15",
        anchor: "The rowing shed has reopened. All kit is back in the cages.",
      },
      {
        id: "6f6779d171fbbb7e02ba4a15",
        anchor:
          "return the net loft keys to Jo Ridley by 10 May, even if you're leading a ride this week.",
      },
    ],
  },
  {
    id: "c78b0d906459e6470a3fec9c",
    asOf: "2024-07-26T10:43:00.000Z",
    kind: "paraphrase",
    holdout: true,
    question:
      "Where can I get a working rear light for tonight's parade, and which colour key should get me in?",
    answer:
      "The spare is behind the gauze in the first aid locker, which takes the blue leather-tag key.",
    evidence: [
      {
        id: "d0b73df031f7279e8c026342",
        anchor: "There's a spare red tail light behind the gauze.",
      },
      {
        id: "b99cd2b7af66f2c7e8a7769d",
        anchor:
          "the blue leather tag. Jo says that one's for the cycle group's little first aid locker.",
      },
    ],
  },
  {
    id: "6aef734ae629b3b14f167e4f",
    asOf: "2025-08-22T10:25:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "Quel numéro de casier Jo m'a-t-elle laissé pour le dimanche avec les vélos de location, et est-ce que je dois payer mon café ?",
    answer: "Locker 46. Your coffee is already paid for.",
    evidence: [
      {
        id: "54810687430297a06c1aa573",
        anchor: "ton numéro de casier, le 46. Le café est déjà payé.",
      },
    ],
  },
  {
    id: "8159441fffa694287d26c215",
    asOf: "2025-09-25T19:30:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "If I need the emergency red light before a ride, will either of my Wicket keys do? Remind me which tag and where to look.",
    answer:
      "Neither Wicket key. The yellow ribbon and shell are for the entrance and drying cupboard. The first aid locker takes the blue leather tag. The red light was last mentioned behind the gauze, so check it's still there.",
    evidence: [
      {
        id: "ef89b402481990dc145a5421",
        anchor:
          "Collected my new Wicket entrance key and tied a yellow ribbon round it. The shell is back on the old cupboard key.",
      },
      {
        id: "b99cd2b7af66f2c7e8a7769d",
        anchor:
          "the blue leather tag. Jo says that one's for the cycle group's little first aid locker.",
      },
      {
        id: "d0b73df031f7279e8c026342",
        anchor: "There's a spare red tail light behind the gauze.",
      },
    ],
  },
  {
    id: "a0af8b30f7621cf49dfbdb3c",
    asOf: "2025-10-04T11:14:00.000Z",
    kind: "absent",
    holdout: true,
    question:
      "Quel numéro de casier Jo m'a-t-elle laissé pour le dimanche avec les vélos de location, et est-ce que je dois payer mon café ?",
    answer: "There is no visible confirmation of the locker number or coffee payment.",
    evidence: [],
  },
  {
    id: "2795fc91be18d664ad0d254d",
    asOf: "2026-08-02T16:09:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Who can lend me the picnic trailer for our October event, and why can't I plan on keeping it on Brindle until the end of the class?",
    answer:
      "Jo Ridley as ride leader can lend the group's trailer for the mainland quay. She needs it back on the mainland by noon for the juniors, and the autumn foot ferry won't take trailers.",
    evidence: [
      {
        id: "807364aeb0e3a12ec4435e7d",
        anchor:
          "I'm leading the October rides. I can let you have Pip for a trip to the mainland quay on the 17th, but I need it back on the mainland by noon for the juniors.",
      },
      {
        id: "a88e9dbb4843ab445655e4e2",
        anchor: "Jo Ridley has given Pip to the estuary cycling group",
      },
      {
        id: "742f0ae2accfb32bf618f6fa",
        anchor:
          "After the September refit the Brindle foot ferry will no longer take bike trailers",
      },
    ],
  },
  {
    id: "7849c809bb7ff45a0e3534be",
    asOf: "2026-08-15T13:29:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Couldn't we just do what we did for the old July picnic and phone ahead to take Pip across on the Saturday in October? What's my alternative for the cake tins?",
    answer:
      "No. The old Saturday folded-trailer option ends after the September refit. In October the foot ferry can take a cycle with bags. You planned to stand two cake tins on edge in your panniers.",
    evidence: [
      {
        id: "18e094e72984747c545535c8",
        anchor: "On Saturdays we can take one folded trailer, booked by phone.",
      },
      {
        id: "742f0ae2accfb32bf618f6fa",
        anchor:
          "After the September refit the Brindle foot ferry will no longer take bike trailers, even folded on Saturdays.",
      },
      {
        id: "742f0ae2accfb32bf618f6fa",
        anchor: "We can still carry a pedal cycle with bags attached.",
      },
      {
        id: "279ba586aabd0b5e7891298b",
        anchor:
          "I'll keep it simple and use the big panniers. Two cake tins fit if I stand them on edge.",
      },
    ],
  },
  {
    id: "cb0e6c922e7e53e2fbc63ae2",
    asOf: "2026-10-09T18:07:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "When would I need to leave the clock for my booked outward crossing on the 17th if I budget the same time as the loaded dry run? I need the route without steps.",
    answer:
      "Leave at 08:00. Budget 40 minutes via the fish market ramp to Reed Steps to meet the 08:40 check-in for the 09:00 sailing.",
    evidence: [
      {
        id: "e86e07e2add01937259e145e",
        anchor:
          "Your 09:00 sailing to Brindle is confirmed for Sacha Bellamy plus one standard cycle. Check in at the ramp twenty minutes before departure.",
      },
      {
        id: "654facbb53d89b26389aba64",
        anchor:
          "Forty minutes from the clock to Reed Steps over the fish market ramp this morning.",
      },
      {
        id: "4563b58fefd8cc85c7e9b713",
        anchor:
          "A signed ramp at the fish market now connects the clock square to Reed Steps without stairs.",
      },
    ],
  },
  {
    id: "077e290418636c798813528a",
    asOf: "2026-10-12T19:18:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "I'm writing directions for the print group and keep mixing up the accessible route to the boat and the accessible entrance at the other end. What goes where?",
    answer:
      "On the mainland use the fish market ramp from the clock square to Reed Steps. On Brindle use the level entrance by the ice store to the lower hall at the baths.",
    evidence: [
      {
        id: "4563b58fefd8cc85c7e9b713",
        anchor:
          "A signed ramp at the fish market now connects the clock square to Reed Steps without stairs.",
      },
      {
        id: "ae6b1e884ca1b7504c613944",
        anchor: "All public activity for the print group on 17 October moves to the lower hall",
      },
      {
        id: "ae6b1e884ca1b7504c613944",
        anchor: "Use the level entrance by the ice store.",
      },
    ],
  },
  {
    id: "ac4bd1febf58df50a39d4717",
    asOf: "2026-10-13T06:37:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "When would I need to leave the clock for my booked outward crossing on the 17th if I budget the same time as the loaded dry run? I need the route without steps.",
    answer:
      "Leave at 08:30. The 09:00 sailing moved to 09:30, so check in at 09:10. Allow 40 minutes via the fish market ramp to Reed Steps.",
    evidence: [
      {
        id: "e86e07e2add01937259e145e",
        anchor:
          "Your 09:00 sailing to Brindle is confirmed for Sacha Bellamy plus one standard cycle.",
      },
      {
        id: "8ab32bcb0d7fc9fafb8066f8",
        anchor:
          "The first sailing on your date is moving to 09:30 for a higher tide. Your cycle space transfers to that boat and check-in is still twenty minutes before sailing.",
      },
      {
        id: "654facbb53d89b26389aba64",
        anchor:
          "Forty minutes from the clock to Reed Steps over the fish market ramp this morning.",
      },
      {
        id: "4563b58fefd8cc85c7e9b713",
        anchor:
          "A signed ramp at the fish market now connects the clock square to Reed Steps without stairs.",
      },
    ],
  },
  {
    id: "9c1d7e6e68ef759d9772ec06",
    asOf: "2026-10-15T15:57:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "What do I need to show to board after the tide change, and can I just get any boat back after seven in the evening?",
    answer:
      "Show the changed booking email instead of the printed ticket. No, the open return covers sailings before 19:00 only.",
    evidence: [
      {
        id: "8ab32bcb0d7fc9fafb8066f8",
        anchor: "Please show this email rather than the printed ticket.",
      },
      {
        id: "e86e07e2add01937259e145e",
        anchor: "Your open return can be used on any sailing before 19:00.",
      },
    ],
  },
  {
    id: "28564d652f6ecb4ac4469a74",
    asOf: "2026-10-17T10:52:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Was Ren's request to pick up lemons at the pier in time for my booked departure, and does that tell us whether I actually missed the boat?",
    answer:
      "His message came at 09:31, one minute after the revised 09:30 departure. It was too late for that schedule. We can't tell whether the boat ran on time or you boarded.",
    evidence: [
      {
        id: "a6e760927bacf6917a8102de",
        anchor: "Ya han dado las nueve y media. Trae limones del quiosco si sigues en el muelle.",
      },
      {
        id: "8ab32bcb0d7fc9fafb8066f8",
        anchor: "The first sailing on your date is moving to 09:30 for a higher tide.",
      },
    ],
  },
  {
    id: "33e9fa7d8a0cd070cdcf3f26",
    asOf: "2026-12-10T12:19:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "What am I still carrying on the bike for the printing weekend, and where should I put it given how the wet ride went and the state of the path?",
    answer:
      "Jo Ridley will take the tabletop press by car. Pack the rollers separately in low rear bags. The front basket made steering unpleasant before and the last stretch is loose stones.",
    evidence: [
      {
        id: "5c8db0663ef29a67409f059b",
        anchor:
          "I can take the tabletop press by car on Friday. Please pack the rollers separately and bring them with you on the bike.",
      },
      {
        id: "23b89522f2557ebf82b51eb9",
        anchor:
          "the extra weight made the steering unpleasant. The low bags at the back are much easier.",
      },
      {
        id: "bd36888081c5138a1b6c8d00",
        anchor:
          "The last bit of towpath is another field of loose stones like the lighthouse loop. I'd use the rear bags",
      },
    ],
  },
];
