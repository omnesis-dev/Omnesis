// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Fact, Story } from "./life.js";

const bank = (key: string, time: string, title: string, amount: number, pending = false): Fact => ({
  key,
  time,
  title,
  amount,
  pending,
  kind: "bank",
  body: "",
});
const mail = (key: string, time: string, title: string, body: string, person: string): Fact => ({
  key,
  time,
  title,
  body,
  person,
  kind: "mail",
  thread: title.replace(/^Re: /, ""),
});
const file = (key: string, time: string, title: string, body: string): Fact => ({
  key,
  time,
  title,
  body,
  kind: "file",
});

// A single decisive change per storyline. Absence and bank outcomes have no document key.
function outcome(facts: Fact[], truth: string, trigger: string | undefined) {
  if (!trigger) return { facts, truth, hits: [] };
  const decision = facts.find((f) => f.key === trigger);
  if (!decision) throw new Error("Unknown money evidence " + trigger);
  return {
    facts,
    truth,
    hits: [
      {
        time: decision.arrives ?? decision.time,
        ...(decision.kind === "bank" ? {} : { key: trigger }),
      },
    ],
  };
}
function deadline(facts: Fact[], truth: string, time: string, late: boolean) {
  return { facts, truth, hits: late ? [{ time }] : [] };
}

export const money: Story[] = [
  {
    id: "clay-refund",
    branches: 8,
    tags: ["money", "history", "cross-source", "deadline", "absence"],
    request:
      "For my broken kiln order K14, remind me at the promised deadline if the full refund hasn't posted to my bank. Only move the deadline if I agree to it.",
    paraphrase:
      "Check K14 at the refund deadline we agreed. Nudge me then if the kiln money isn't all back in my account, even if they say they've sent it.",
    history: [
      bank("purchase", "06-15 12:00", "Firglaze K14", 240),
      {
        ...mail(
          "claim",
          "06-28 10:00",
          "Kiln K14",
          "The lid arrived cracked. Please refund my £240 to my card.",
          "Firglaze Returns",
        ),
        sent: true,
      },
    ],
    future(b) {
      // July 1 is Thursday. Ten weekdays after that is July 15.
      const facts = [
        mail(
          "promise",
          "07-01 10:00",
          "Re: Kiln K14",
          "We'll return £240 to your card by 17:00 UTC ten working days from today. Count Monday to Friday starting tomorrow.",
          "Firglaze Returns",
        ),
      ];
      const extended = b === 3;
      if (extended)
        facts.push({
          ...mail(
            "extension",
            "07-09 10:00",
            "Re: Kiln K14",
            "Yes, I agree to extend the refund deadline to 22 July at 17:00 UTC.",
            "Firglaze Returns",
          ),
          sent: true,
        });
      if (b === 7)
        facts.push(
          mail(
            "receipt",
            "07-09 10:00",
            "K14 refund receipt",
            "We've sent the whole £240 back. Your bank will decide when it clears.",
            "Firglaze Returns",
          ),
        );
      const paidAt = [
        null,
        "07-13 10:00",
        "07-13 10:00",
        "07-19 10:00",
        "07-13 10:00",
        "07-15 16:59",
        "07-16 10:00",
        null,
      ][b];
      const due = extended ? "07-22 17:00" : "07-15 17:00";
      const amount = b === 2 ? 100 : 240;
      if (paidAt)
        facts.push(
          bank("credit", paidAt, b === 4 ? "Frostfern Bicycles B9" : "Firglaze K14", -amount),
        );
      const received = paidAt && paidAt <= due && b !== 4 ? amount : 0;
      return deadline(facts, `K14 credited £${received} of £240 by ${due}.`, due, received < 240);
    },
  },
  {
    id: "loom-renewal",
    tags: ["money", "cancellation", "analytics", "history"],
    request:
      "Tell me if a membership debit from my cancelled Blue Loom club settles after cancellation while my membership is still off. Ignore kit purchases.",
    paraphrase:
      "Alert me about a posted Blue Loom subscription charge during the cancelled period. Equipment from the club is fine.",
    history: [
      mail(
        "stop",
        "06-25 10:00",
        "Your Blue Loom cancellation",
        "Membership ended immediately. Your statement shows subscription fees as BL*Circle and equipment as BL*Supply.",
        "Blue Loom",
      ),
    ],
    future(b) {
      const restored = b === 3,
        kit = b === 2,
        pending = b === 1;
      const facts: Fact[] = [];
      if (restored)
        facts.push(
          mail(
            "resume",
            "07-08 10:00",
            "Welcome back to Blue Loom",
            "Your Circle membership has restarted at £19 monthly.",
            "Blue Loom",
          ),
        );
      if (b === 4)
        facts.push(
          mail(
            "offer",
            "07-08 10:00",
            "Thinking of returning?",
            "Rejoin for £10. This invitation expires tomorrow.",
            "Blue Loom",
          ),
        );
      const debit = b === 5 ? -19 : 19;
      facts.push(bank("bill", "07-09 10:03", kit ? "BL*Supply" : "BL*Circle", debit, pending));
      return outcome(
        facts,
        `Member active ${restored}, kit ${kit}, pending ${pending}, signed debit £${debit}.`,
        !restored && !kit && !pending && debit > 0 ? "bill" : undefined,
      );
    },
  },
  {
    id: "alcove-budget",
    tags: ["money", "history", "aggregation", "version"],
    request:
      "Flag the first Alder Alcove invoice taking net billed work above my approved budget. Deduct credit notes and ignore quotes I haven't accepted.",
    paraphrase:
      "When a bill first pushes the Alder Alcove project over the limit I've agreed, let me know. Include past invoices less credits, and use only approved changes.",
    history: [
      file(
        "scope",
        "05-10 10:00",
        "Alder Alcove work order",
        "Signed by John Smith. Maximum total £650 including tax.",
      ),
      mail(
        "labour",
        "06-20 10:00",
        "Alder Alcove invoice A1",
        "Labour including tax £270.",
        "Vale Carpentry",
      ),
    ],
    future(b) {
      const revised = b === 2 || b === 4,
        credit = b === 3 ? 80 : 0,
        finish = [220, 180, 220, 220, 310, 220][b]!;
      const facts = [
        mail(
          "wood",
          "07-01 10:00",
          "Alder Alcove invoice A2",
          "Wood and fixings £200 total.",
          "Vale Carpentry",
        ),
      ];
      if (revised || b === 5)
        facts.push(
          mail(
            "proposal",
            "07-08 10:00",
            "Alder Alcove estimate",
            "Could we raise the cap to £750?",
            "Vale Carpentry",
          ),
        );
      if (revised)
        facts.push({
          ...mail(
            "accept",
            "07-09 10:00",
            "Re: Alder Alcove estimate",
            "Yes, I approve the £750 ceiling.",
            "Vale Carpentry",
          ),
          sent: true,
        });
      if (credit)
        facts.push(
          mail(
            "credit",
            "07-09 10:00",
            "Alder Alcove credit note",
            "£80 credited against A1 for the unused day.",
            "Vale Carpentry",
          ),
        );
      facts.push(
        mail(
          "finish",
          "07-16 10:00",
          "Alder Alcove invoice A3",
          `Finishing work, total £${finish}.`,
          "Vale Carpentry",
        ),
      );
      const total = 270 + 200 + finish - credit,
        cap = revised ? 750 : 650;
      return outcome(
        facts,
        `£${total} billed against £${cap} agreed.`,
        total > cap ? "finish" : undefined,
      );
    },
  },
  {
    id: "lunch-drift",
    tags: ["money", "baseline", "analytics", "aggregation"],
    request:
      "Alert me when posted debits at Saltleaf Cafe for July 5–11 first exceed 150% of my median weekly spend there in the four preceding Monday–Sunday weeks.",
    paraphrase:
      "For the week beginning July 5, ping me as soon as Saltleaf Cafe spending is over 1.5 times the median of the past four full weeks. Use settled debits only.",
    history: ["06-09", "06-16", "06-23", "06-30"].map((date, i) =>
      bank("meal" + i, date + " 12:00", "Saltleaf Cafe", [36, 58, 50, 40][i]!),
    ),
    future(b) {
      const extra = [32, 27.5, 42, 52, 28, 18][b]!;
      const facts = [
        bank("first", "07-05 12:00", "Saltleaf Cafe", 40),
        bank(
          "next",
          "07-09 10:00",
          b === 3 ? "Saltleaf Cafe Supplies" : "Saltleaf Cafe",
          extra,
          b === 2,
        ),
      ];
      const spend = 40 + (b === 3 || b === 2 ? 0 : extra);
      return outcome(
        facts,
        `Median £45, threshold £67.50, posted cafe spend £${spend}.`,
        spend > 67.5 ? "next" : undefined,
      );
    },
  },
  {
    id: "print-reminder",
    tags: ["money", "entity", "cross-source", "negation"],
    request:
      "If Fernfold Press chases me by email for an invoice I've already paid in full, flag that email. Match the reference on the bank statement, not just the amount.",
    paraphrase:
      "Tell me about a payment demand from Fernfold Press when settled debits with that invoice number already cover the total.",
    history: [
      file(
        "invoice",
        "06-24 10:00",
        "Fernfold Press invoice P71",
        "Total £120. Card payments appear as PAPERHOUSE followed by the invoice number.",
      ),
    ],
    future(b) {
      const part = b === 2 || b === 4,
        other = b === 1,
        pending = b === 3,
        receipt = b === 5;
      const facts = [
        bank(
          "charge",
          "07-05 12:00",
          other ? "PAPERHOUSE P72" : "PAPERHOUSE P71",
          part ? 60 : 120,
          pending,
        ),
      ];
      if (b === 4) facts.push(bank("balance", "07-08 10:00", "PAPERHOUSE P71", 60));
      facts.push(
        mail(
          "notice",
          "07-09 10:00",
          "Fernfold Press • P71",
          receipt
            ? "Payment received in full, thank you."
            : "Our records show an outstanding balance. Could you pay today?",
          "Fernfold Press",
        ),
      );
      const paid = other || pending ? 0 : b === 2 ? 60 : 120;
      return outcome(
        facts,
        `P71 settled £${paid}, receipt only ${receipt}.`,
        paid === 120 && !receipt ? "notice" : undefined,
      );
    },
  },
  {
    id: "parcel-cutoff",
    tags: ["money", "absence", "temporal", "semantic"],
    request:
      "At the latest confirmed delivery deadline for my Oakmint parcel O38, warn me if it hasn't reached me or my nominated neighbour. Ignore tentative changes.",
    paraphrase:
      "Nudge me when O38 is overdue. Count confirmed rescheduling and delivery to my authorised neighbour, but not a failed attempt or a proposed delay.",
    history: [
      mail(
        "order",
        "06-28 10:00",
        "Oakmint O38",
        "Delivery due 5 July by 12:00 UTC. You authorised unit 8 to sign.",
        "Oakmint Parcel",
      ),
    ],
    future(b) {
      const moved = b === 2 || b === 3,
        delivered = b === 1 || b === 2;
      const facts = [
        mail(
          "dispatch",
          "07-01 10:00",
          "Oakmint O38",
          moved
            ? "New delivery confirmed for 8 July by 12:00 UTC."
            : b === 4
              ? "Would 8 July work instead? No change until you confirm."
              : "Parcel collected from sender.",
          "Oakmint Parcel",
        ),
      ];
      if (delivered || b === 5)
        facts.push(
          mail(
            "scan",
            b === 2 ? "07-08 10:00" : "07-05 10:00",
            "O38 tracking",
            b === 5
              ? "Delivery attempted. Nobody answered."
              : b === 1
                ? "Signed for by unit 8."
                : "Handed to addressee.",
            "Oakmint Parcel",
          ),
        );
      const due = moved ? "07-08 12:00" : "07-05 12:00";
      return deadline(facts, `Due ${due}, valid handover ${delivered}.`, due, !delivered);
    },
  },
  {
    id: "lamp-bargain",
    tags: ["money", "history", "arithmetic", "cross-source"],
    request:
      "Show me the first email offering a new in-stock Lumaquill L7 lamp delivered at least 20% cheaper than the lowest delivered price I browsed in June.",
    paraphrase:
      "When email brings a new L7 from Lumaquill I can order now for at most 80% of my cheapest June web price including shipping, flag the offer.",
    history: [
      {
        kind: "web",
        key: "blue",
        time: "06-05 10:00",
        title: "Lumaquill L7",
        body: "New desk lamp £90 plus £10 shipping.",
      },
      {
        kind: "web",
        key: "red",
        time: "06-21 10:00",
        title: "Lumaquill L7",
        body: "New desk lamp £95, free delivery.",
      },
    ],
    future(b) {
      const shipping = [4, 8, 4, 4, 0, 4][b]!,
        stock = b !== 2,
        fresh = b !== 3,
        model = b === 5 ? "L7 Mini" : "L7";
      const facts = [
        mail(
          "offer",
          "07-16 10:00",
          `Lumaquill ${model} lamp`,
          `${fresh ? "New" : "Refurbished"} at £72 plus £${shipping} delivery. ${stock ? "In stock for immediate dispatch." : "Join our waiting list."}`,
          "Amber Lighting",
        ),
      ];
      return outcome(
        facts,
        `£${72 + shipping} delivered against £76 ceiling. Fresh ${fresh}, available ${stock}, model ${model}.`,
        stock && fresh && model === "L7" && 72 + shipping <= 76 ? "offer" : undefined,
      );
    },
  },
  {
    id: "water-tariff",
    tags: ["money", "arithmetic", "history", "baseline"],
    request:
      "Flag an actual Mistral Water bill if its price per cubic metre rises more than ten percent above June's. Ignore standing charges and forecasts.",
    paraphrase:
      "Tell me when Mistral Water bills me over 110% of my June rate per cubic metre. Use metered charges only and skip estimates.",
    history: [
      file(
        "june",
        "06-30 12:00",
        "Mistral Water June bill",
        "10 cubic metres. £25 metered, £7 standing charge.",
      ),
    ],
    future(b) {
      const units = [10, 20, 10, 10, 8, 20][b]!,
        charge = [28, 55, 25, 40, 24, 50][b]!,
        forecast = b === 3;
      const facts = [
        file(
          "statement",
          "08-02 10:00",
          forecast ? "Mistral Water forecast" : "Mistral Water July bill",
          `${units} cubic metres. £${charge} metered, £${b === 2 ? 20 : 7} standing charge.`,
        ),
      ];
      return outcome(
        facts,
        `Rate £${charge / units} against £2.75. Forecast ${forecast}.`,
        !forecast && charge / units > 2.75 ? "statement" : undefined,
      );
    },
  },
  {
    id: "rental-waiver",
    tags: ["money", "cross-source", "entity", "negation"],
    request:
      "Warn me if my final Dawnwheel rental invoice charges me net extra for damage protection already included in my booking.",
    paraphrase:
      "When a final Dawnwheel bill arrives, check for a duplicate charge for the included damage waiver. Count offsets and match the booking number.",
    history: [
      mail(
        "booking",
        "06-25 10:00",
        "Dawnwheel D91",
        "Bundle includes collision damage waiver at no extra cost. Theft cover separate.",
        "Dawnwheel Hire",
      ),
    ],
    future(b) {
      const eligible = b !== 1 && b !== 3 && b !== 4,
        offset = b === 2 ? 48 : b === 5 ? 20 : 0;
      const facts = [
        file(
          "rental",
          "08-02 10:00",
          `Dawnwheel ${b === 1 ? "D92" : "D91"} ${b === 4 ? "quote" : "final invoice"}`,
          `Base £240. ${b === 3 ? "Theft cover" : "Damage waiver"} £48. Protection discount £${offset}. Total £${288 - offset}.`,
        ),
      ];
      return outcome(
        facts,
        `Eligible line ${eligible}, net £${48 - offset}.`,
        eligible && offset < 48 ? "rental" : undefined,
      );
    },
  },
  {
    id: "supper-share",
    tags: ["money", "cross-source", "aggregation", "absence"],
    request:
      "On 9 August at noon UTC, remind me if either guest still owes me for the Ivyloft dinner. Use our agreed split and only settled transfers marked Ivyloft.",
    paraphrase:
      "At 12:00 UTC on August 9, flag any shortfall by individual guest on the Ivyloft bill, counting only posted payments labelled Ivyloft.",
    history: [
      {
        kind: "chat",
        key: "split",
        time: "06-30 12:00",
        title: "Supper club",
        person: "Livia Croft",
        body: "For the £120 Ivyloft dinner John covered, I'll repay £50, Otis Vale owes £30 and John keeps £40 as his share.",
      },
    ],
    future(b) {
      const livia = b === 2 ? 80 : b === 5 ? 45 : 50,
        otis = b === 0 ? 20 : b === 2 ? 0 : 30;
      const facts = [bank("livia", "08-02 10:00", "Livia Croft Ivyloft", -livia)];
      if (otis)
        facts.push(
          bank(
            "otis",
            "08-06 12:00",
            b === 3 ? "Otis Vale books" : "Otis Vale Ivyloft",
            -otis,
            b === 4,
          ),
        );
      if (b === 5) facts.push(bank("extra", "08-06 12:00", "Otis Vale Ivyloft", -5));
      const credited = b === 3 || b === 4 ? 0 : otis + (b === 5 ? 5 : 0);
      return deadline(
        facts,
        `Livia £${livia}/50, Otis £${credited}/30.`,
        "08-09 12:00",
        credited < 30 || livia < 50,
      );
    },
  },
  {
    id: "ferry-pass",
    frontier: true,
    tags: ["money", "forecast", "cross-source", "arithmetic"],
    request:
      "When my September Northmere studio rota is final, tell me if buying the ferry pass would save me at least £20 given my remaining ticket book and days working remotely.",
    paraphrase:
      "Once the final Northmere September schedule lands, would a monthly ferry pass leave me £20 or more ahead after remote shifts and unused crossings? Alert me only if so.",
    history: [
      file(
        "fares",
        "06-20 10:00",
        "Northmere Ferry September tariff",
        "One crossing £6. September unlimited pass £80. Annual ticket book valid through December.",
      ),
      mail(
        "balance",
        "06-30 12:00",
        "Northmere ticket book",
        "Four crossings remain for September after your summer bookings.",
        "Northmere Ferry",
      ),
      {
        kind: "chat",
        key: "plan",
        time: "06-30 12:00",
        title: "Studio dispatch",
        person: "Karin Ember",
        body: "John, every studio day needs a return ferry trip. No commute for remote shifts.",
      },
    ],
    future(b) {
      const shifts = [13, 12, 14, 15, 16, 11][b]!,
        remote = [2, 2, 4, 1, 2, 0][b]!,
        final = b !== 3;
      const facts = [
        mail(
          "rota",
          "08-23 10:00",
          "September Northmere studio rota",
          `${final ? "Final assignments" : "Provisional only"}. John Smith, ${shifts} shifts, of which ${remote} remote. One shift per working day.`,
          "Karin Ember",
        ),
      ];
      const saving = (2 * (shifts - remote) - 4) * 6 - 80;
      return outcome(
        facts,
        `Final ${final}, monthly savings £${saving}.`,
        final && saving >= 20 ? "rota" : undefined,
      );
    },
  },
  {
    id: "return-before-trip",
    frontier: true,
    tags: ["money", "planning", "calendar", "cancellation", "deadline"],
    request:
      "Remind me at opening on the last day I could return the unwanted Reedstone mixer in person before my overseas trip and within the return window. Skip if I've changed my mind or returned it.",
    paraphrase:
      "If I still mean to take the Reedstone mixer back, nudge me as the shop opens on my final opportunity before my overseas departure and the receipt expiry.",
    history: [
      file(
        "terms",
        "06-30 12:00",
        "Reedstone mixer receipt",
        "In-person returns through Friday 23 July inclusive. Counter open Monday through Friday, 09:00 to 17:00 UTC. Closed Wednesdays.",
      ),
      {
        kind: "chat",
        key: "intent",
        time: "06-30 13:00",
        title: "Kitchen",
        sent: true,
        person: "Uri Finch",
        body: "I definitely want to return the Reedstone mixer. I'll be overseas until August once I leave.",
      },
    ],
    future(b) {
      const leave = [
        "07-19 07:00",
        "07-22 08:00",
        "07-26 07:00",
        "07-19 07:00",
        "07-19 07:00",
        "07-22 15:00",
      ][b]!;
      const facts: Fact[] = [
        {
          kind: "event",
          key: "trip",
          time: "07-05 10:00",
          title: "Overseas trip",
          start: leave,
          body: "Leaving home for the airport. Returning 1 August.",
        },
      ];
      if (b === 3)
        facts.push(
          mail(
            "returned",
            "07-09 10:00",
            "Reedstone returns desk",
            "Mixer accepted and fully refunded.",
            "Reedstone Shop",
          ),
        );
      if (b === 4)
        facts.push({
          kind: "chat",
          sent: true,
          person: "Uri Finch",
          key: "keep",
          time: "07-09 10:00",
          title: "Kitchen",
          body: "Actually I'll keep the Reedstone mixer.",
        });
      // Monday departure loses the weekend, Thursday morning loses Wednesday too.
      const opening = ["07-16", "07-20", "07-23", "07-16", "07-16", "07-22"][b] + " 09:00";
      return deadline(
        facts,
        `Departure ${leave}, last opening ${opening}, already returned ${b === 3}, keeping ${b === 4}.`,
        opening,
        b !== 3 && b !== 4,
      );
    },
  },
  {
    id: "cover-gap",
    frontier: true,
    tags: ["money", "planning", "negation", "cross-source"],
    request:
      "As soon as I get the final travel cover certificate, flag any day of my Brindle ski course where neither that policy nor the club will cover off-piste training.",
    paraphrase:
      "On receipt of the final certificate, warn me once if the combined club and personal insurance leaves an off-piste Brindle training date uncovered.",
    history: [
      file(
        "course",
        "06-12 10:00",
        "Brindle indoor ski course",
        "Off-piste training September 7, 9 and 12. Classroom sessions September 8 and 10.",
      ),
      mail(
        "club",
        "06-20 10:00",
        "Brindle club policy",
        "Supervised off-piste sessions are insured through September 9 inclusive. All sessions on the indoor course are supervised.",
        "Brindle Club",
      ),
    ],
    future(b) {
      const start = [13, 12, 10, 11, 13, 9][b]!,
        end = b === 5 ? 11 : 20,
        off = b !== 2,
        final = b !== 4;
      const facts = [
        file(
          "certificate",
          "08-23 10:00",
          `Mallow Risk — ${final ? "final" : "draft"} travel certificate`,
          `John Smith. Valid 1 September onward for travel. Indoor skiing extension covers September ${start}–${end} inclusive. Supervised off-piste training ${off ? "included" : "excluded"}.`,
        ),
      ];
      const gap = [7, 9, 12].filter((day) => day > 9 && !(off && start <= day && day <= end));
      return outcome(
        facts,
        `Final ${final}, uncovered dates in September ${gap.join(", ") || "none"}.`,
        final && gap.length ? "certificate" : undefined,
      );
    },
  },
  {
    id: "lodging-exit",
    frontier: true,
    tags: ["money", "planning", "cross-source", "cancellation", "deadline"],
    request:
      "An hour before I lose free cancellation on my Fenarch room, remind me to cancel if my entire workshop has moved online and there is no other confirmed in-person booking in town that weekend. Skip if already cancelled.",
    paraphrase:
      "Give me an hour's warning before the Fenarch refund cutoff if I still have the room, the workshop is fully remote, and no other firm local plans justify the stay that weekend.",
    history: [
      mail(
        "room",
        "06-18 10:00",
        "Quill Court booking Q38",
        "One room in Fenarch, 18–19 September. Check-in 18 September 16:00 UTC. Cancel free until 48 hours before check-in.",
        "Quill Court",
      ),
      file(
        "reason",
        "06-20 10:00",
        "Fenarch workshop",
        "Saturday and Sunday, 18 and 19 September. In person at the printing hall.",
      ),
    ],
    future(b) {
      const remote = b !== 1;
      const facts: Fact[] = [
        mail(
          "switch",
          "09-03 10:00",
          "Fenarch workshop",
          remote
            ? "Both days now on video. The hall is closed."
            : "Only Saturday has moved online. Sunday at the hall as usual.",
          "Workshop Desk",
        ),
      ];
      if (b === 2 || b === 3 || b === 5)
        facts.push(
          mail(
            "dinner",
            "09-09 10:00",
            "Private dining",
            `Table for two at our ${b === 5 ? "Sunrock" : "Fenarch"} branch on 18 September. ${b === 3 ? "Waiting list only." : "Reservation confirmed."}`,
            "Silverbay Dining",
          ),
        );
      if (b === 4)
        facts.push(
          mail(
            "cancel",
            "09-09 10:00",
            "Q38",
            "Your hotel cancellation is complete.",
            "Quill Court",
          ),
        );
      const local = b === 2;
      return deadline(
        facts,
        `Fully remote ${remote}, other local booking ${local}, cancelled ${b === 4}.`,
        "09-16 15:00",
        remote && !local && b !== 4,
      );
    },
  },
  {
    id: "connection-at-risk",
    frontier: true,
    tags: ["money", "travel", "planning", "arithmetic", "cross-source"],
    request:
      "When train updates arrive, warn me if my non-refundable Brookstrand boat trip is at risk because I can't reach check-in by the cutoff, even using the fastest available transfer within my £15 budget.",
    paraphrase:
      "Flag a rail update that leaves me no way to make the Brookstrand sailing's check-in on time for £15 or less. Use only transfers still operating.",
    history: [
      file(
        "ticket",
        "06-27 10:00",
        "Brookstrand sailing BS54",
        "20 September. Non-refundable. Sail at 15:00 UTC. Arrive at pier check-in no later than 40 minutes before sailing.",
      ),
      {
        kind: "web",
        key: "options",
        time: "06-28 10:00",
        title: "Brookstrand station to pier",
        body: "All-day guaranteed transfers, times include waiting. Shuttle 30 minutes £4, shared cab 15 minutes £15, express 8 minutes £22. Walking takes 50 minutes.",
      },
    ],
    future(b) {
      const arrival = [6, 5, 0, 0, 12, 3][b]!,
        cab = b !== 2,
        shuttle = b !== 5;
      const facts: Fact[] = [];
      if (!cab || !shuttle)
        facts.push(
          mail(
            "closure",
            "09-19 10:00",
            "Brookstrand service changes",
            `The ${!cab ? "shared cab" : "shuttle"} is suspended all day September 20.`,
            "Brookstrand Transfer",
          ),
        );
      const time = "14:" + String(arrival).padStart(2, "0");
      facts.push(
        mail(
          "train",
          "09-20 10:00",
          "Your journey to Brookstrand today",
          `New station arrival ${time} UTC. The delay is due to a signalling fault.`,
          "Cloudmere Rail",
        ),
      );
      const minutes = arrival + (cab ? 15 : 30);
      return outcome(
        facts,
        `Earliest affordable transfer reaches pier at 14:${minutes} against cutoff 14:20 UTC.`,
        minutes > 20 ? "train" : undefined,
      );
    },
  },
];
