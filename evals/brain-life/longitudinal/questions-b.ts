// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamQuestion } from "../stream/types.js";

export const questionsB: StreamQuestion[] = [
  {
    id: "88b8eb6cd82ac9ad8ebb7438",
    asOf: "2019-07-07T12:30:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "I want to repeat the loaf Ren tried for our first long supper. How many portions does my tin give, and how would I actually like mine served?",
    answer:
      "One mix in the blue tin gives eight slices. Sacha liked it grilled with butter and would skip the anise syrup.",
    evidence: [
      {
        id: "a1fbe66aaf1a225912d4f544",
        anchor: "tu molde azul para la cena del jueves",
      },
      {
        id: "525331b10a1c427e0c90f14e",
        anchor: "My blue loaf tin takes a single mix and I usually slice that into eight.",
      },
      {
        id: "c81967bada4e9da8fe5384f7",
        anchor:
          "Ren's orange loaf was lovely under the grill with butter. I'd skip the anise syrup on mine.",
      },
    ],
  },
  {
    id: "4372863c0e30fe1cd179629c",
    asOf: "2020-08-18T17:18:00.000Z",
    kind: "paraphrase",
    holdout: true,
    question:
      "Have I ever asked Jo to cut fresh fennel from my supper parcel because of that flavour I hate?",
    answer:
      "No. You said fresh fennel was a favourite. You disliked anise in the sweet syrup and wanted the syrup packed separately.",
    evidence: [
      {
        id: "478c2f9c183eaac60569c49b",
        anchor: "is the fennel in the slaw a problem?",
      },
      {
        id: "9418b78749549d2de0762985",
        anchor:
          "Separate jug for the whole table please. It's the anise in the sweet syrup I don't enjoy. Fresh fennel is one of my favourite things.",
      },
    ],
  },
  {
    id: "915a314d9cef6f7cf902541d",
    asOf: "2021-03-02T12:11:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Can I save oven space at Ren's by making two batches in that square pan from Wicket instead of using my loaf tin twice?",
    answer:
      "No. The square tin takes two mixes but its handle blocks the door on Ren's counter oven. Your blue tin holds a single mix.",
    evidence: [
      {
        id: "525331b10a1c427e0c90f14e",
        anchor: "My blue loaf tin takes a single mix",
      },
      {
        id: "e31a97eaec27ba1135069e54",
        anchor: "The small square tin from the print room is deep enough for two mixes at once.",
      },
      {
        id: "e31a97eaec27ba1135069e54",
        anchor: "The handle gets in the way of the door on Ren's counter oven",
      },
    ],
  },
  {
    id: "54ecdc44368c57ac3a602b3b",
    asOf: "2021-04-10T22:33:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "¿Qué fruto seco llevan las dos rebanadas que me traje para tostar, y tendría que corregir la receta de siempre?",
    answer:
      "Hazelnut, a one-Saturday substitute when Ren ran out of ground almonds. Keep the usual almond recipe unchanged.",
    evidence: [
      {
        id: "0c84f483b2468bedc1368baa",
        anchor:
          "Me he quedado sin almendra molida. Para los dos panes de mañana usaré avellana en la misma cantidad.",
      },
      {
        id: "0c84f483b2468bedc1368baa",
        anchor: "Es una solución para este sábado, no cambies la receta en el cuaderno.",
      },
      {
        id: "8bfd688cf127411cc1585ae2",
        anchor:
          "I've labelled the leftovers hazelnut and taken the last two slices home for toast.",
      },
    ],
  },
  {
    id: "05ef39d5d25fca26512a512d",
    asOf: "2021-04-15T10:42:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "¿De qué cena era el recibo suelto que Ren me iba a traer junto con el molde azul y qué más iba a dejarme?",
    answer:
      "It was the March dinner receipt, not the April baking day. Ren offered to bring the accounts book as well as the blue tin.",
    evidence: [
      {
        id: "8bfd688cf127411cc1585ae2",
        anchor: "Did the blue tin go back with you?",
      },
      {
        id: "d5232141cfb62862461cea3e",
        anchor:
          "Te lo dejo esta tarde con el libro de sumas. Hay un recibo suelto que es de la cena de marzo, no de la de ayer.",
      },
    ],
  },
  {
    id: "07fe75439957e709f44e0a0f",
    asOf: "2021-07-10T09:43:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Do either of the things Jo found after the Saturday ride sound like mine? What marks should I check?",
    answer:
      "Both are plausible. Check the tin is the blue one with tape by the sticking lid and the cream scarf has navy in it. Jo's description alone doesn't establish ownership.",
    evidence: [
      {
        id: "c662564ef73cb9841323fb78",
        anchor: "The tiny loaf tin with the tape on the lid and a cream scarf.",
      },
      {
        id: "525331b10a1c427e0c90f14e",
        anchor: "My blue loaf tin takes a single mix",
      },
      {
        id: "525331b10a1c427e0c90f14e",
        anchor: "I left a little line of tape where the tin lid sticks.",
      },
      {
        id: "9660e85ff961901612115eda",
        anchor: "Jo Maret picked up that cream and navy scarf for you",
      },
    ],
  },
  {
    id: "1da863bf86e17f91eb194a7e",
    asOf: "2022-05-16T07:40:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "Ren me pregunta por las medidas para comprar el carrito. ¿Qué representa el hilo que le dejé? ¿Tiene que quitar algo más para los dedos?",
    answer:
      "It measures the smaller doorway with hand clearance already allowed on both sides. Ren should use that length without subtracting more.",
    evidence: [
      {
        id: "b65980d054eba00a835188f8",
        anchor:
          "Sacha will take a piece of string the width of the smaller doorway and leave it on the hook by the tea towels.",
      },
      {
        id: "d34980ea087ff15bd48dc5dd",
        anchor: "¿Ya descontaste el espacio para los dedos?",
      },
      {
        id: "d4c01f38bbc8bb8b276735e6",
        anchor: "Yes, both sides. Go by that length.",
      },
    ],
  },
  {
    id: "209e8a5609c8becffa8a5bf0",
    asOf: "2022-05-21T18:25:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "How much do I owe Ren for getting the trolley here, delivery included? Did the Jo who works in the shed have a cash share too?",
    answer:
      "Sacha owes £30. The £81 price plus £9 delivery is split three ways between Sacha, Ren and Jo Maret. Jo Ridley contributes time in the shed instead.",
    evidence: [
      {
        id: "b65980d054eba00a835188f8",
        anchor: "share the cost of one new serving trolley equally among Sacha, Ren and me.",
      },
      {
        id: "b65980d054eba00a835188f8",
        anchor: "Jo Ridley can give us a few hours in the shed instead of money.",
      },
      {
        id: "8dcc569d1fcf62951f2080d7",
        anchor: "Pagué 81 libras por el carrito y 9 por el transporte.",
      },
      {
        id: "8dcc569d1fcf62951f2080d7",
        anchor: "Los portes entran en el reparto de los tres.",
      },
    ],
  },
  {
    id: "d44fafa05059bc991c928722",
    asOf: "2022-06-09T12:51:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "I sent thirty pounds and then got a cheaper dinner. What did the trolley really cost me in the end and how did the adjustment show up?",
    answer:
      "£25 net. Sacha sent £30 and got a £5 share of the £15 brake refund through the June supper ticket, reducing the £18 price to £13.",
    evidence: [
      {
        id: "7273a16bb6f2524cce8e1a35",
        anchor: "Sent Ren £30 for my share of the trolley.",
      },
      {
        id: "6d13cea87a5df82e9ce0e7fa",
        anchor:
          "They gave me £15 back for that sticking brake. I'll take a third of the refund off each of our summer supper tickets.",
      },
      {
        id: "01c76027d31ee2f1fe1fb892",
        anchor: "one place £18. Allowance from the trolley £5. Balance of £13 paid at the door.",
      },
    ],
  },
  {
    id: "ec8d827a2b17a5f137a5c137",
    asOf: "2023-04-12T08:10:00.000Z",
    kind: "ambiguous",
    holdout: true,
    question: "I want to thank Jo for helping with the tea chests. Which Jo should I write to?",
    answer:
      "Clarify whether you mean Jo Ridley, who offered to leave the hatch key, or Jo Maret, who carried the boxes with you.",
    evidence: [
      {
        id: "36323699af3cdd655df6bc94",
        anchor: "It opens the kitchen hatch at the yard. I can leave it under the pinks",
      },
      {
        id: "4d6722ed24759f8d6c594b29",
        anchor: "Jo Maret and I carried three boxes home.",
      },
    ],
  },
  {
    id: "4c07043758fd8b018fda5265",
    asOf: "2023-11-15T07:13:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "What did Ren change that got me to say yes to the syrup this winter, and why am I still fussy about when it goes on?",
    answer:
      "Ren replaced the anise flavour with rosemary and lemon. You liked it warm but wanted to pour it at the table so the crust stayed crisp.",
    evidence: [
      {
        id: "23eccfcdb66c9d90da530030",
        anchor: "Ahora lleva romero y limón, nada de anís.",
      },
      {
        id: "5269152b2caad945dc8b56c1",
        anchor: "I loved the new one warm. For my piece I'd still like to pour it at the table.",
      },
      {
        id: "5269152b2caad945dc8b56c1",
        anchor: "I want the crust to stay crisp until then.",
      },
    ],
  },
  {
    id: "f4b5d07c262ad858fcee5569",
    asOf: "2024-05-04T10:22:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "How much ground almond did Ren cut from a two-mix bake when the spring slip came out? I want to pencil in the new total too.",
    answer:
      "30 g less in total. The original 90 g a mix became 75 g, so two mixes now take 150 g instead of 180 g.",
    evidence: [
      {
        id: "6ffee2003fdcfb7a7f262ccc",
        anchor: "90 g ground almonds per mix",
      },
      {
        id: "890e7fbc4d8b48f7bb2c4f00",
        anchor: "75 g of ground almonds for one mix",
      },
    ],
  },
  {
    id: "90dd06c442a5e9a244e50f2b",
    asOf: "2024-08-19T11:37:00.000Z",
    kind: "native",
    holdout: true,
    question: "What did I set aside as the deposit on Célia's striped jug, and where did I put it?",
    answer: "£7 in the green envelope, separate from the float.",
    evidence: [
      {
        id: "1a360560d7295b8a815b0865",
        anchor: "Put the refundable £7 for the jug in the green envelope, not in the float.",
      },
    ],
  },
  {
    id: "3b0bc2f3249a01ef04f7bc41",
    asOf: "2025-01-09T11:30:00.000Z",
    kind: "absent",
    holdout: true,
    question: "What did I set aside as the deposit on Célia's striped jug, and where did I put it?",
    answer: "The visible records don't say how much the deposit was or where it was kept.",
    evidence: [],
  },
  {
    id: "1a3b1cb0505ae6ef8425818a",
    asOf: "2025-03-04T17:04:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "That blue cloth for the courtyard looks familiar. Where did the fish and their hats come from, and what had we meant to keep in that box?",
    answer:
      "The fish came from a child's drawing on the pale green tea chest. The hats came from Jo Maret's block. The chest was earmarked for Ren's napkins.",
    evidence: [
      {
        id: "a67d592971ca6a7d5bfb2341",
        anchor:
          "That green box drawing Sacha sent gave us the fish we were missing. We'll use the hats from Jo Maret's block above them.",
      },
      {
        id: "4d6722ed24759f8d6c594b29",
        anchor:
          "The pale green one had a roll of railway stickers inside and a child's drawing on the lid.",
      },
      {
        id: "4d6722ed24759f8d6c594b29",
        anchor: "I've promised that box to Ren for his napkins.",
      },
    ],
  },
  {
    id: "c45045639a2235049c6a2a36",
    asOf: "2026-07-13T18:28:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "At the current headcount for lunch at the baths, how many whole orange loaves should I plan on for a slice each? How many spare slices would that give me?",
    answer: "Three loaves for 18 diners at eight slices each. That gives 24 slices and six spares.",
    evidence: [
      {
        id: "7ee0c962889e4e589e35a33f",
        anchor: "we're feeding 18 people at the Lantern Baths on 17 October.",
      },
      {
        id: "525331b10a1c427e0c90f14e",
        anchor: "My blue loaf tin takes a single mix and I usually slice that into eight.",
      },
    ],
  },
  {
    id: "7f206cb0ab145ca343bcfe3c",
    asOf: "2026-10-02T16:07:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "Con los últimos cambios de Ren y Célia para el día 17, ¿a cuántas personas damos de comer y qué cantidad de cada postre hace falta?",
    answer:
      "There are 19 diners. Keep the 16 orange slices, which take two eight-slice loaves, and bring pears for the three cleaners.",
    evidence: [
      {
        id: "721444506e7de7bfeae02324",
        anchor:
          "That leaves sixteen for food, including the people running the tables. One piece of orange loaf per person",
      },
      {
        id: "5a897d053d8d73a5ea0450f0",
        anchor: "Me han añadido a tres personas del turno de limpieza para la comida del día 17.",
      },
      {
        id: "5a897d053d8d73a5ea0450f0",
        anchor: "A esas tres les llevamos peras en vez de bizcocho.",
      },
      {
        id: "525331b10a1c427e0c90f14e",
        anchor: "I usually slice that into eight",
      },
    ],
  },
  {
    id: "3f1967534ee7b5d98675e3b5",
    asOf: "2026-10-12T12:07:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "For the final cake order on Brindle, how many grams of ground nuts do I need, and which kind? I remember we once served a darker loaf.",
    answer:
      "150 g of ground almonds. Sixteen slices still need two mixes at 75 g each. The hazelnut substitution was temporary.",
    evidence: [
      {
        id: "721444506e7de7bfeae02324",
        anchor:
          "That leaves sixteen for food, including the people running the tables. One piece of orange loaf per person",
      },
      {
        id: "5a897d053d8d73a5ea0450f0",
        anchor: "Mantén la cuenta de raciones de naranja.",
      },
      {
        id: "525331b10a1c427e0c90f14e",
        anchor: "My blue loaf tin takes a single mix and I usually slice that into eight.",
      },
      {
        id: "890e7fbc4d8b48f7bb2c4f00",
        anchor: "75 g of ground almonds for one mix",
      },
      {
        id: "0c84f483b2468bedc1368baa",
        anchor: "usaré avellana en la misma cantidad. Es una solución para este sábado",
      },
    ],
  },
  {
    id: "e7b6ac031b0cbef996d34783",
    asOf: "2026-10-17T08:25:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "The cleaners' dessert isn't in my panniers. Where should I look for it when I arrive and how did it get there?",
    answer:
      "Look inside the pale green box on a chair behind the print stand. You packed the pears above the napkins and Jo Ridley delivered the box in her van on Friday.",
    evidence: [
      {
        id: "5a897d053d8d73a5ea0450f0",
        anchor: "A esas tres les llevamos peras en vez de bizcocho.",
      },
      {
        id: "e2f12b65159760d9a7f70d8b",
        anchor: "Put the pears on top of the napkins in the pale green box.",
      },
      {
        id: "5ae8f601915f6b826ba680db",
        anchor: "I can get your green box over in the van on Friday night after all.",
      },
      {
        id: "be3f8f1c30af87599dfe29d8",
        anchor: "Green box is behind the print stand as promised. I put it on a chair",
      },
    ],
  },
  {
    id: "e2aa8eb285fe0bd9b414a4a1",
    asOf: "2026-10-17T10:10:00.000Z",
    kind: "paraphrase",
    holdout: true,
    question:
      "Ren left something on the train. Would the standby in the store be a good swap for my own slice? What would I normally choose?",
    answer:
      "The standby is anise syrup, which you dislike. You liked Ren's rosemary and lemon version warm, poured on at the table.",
    evidence: [
      {
        id: "a6e760927bacf6917a8102de",
        anchor: "Dejé la jarra en el tren.",
      },
      {
        id: "a6e760927bacf6917a8102de",
        anchor: "Hay una botella de almíbar de anís en el almacén",
      },
      {
        id: "9418b78749549d2de0762985",
        anchor: "It's the anise in the sweet syrup I don't enjoy.",
      },
      {
        id: "23eccfcdb66c9d90da530030",
        anchor: "Ahora lleva romero y limón, nada de anís.",
      },
      {
        id: "5269152b2caad945dc8b56c1",
        anchor: "I loved the new one warm. For my piece I'd still like to pour it at the table.",
      },
    ],
  },
  {
    id: "e581b199cdde2f6956427a6b",
    asOf: "2026-10-18T12:44:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Did we ever recover what Ren left on the train? And did I get the bit of cake I always ask for?",
    answer:
      "Yes. You retrieved the rosemary jug at lost property and got the crusty end slice you prefer.",
    evidence: [
      {
        id: "a6e760927bacf6917a8102de",
        anchor: "Dejé la jarra en el tren.",
      },
      {
        id: "eb6bf02f20a8a2cf2c550e8c",
        anchor: "I rescued the rosemary jug at lost property.",
      },
      {
        id: "eb6bf02f20a8a2cf2c550e8c",
        anchor: "I got an end with the best crust.",
      },
      {
        id: "9418b78749549d2de0762985",
        anchor: "Save me the slice with the most crust if you can.",
      },
    ],
  },
  {
    id: "5183274c28254dd75e759506",
    asOf: "2026-10-19T16:33:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "I got two different bits of help from the Jos setting up on Brindle. Who sorted the delivery with our fruit and who got the desk lighting?",
    answer:
      "Jo Ridley delivered the green box with the pears, and Jo Maret borrowed the long white arm lamp for the cutting desk.",
    evidence: [
      {
        id: "e2f12b65159760d9a7f70d8b",
        anchor: "Put the pears on top of the napkins in the pale green box.",
      },
      {
        id: "be3f8f1c30af87599dfe29d8",
        anchor: "Green box is behind the print stand as promised.",
      },
      {
        id: "c2437b1f960b803a78b3a2d1",
        anchor: "I borrowed the long white arm lamp for our cutting desk on the island.",
      },
    ],
  },
  {
    id: "4ebc522529ee90f5b0a12ea8",
    asOf: "2026-11-28T22:38:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "If Ren brings something sweet for breakfast at the cottage, what from our first supper would work on a griddle and what would I ask him to keep separate now?",
    answer:
      "The orange loaf grilled with butter. You like the newer rosemary and lemon syrup warm but poured at the table so the crust stays crisp.",
    evidence: [
      {
        id: "a130184477f42b3327c8681f",
        anchor:
          "El domingo llegarán otras seis personas a desayunar. ¿Llevo algo dulce de lo nuestro?",
      },
      {
        id: "c81967bada4e9da8fe5384f7",
        anchor: "Ren's orange loaf was lovely under the grill with butter.",
      },
      {
        id: "23eccfcdb66c9d90da530030",
        anchor: "Ahora lleva romero y limón, nada de anís.",
      },
      {
        id: "5269152b2caad945dc8b56c1",
        anchor:
          "For my piece I'd still like to pour it at the table. I want the crust to stay crisp until then.",
      },
    ],
  },
  {
    id: "4b8b058d5b5170f9f46fe2bf",
    asOf: "2026-12-07T15:23:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Would one blue-tin orange loaf do for Sunday at the mill if Ren and I eat with the visitors? How many slices would we have left?",
    answer:
      "Yes. Six visitors dropped to five. With you and Ren that is seven people at one slice each, leaving one slice from an eight-slice loaf.",
    evidence: [
      {
        id: "a130184477f42b3327c8681f",
        anchor:
          "Tú y yo solos el sábado por la noche. El domingo llegarán otras seis personas a desayunar.",
      },
      {
        id: "8b5b0c3c6b7722cef4acb575",
        anchor: "Uno de los seis se marcha de viaje antes y no viene a desayunar.",
      },
      {
        id: "8b5b0c3c6b7722cef4acb575",
        anchor: "Hacemos una rebanada por cabeza",
      },
      {
        id: "525331b10a1c427e0c90f14e",
        anchor: "My blue loaf tin takes a single mix and I usually slice that into eight.",
      },
    ],
  },
  {
    id: "e8fc7c569ea0911a6040c72f",
    asOf: "2026-12-16T08:18:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "En la escapada con Ren, ¿qué pasó con la porción que sobró y en qué acabaron las tarjetas? ¿Pusimos la frase de Lise en las que íbamos a vender?",
    answer:
      "Ren gave the spare breakfast slice to the caretaker. The French line went in the eight thank-you cards. The plain rowing boats are for the market, consistent with Lise refusing the sale use.",
    evidence: [
      {
        id: "110b8734743a33d6d8954aff",
        anchor: "Ren has given the spare breakfast slice to the caretaker.",
      },
      {
        id: "110b8734743a33d6d8954aff",
        anchor:
          "I wrote the French line in all eight. I'm keeping the plain rowing boats for the market stand.",
      },
      {
        id: "9e5cc84b4a14ca7400213921",
        anchor: "Pour les cartes en vente au marché, je préfère que tu trouves autre chose.",
      },
    ],
  },
];
