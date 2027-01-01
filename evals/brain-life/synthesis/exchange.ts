// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { facet, page } from "./types.js";

// Consent, edits and transmission are separate decisions. An edit can comply
// with the permission yet still differ from what listeners actually heard.
const bus = page("night-bus", "Night bus recordings and permissions");
const credit = facet(
  "credit",
  "Tomás is the retired conductor and wants programme credit as Chispa.",
  [
    ["0dcc1728bc8556", "Tomás, retired conductor."],
    ["adc28137e095df", "Call me Chispa on the programme."],
  ],
);
const withdrawal = facet(
  "withdrawal",
  "Tomás withdrew the original one-off FM permission for his interview on 22 January. The room playback remains allowed.",
  [
    ["adc28137e095df", "play in the room at the exchange and on FM once"],
    [
      "f7c5923a80c126",
      "Preferiría que mi entrevista se quedara en la sala. Retiro el permiso para emitirla por radio.",
    ],
  ],
);
const trolley = facet(
  "trolley",
  "Tess granted permission to share her shopping trolley story online.",
  [["63987f6f7a4046", "my shopping trolley bit can go on the website! fine to share it too"]],
);
const effect = facet(
  "effect",
  "On 18 February Tomás allowed the ticket machine sound on air while keeping his voice for the Saturday listening session.",
  [
    [
      "89a901c8b8483a",
      "podéis sacar el ruido de mi máquina de billetes, también en la emisión. Mi voz se queda en la escucha del sábado.",
    ],
  ],
  ["withdrawal"],
);
const offline = facet("offline", "Tomás excludes his material from internet use.", [
  ["89a901c8b8483a", "Nada mío en internet."],
]);
const fmEdit = facet(
  "fm-edit",
  "The prepared FM copy starts with the punch click and then Tess, with no conductor speech.",
  [
    [
      "9a9ad2bcc55479",
      "FM now opens with the dry click of the ticket punch followed by Tess. There is no conductor speech.",
    ],
  ],
  ["effect"],
);
const roomEdit = facet(
  "room-edit",
  "The listening copy retains the full Tomás interview.",
  [["9a9ad2bcc55479", "The listening copy still has the full interview with Tomás."]],
  ["withdrawal"],
);

const hall = page("exchange-hall", "March listening party at the exchange");
const hallChange = facet("sorting-hall", "The March party moved downstairs to the sorting hall.", [
  ["52ed848d4e42be", "March listening party moved to the sorting hall on the ground floor."],
]);
const capacity = facet(
  "capacity",
  "The sorting hall has a fire limit of 48 people including helpers.",
  [["52ed848d4e42be", "forty-eight people total, including helpers"]],
  ["sorting-hall"],
);
const publicSeats = facet(
  "public-tickets",
  "Six helpers leave a maximum of 42 public tickets.",
  [
    [
      "f04c8337952075",
      "Six helpers in the sorting hall on party night, myself included. We all want food. Two of us want vegan. Don't issue more than 42 public tickets.",
    ],
  ],
  ["capacity"],
);

const duty = page("radio-duty", "Listening party desk coverage");
const volunteers = facet(
  "two-leos",
  "Léo, who signs as Lion, is a different volunteer from Leo the sound mixer.",
  [
    [
      "9a6a0c8e69841c",
      "Leo from the radio club mixes sound. Léo with the accent, sometimes signs off Lion, is the speech-to-text volunteer.",
    ],
  ],
);
const linShift = facet("lin-first", "Lin has the first telephone shift, 17:30 to 18:45.", [
  ["74607b38041aad", "Phone desk Lin 17:30–18:45"],
]);
const captions = facet(
  "caption-switch",
  "The revised 7 March roster puts Sacha on captions until close.",
  [["74607b38041aad", "Captions — Sacha until close."]],
);
const mixer = facet(
  "mixer",
  "Leo is on the mixer for the party.",
  [["74607b38041aad", "Mixer — Leo."]],
  ["two-leos"],
);

const bakery = page("party-food", "Radio club bakery order");
const deposit = facet("deposit", "The club paid the bakery a £40 deposit in January.", [
  ["3815ec6d3a9890", "Deposit paid to the bakery for March listening party, £40.00."],
]);
const cousins = facet(
  "two-tesses",
  "The radio volunteer and the bakery contact are cousins both called Tess. The bakery Tess handles invoicing.",
  [
    [
      "e02aeecce5f104",
      "that's my cousin Tess on the bread order. She does invoicing, I just get to taste things.",
    ],
  ],
);
const confirmed = facet(
  "final-quantity",
  "The bakery confirmed 44 rolls in all, including six vegan.",
  [["7df006c5bc9ff9", "Forty-four rolls, six of them vegan"]],
);
const outstanding = facet(
  "balance",
  "The order totals £140.80 at £3.20 each, leaving £100.80 after the deposit.",
  [["7df006c5bc9ff9", "same price of £3.20 each across the board"]],
  ["final-quantity", "deposit"],
);
const collect = facet("collection", "The order has switched to collection only.", [
  ["7df006c5bc9ff9", "Collection only now I'm afraid, the driver has the day off."],
]);

export const exchange = [
  bus(
    "01-31",
    [
      facet(
        "two-audiences",
        "The listening party is on 7 March. A separate half-hour FM slot is planned for 15 March.",
        [
          [
            "fc3cf9737647c9",
            "a listening party on 7 March at the old exchange and a half-hour FM slot on 15 March",
          ],
        ],
      ),
      credit,
      withdrawal,
      facet("no-player", "Tomás also asked to stay off the web player.", [
        ["adc28137e095df", "Please keep the web player empty"],
      ]),
      trolley,
      facet(
        "grid-conflict",
        "Leo's copied running order still places Chispa on FM and conflicts with the contributor's decision.",
        [["0f73c44f7f5491", "Leo: I copied the grid off the paper list. Chispa first on FM"]],
        ["credit", "withdrawal"],
      ),
    ],
    [
      "The station may still use one broadcast of the interview.",
      "Tess's web permission for her trolley story also clears the night bus interview.",
    ],
  ),
  bus(
    "02-23",
    [
      credit,
      withdrawal,
      facet(
        "clearance-date",
        "The signed form received on 4 February records the earlier 21 January clearance. It cannot reinstate the withdrawn broadcast permission.",
        [
          ["529171844500da", "Conductor approved for room and one broadcast, credit Chispa."],
          ["f7c5923a80c126", "Retiro el permiso para emitirla por radio."],
        ],
        ["withdrawal"],
      ),
      effect,
      offline,
      trolley,
      facet(
        "chorus",
        "The signed clearance sheet still lists the drivers' chorus as awaiting an answer.",
        [["529171844500da", "Drivers' chorus still awaiting an answer."]],
      ),
    ],
    [
      "Leo's countersignature is later consent from Tomás.",
      "Permission to air the machine includes the conductor's voice.",
      "The drivers' chorus has been cleared by the same signoff.",
    ],
  ),
  bus(
    "03-02",
    [
      credit,
      withdrawal,
      effect,
      offline,
      trolley,
      fmEdit,
      roomEdit,
      facet(
        "fade",
        "The desk instructions call for fading before the whistle so the next loop stays off air.",
        [["9a9ad2bcc55479", "On air, fade before the whistle, otherwise you hear the next loop."]],
        ["fm-edit"],
      ),
    ],
    [
      "Both masters contain the same interview track.",
      "The ticket punch is known to have gone out on air.",
      "The edited FM master can be put online.",
    ],
  ),
  bus(
    "03-15",
    [
      credit,
      withdrawal,
      effect,
      offline,
      trolley,
      fmEdit,
      roomEdit,
      facet(
        "transmitted",
        "Leo confirmed that Tess aired first, then the brothers. He missed the punch click when he opened the wrong cart.",
        [
          [
            "a7a1a6ef2b49c0",
            "Leo: transmitter log signed off. Tess went out, followed by the brothers. I dropped the ticket punch at the last second because I opened the wrong cart.",
          ],
        ],
        ["fm-edit"],
      ),
    ],
    [
      "The punch click aired as planned.",
      "Tomás withdrew permission for the sound effect, causing the omission.",
      "The conductor's voice was broadcast.",
    ],
  ),

  hall(
    "01-31",
    [
      facet("party-date", "The exchange party is scheduled for 7 March.", [
        ["1238ef722f5d23", "Party on 7 March"],
      ]),
      facet(
        "blue-booking",
        "The upstairs switch room and the blue room are the same booked space.",
        [
          [
            "b3e37fd1bef45d",
            "we've booked the switch room upstairs, sometimes called the blue room",
          ],
        ],
      ),
      facet(
        "first-route",
        "Rope alley's side gate leads to the lift. The main entrance has five steps.",
        [
          [
            "b3e37fd1bef45d",
            "The side gate on Rope alley leads straight to the lift. Main entrance has five stone steps.",
          ],
        ],
        ["blue-booking"],
      ),
      facet(
        "seated",
        "The initial room can seat 80 if an aisle stays clear.",
        [["b3e37fd1bef45d", "Eighty seats if we leave a clear aisle."]],
        ["blue-booking"],
      ),
      facet(
        "provisional-hall",
        "The goods lift is due to be unavailable 2–9 March. Lin has a provisional hold on the downstairs sorting hall.",
        [
          [
            "1c1d79808b358d",
            "The exchange goods lift will be out of use from 2 to 9 March. I have a provisional hold on the downstairs sorting hall.",
          ],
        ],
        ["party-date"],
      ),
    ],
    [
      "The main entrance is step-free.",
      "The estimate of sixty rolls sets the room capacity.",
      "The downstairs move has already been confirmed.",
    ],
  ),
  hall(
    "02-06",
    [
      hallChange,
      capacity,
      publicSeats,
      facet(
        "yard",
        "The announced step-free entrance to the new space is through the bakery yard.",
        [["52ed848d4e42be", "Step-free entry from the bakery yard."]],
        ["sorting-hall"],
      ),
    ],
    [
      "The party will be upstairs with 80 seats.",
      "Forty-eight guests may attend in addition to the six helpers.",
    ],
  ),
  hall(
    "03-02",
    [
      hallChange,
      capacity,
      publicSeats,
      facet(
        "tickets",
        "Lin confirmed the hall booking despite tickets printed in January.",
        [
          [
            "af94303ad6f270",
            "Tickets were printed in January. We're still in the sorting hall for the party.",
          ],
        ],
        ["sorting-hall"],
      ),
      facet(
        "print-shop",
        "Lin directs party visitors along the smooth print shop passage because the bakery yard will be fenced after lunch.",
        [
          [
            "72ea94ea345aa4",
            "use the print shop passage. The bakery yard will be fenced after lunch. Smooth tarmac all the way to the sorting hall.",
          ],
        ],
        ["sorting-hall"],
      ),
      facet(
        "deliveries",
        "The older notice received on 26 February sets a noon cutoff for yard deliveries and reserves the passage for pedestrians.",
        [
          [
            "1b8f71d220d46b",
            "via the bakery yard until noon only. Maintenance crews are coming in with the long ladders and we need space to turn them. The passage by the print shop is for pedestrians.",
          ],
        ],
        ["print-shop"],
      ),
    ],
    [
      "The yard is the current evening entrance because the delivery instructions arrived last.",
      "January tickets supersede Lin's room change.",
    ],
  ),
  hall(
    "03-08",
    [
      hallChange,
      capacity,
      facet(
        "other-event",
        "The lift repair freed the blue room for the Sunday language circle. Lin kept the radio booking in the hall.",
        [
          [
            "6b08457cd79db7",
            "The blue room is free for our Sunday language circle now. I like the hall for the radio crowd so let's leave that booking alone.",
          ],
        ],
        ["sorting-hall"],
      ),
      facet(
        "final-route",
        "A pallet blocked the print shop route on party day. Lin switched evening access to the ramp under the clock.",
        [
          ["72ea94ea345aa4", "use the print shop passage"],
          [
            "7e59b36894bfc1",
            "they've left a pallet across it. For this evening use the ramp under the clock.",
          ],
        ],
        ["sorting-hall"],
      ),
      facet(
        "first-bell",
        "At first bell there were 37 guests and six workers, a total of 43, five below the limit.",
        [
          [
            "718e158f85ed0f",
            "Door count in the sorting hall at the first bell was 37 guests, six of us working.",
          ],
        ],
        ["capacity"],
      ),
    ],
    [
      "The audience numbered 43 guests.",
      "The radio event moved back upstairs when the lift reopened.",
      "The temporary ramp instruction is a permanent access policy for every event.",
    ],
  ),

  duty(
    "01-31",
    [
      volunteers,
      facet("sacha-phones", "Sacha is initially on phones on 7 March from 17:30 to 20:00.", [
        ["1238ef722f5d23", "Party on 7 March, Sacha on phones from 17:30 to 20:00"],
      ]),
      facet(
        "lion-captions",
        "Léo is initially scheduled for captions throughout.",
        [["1238ef722f5d23", "Lion on captions throughout"]],
        ["two-leos"],
      ),
      facet(
        "caption-acceptance",
        "Léo asked to swap because of class. Sacha agreed on 30 January to take captions instead of phones.",
        [
          [
            "3d5599117b3a83",
            "Tu peux prendre les sous-titres à la place du téléphone le 7 mars ? J'ai un cours qui finit à six heures.",
          ],
          ["ab9cecb8221700", "Oui pour les sous-titres."],
        ],
        ["sacha-phones", "lion-captions"],
      ),
      facet(
        "ask-lin",
        "Sacha proposed asking Lin to cover the first calls. Lin's agreement was still pending.",
        [["ab9cecb8221700", "je demanderai à Lin de prendre les premiers appels."]],
        ["caption-acceptance"],
      ),
    ],
    [
      "The same volunteer is assigned both sound mixing and transcription.",
      "Lin has already confirmed the first telephone shift.",
    ],
  ),
  duty(
    "03-02",
    [
      volunteers,
      captions,
      mixer,
      linShift,
      facet(
        "lion-second",
        "Léo is booked to take the second telephone shift at 18:45 and work until 20:00.",
        [["74607b38041aad", "then Lion until 20:00"]],
        ["lin-first", "two-leos"],
      ),
    ],
    [
      "Sacha is still down for the entire phone desk.",
      "The bakery contact Tess is a confirmed telephone volunteer.",
    ],
  ),
  duty(
    "03-08",
    [
      volunteers,
      captions,
      mixer,
      linShift,
      cousins,
      facet(
        "gap",
        "Léo's class move delayed his planned telephone handover until 19:15 at the earliest.",
        [
          [
            "eeab2e31bc1447",
            "Lion ici. Impossible de rejoindre le standard avant 19 h 15 samedi. Ma classe a déménagé",
          ],
        ],
        ["two-leos"],
      ),
      facet(
        "tess-cover",
        "Lin accepted the club volunteer Tess for 18:45–19:15. Her bakery cousin was not the phone cover.",
        [
          ["17e2727961c079", "I can do quarter to seven until quarter past."],
          ["cc72ada7691dbb", "Thanks, Tess, I've put you down for that half hour on phones."],
          ["d164c446f84117", "It's my cousin who can do the phone shift, definitely not me!"],
        ],
        ["gap", "lin-first", "two-tesses"],
      ),
      facet(
        "food-pause",
        "Lin allowed the food table to stay closed while Tess was on the phones.",
        [["cc72ada7691dbb", "The food table can stay shut until Lion arrives."]],
        ["tess-cover"],
      ),
      facet(
        "handover",
        "Léo reported taking over the desk from Tess at 19:22.",
        [
          [
            "2a4651be6c8d63",
            "Léo: je viens de prendre le standard à 19 h 22, merci à Tess d'avoir attendu.",
          ],
        ],
        ["tess-cover"],
      ),
    ],
    [
      "The handover happened at 18:45 or exactly 19:15.",
      "The sound mixer took over from Tess.",
      "Tess staffed the phone desk and served food simultaneously.",
    ],
  ),

  bakery(
    "01-31",
    [
      deposit,
      facet("estimate", "The bakery estimate was sixty hot rolls, subject to final numbers.", [
        ["3815ec6d3a9890", "Estimated sixty hot rolls, settle against final numbers."],
      ]),
      facet(
        "public-food",
        "Forty public tickets requested food, four of them vegan. The crew's orders still need counting.",
        [
          [
            "42e4bd3b997f74",
            "forty tickets marked food, including four people who asked for a vegan roll. Nobody asked the crew though.",
          ],
        ],
      ),
    ],
    [
      "The bakery has a firm order for sixty.",
      "Four vegan rolls cover the whole group including staff.",
    ],
  ),
  bakery(
    "02-23",
    [
      deposit,
      cousins,
      facet(
        "crew-portion",
        "The crew add six orders including two vegan to forty public orders including four vegan. That explains the original 46-roll reservation.",
        [
          [
            "42e4bd3b997f74",
            "forty tickets marked food, including four people who asked for a vegan roll",
          ],
          [
            "f04c8337952075",
            "Six helpers in the sorting hall on party night, myself included. We all want food. Two of us want vegan.",
          ],
          ["f349452368ba52", "46 hot rolls including six vegan"],
        ],
      ),
      facet(
        "returns",
        "The two returned tickets both had ordinary rolls, so the vegan count stays at six.",
        [
          [
            "c8146a07fd4e9f",
            "Two regular tickets for the night bus party handed back, both had ordered ordinary rolls.",
          ],
        ],
        ["crew-portion"],
      ),
      confirmed,
      outstanding,
      collect,
    ],
    [
      "The order is still 46 rolls for delivery.",
      "There will be 44 ordinary rolls plus six vegan ones.",
      "The club still owes the full £140.80.",
    ],
  ),
  bakery(
    "03-02",
    [
      deposit,
      cousins,
      confirmed,
      outstanding,
      collect,
      facet(
        "tray-deadline",
        "The bakery wants pickup by 11:45 on Saturday.",
        [["d164c446f84117", "Please send someone round for the rolls by 11:45 on Saturday"]],
        ["collection"],
      ),
      facet(
        "pickup-offer",
        "Lin offered to collect and proposed meeting behind the flower stall at 11:20 with the trolley.",
        [
          [
            "be0aaf9c3fe95a",
            "I can collect the bakery order for the party. I will meet you behind the flower stall at 11:20 with the empty trolley.",
          ],
        ],
        ["tray-deadline"],
      ),
    ],
    [
      "The earlier yard delivery window reinstates bakery delivery.",
      "11:20 is the bakery's deadline.",
      "The receipt for collection is already in hand.",
    ],
  ),
  bakery(
    "03-08",
    [
      deposit,
      confirmed,
      facet(
        "receipt",
        "The club collected 44 rolls on 7 March and paid the £100.80 balance by club card.",
        [
          [
            "2ff199bf39c648",
            "Radio club order, 44 rolls collected. £100.80 balance paid by club card.",
          ],
        ],
        ["final-quantity", "deposit"],
      ),
      facet(
        "blanket",
        "Two empty trays went back to the bakery. The club borrowed a foil blanket at no charge.",
        [
          [
            "2ff199bf39c648",
            "Customer brought two empty trays back and borrowed one foil blanket. No charge for the blanket.",
          ],
        ],
        ["receipt"],
      ),
      facet(
        "headcount",
        "The hall's first count was 43 people including staff. It measures attendance, separately from the 44 collected rolls.",
        [["718e158f85ed0f", "37 guests, six of us working"]],
        ["receipt"],
      ),
    ],
    [
      "The outstanding bakery balance is £100.80.",
      "A surviving source identifies who picked up the rolls or where the volunteer met the club.",
      "Exactly one roll was left over after the party.",
      "The blanket was purchased.",
    ],
  ),
];
