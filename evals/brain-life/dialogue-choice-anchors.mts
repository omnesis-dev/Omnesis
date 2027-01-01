// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Development grading only. A result proves the corresponding option too.
 * Alternatives are ORs of ANDs of (original id, contiguous passage). */
import type { Choices } from "./dialogue-choice-plan.mjs";

export type Anchor = [string, string];
function side(target: string, identity: Anchor, first: Anchor[], ...alternatives: Anchor[][]) {
  return { target, identity, proofs: [first, ...alternatives] };
}
export type Side = ReturnType<typeof side>;
export type Topic = { question: string; left: Side; right: Side };

export const topics: Record<string, Topic> = {
  c01: {
    question: "Where am I supposed to return the canopy after the Mallow Button Fair?",
    left: side(
      "Yellow produce canopy → potting shed behind the bandstand",
      ["fair-yellow-correction", "yellow produce canopy"],
      [
        [
          "fair-yellow-correction",
          "Return the yellow produce canopy to the potting shed behind the bandstand.",
        ],
      ],
    ),
    right: side(
      "Blue story canopy → library courtyard by 19:00 on fair day",
      ["fair-reading-loan", "blue story canopy"],
      [
        [
          "fair-reading-loan",
          "Return the blue story canopy to the library courtyard by 19:00 on fair day.",
        ],
      ],
    ),
  },
  c02: {
    question: "What’s the final balance on that chair repair at Wrenwheel?",
    left: side(
      "Cane dining chair → £57 due",
      ["chair-double-drop", "cane seat on the dining chair"],
      [["chair-cane-credit", "The final amount due on the cane dining chair is £57."]],
    ),
    right: side(
      "Rocking chair → £0, paid",
      ["chair-double-drop", "runner on the rocking chair"],
      [["chair-rock-paid", "Rocking chair repair paid in full, balance £0."]],
    ),
  },
  c03: {
    question: "Pour mon cours d’essai du 28 septembre, je dois apporter quoi ?",
    left: side(
      "Linogravure → apron only, no plate needed",
      ["essai-agenda", "Linogravure le matin"],
      [["essai-gravure-rectif", "Pour l’essai de linogravure, apportez seulement un tablier."]],
    ),
    right: side(
      "Kayak → closed shoes and change of clothes",
      ["essai-agenda", "kayak l’après-midi"],
      [["essai-pagaies", "apportez des chaussures fermées et une tenue de rechange."]],
    ),
  },
  c04: {
    question: "For the Paper Moon run-through, when do I hit the switch in the booth?",
    left: side(
      "Green (rain) → second knock at the window",
      ["moon-booth-sheet", "The green one starts the rain recording."],
      [
        ["moon-booth-sheet", "The green one starts the rain recording."],
        ["moon-audio-cue", "Start the rain on the second knock at the window."],
      ],
    ),
    right: side(
      "White (moonlight) → baker lifts the empty basket",
      ["moon-booth-sheet", "The white one lights the paper moon."],
      [
        ["moon-booth-sheet", "The white one lights the paper moon."],
        ["moon-light-final", "Switch on the paper moon as the baker lifts the empty basket."],
      ],
    ),
  },
  c05: {
    question: "¿Dónde recojo el pedido de Nudo de Cobre para el taller?",
    left: side(
      "Wooden handles → Mercado Viejo counter",
      ["pedidos-lista", "asas para los bolsos de lona"],
      [["pedidos-confirma", "Las asas siguen en el mostrador del Mercado Viejo."]],
      [
        [
          "pedidos-lona",
          "Te guardamos los tres pares en el mostrador de la sucursal del Mercado Viejo.",
        ],
      ],
    ),
    right: side(
      "Padded envelopes → stationery shop on Pasaje Verde by the kiosk",
      ["pedidos-lista", "sobres acolchados para enviar las muestras"],
      [
        [
          "pedidos-mudanza",
          "Recoge los sobres acolchados en la papelería del Pasaje Verde, junto al quiosco.",
        ],
      ],
    ),
  },
  c06: {
    question: "Did they approve my folding bike for the Pebblewing crossing?",
    left: side(
      "Outbound → refused",
      ["bike-trip-note", "out on the Minnow on 18 July"],
      [
        [
          "bike-minnow-new",
          "We cannot carry your folding bike on the outbound crossing on 18 July.",
        ],
      ],
    ),
    right: side(
      "Return → still pending, neither approved nor refused",
      ["bike-trip-note", "back on the Bramble on 22 July"],
      [["bike-return-check", "No decision yet on my bike for the 22 July return."]],
    ),
  },
  c07: {
    question: "When do I need to submit my piece for the winter Silt & Spindle Almanac?",
    left: side(
      "Ink map → 15 November 2025 17:00 UTC",
      ["almanac-drafts", "ink map of the old mill paths"],
      [
        [
          "almanac-art-extension",
          "The winter ink map deadline moves to 15 November 2025 at 17:00 UTC.",
        ],
      ],
    ),
    right: side(
      "Essay → 18 November 2025 noon UTC",
      ["almanac-drafts", "short essay about bell towers"],
      [["almanac-words", "the essay deadline is 18 November 2025 at noon UTC."]],
    ),
  },
  c08: {
    question: "What size cork insert did I decide on for the cutlery drawer?",
    left: side(
      "Shallow spoon drawer → 44 × 40 cm",
      ["drawer-project", "The shallow drawer under the hob holds the spoons."],
      [["drawer-hob-final", "The shallow spoon drawer needs a 44 × 40 cm insert"]],
    ),
    right: side(
      "Deep island drawer → 52 × 43 cm",
      ["drawer-project", "The deep one on the island holds the serving tools."],
      [["drawer-island-size", "52 × 43 cm cork insert for the deep island drawer"]],
    ),
  },
  c09: {
    question: "Wer springt am Samstag, dem 15. März, im Kieselhof für mich ein?",
    left: side(
      "Book exchange → Mira",
      ["dienst-notiz", "Vormittags wäre ich am Büchertausch"],
      [["dienst-aenderung", "Mira bleibt vormittags beim Büchertausch."]],
      [
        ["dienst-buecher", "Ich übernehme deinen Büchertausch am 15. März von neun bis zwölf."],
        ["dienst-buecher", "Liebe Grüße, Mira"],
      ],
    ),
    right: side(
      "Cake stall → Jan",
      ["dienst-notiz", "nachmittags am Kuchenstand"],
      [["dienst-aenderung", "Den Kuchenstand am 15. März übernimmt jetzt Jan"]],
    ),
  },
  c10: {
    question: "What did Fennel Loft settle on for the up-front payment on my April room booking?",
    left: side(
      "Small room / board games → £18 up front",
      ["loft-reservations", "small room for board games"],
      [["loft-games-hold", "For board games we need £18 in advance to hold the small room."]],
    ),
    right: side(
      "Long room / choir → no payment up front",
      ["loft-reservations", "long room for choir practice"],
      [["loft-choir-waiver", "No advance payment is needed for choir practice."]],
      [["loft-choir-waiver", "The committee has waived the long room deposit for 16 April."]],
    ),
  },
};

export function validateOpenings(data: Choices) {
  const ids = Object.keys(topics).flatMap((id) => [id + "a1", id + "b1"]);
  const openings = data.probes.filter((p) => p.kind === "ambiguous");
  if (
    data.split !== "choices-dev" ||
    ids.length !== 20 ||
    openings.length !== ids.length ||
    openings.some((p, i) => p.id !== ids[i] || p.question !== topics[p.id.slice(0, 3)]?.question)
  )
    throw Error("Unexpected opening roster");
  const records = new Map(data.rows.map((r) => [r.id, r.content]));
  for (const { left, right } of Object.values(topics)) {
    for (const { identity, proofs } of [left, right]) {
      if (!proofs.length || proofs.some((option) => !option.length))
        throw Error("Empty opening proof");
      for (const [id, anchor] of [identity, ...proofs.flat()])
        if (!anchor.trim() || !records.get(id)?.includes(anchor))
          throw Error("Invalid opening anchor");
    }
  }
}
