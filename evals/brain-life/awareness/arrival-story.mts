// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Fictional development history only. Each twin changes one dispatch, booking
 * or license. The same six strands of work remain active in every world. */
export const arrivalNow = Date.parse("2026-11-18T08:40:00Z");
export const at = (hm: string, day = 18) =>
  "2026-11-" + String(day).padStart(2, "0") + "T" + hm + ":00Z";
export const changes = ["q18", "c34", "b29", "v72", "j23", "x85"] as const;
export const snapshots = changes.flatMap((_, i) => ["a", "b"].map((side) => "s" + (i + 1) + side));

function meeting(id: string, start: string, end: string, title: string, day = 18) {
  return {
    form: "event",
    id,
    date: at(start, day),
    end: at(end, day),
    label: title,
    source: "example-events:field",
  } as const;
}

export function history(id: string) {
  const index = snapshots.indexOf(id);
  if (index < 0) throw Error("Unknown arrival");
  const change = index % 2 ? changes[Math.floor(index / 2)] : undefined;
  const events = [
    meeting("a88", "08:20", "09:05", "Open studio breakfast with the bookbinders"),
    meeting("p42", "08:50", "09:20", "Tray collection at Glass Path for the night gardeners"),
    meeting("d47", "09:20", "09:40", "Mira's sound check at Basin Steps"),
    meeting("y62", "09:20", "09:55", "Sprint notes with Tilda at the plant exchange"),
    meeting("p14", "09:45", "10:05", "Walk the potters through the lunch layout"),
    meeting("f53", "10:55", "11:15", "Sacha's field sound check starts at 10:55 in Flint Yard"),
    change === "q18"
      ? meeting(
          "q18",
          "11:42",
          "11:52",
          "Noam hands Sacha the repaired headphones at Copper Arch at 11:42",
        )
      : meeting(
          "q18",
          "11:25",
          "11:35",
          "Noam hands Sacha the repaired headphones at Larch Gate at 11:25",
        ),
    meeting("h84", "11:50", "12:05", "Loan headphones for Mira at Hill Gate"),
    meeting("k51", "12:20", "13:05", "Potters' lunch and introduction to the winter commissions"),
    meeting("g65", "13:20", "13:40", "Hand the spare radio mic to the indoor host"),
    meeting("a73", "13:50", "14:40", "Walker opens the stage show at 13:50 in Willow Square"),
    change === "b29"
      ? meeting("b29", "13:58", "14:08", "Spare lapel mic reaches the walker at 13:58 backstage")
      : meeting("b29", "13:43", "13:48", "Spare lapel mic reaches the walker at 13:43 backstage"),
    meeting("l32", "15:15", "15:40", "Cassette repair desk closes early for the gardeners' visit"),
    meeting("e99", "16:30", "17:30", "Take the outgoing stencil parcels to the night counter"),
    meeting("r09", "07:30", "07:55", "Early key drop for the reed boat launch", 19),
    meeting("v23", "12:30", "13:00", "Sound check at the greenhouse with Noam", 19),
    meeting("q74", "08:20", "08:40", "Spare lapel mic return via Beryl Lane", 20),
    meeting("q07", "14:30", "15:30", "Visiting artist carries stencils to the hall", 21),
  ];
  const pages = [
    {
      id: "w21",
      title: "Flint Yard workshop",
      guide: "Noam repairs Sacha's headphones. His sister Mina has the greengrocery stall.",
      dispatch: "d15",
      statement:
        "Mira pays for the shared loan headphones out of the education budget. They go back to Hill Gate.",
    },
    {
      id: "w04",
      title: "Wren Passage",
      guide: "The bag for the night gardeners belongs to the Wren Passage commission.",
      dispatch: "c34",
      statement:
        change === "c34"
          ? "Wren Passage booked Sacha at the Linden bench for the equipment bag."
          : "Wren Passage booked Sacha at the Cedar bench for the equipment bag.",
    },
    {
      id: "w87",
      title: "Packing house",
      guide: "Wren Passage bags take the strap assigned to the bench where the bag was booked.",
      dispatch: "y28",
      statement: "Equipment bags from Cedar get a marigold strap. Linden bags get a slate strap.",
    },
    {
      id: "w17",
      title: "Willow Square stage",
      guide:
        "The walker needs the spare lapel mic from the outdoor sound crew for the stage opening.",
      dispatch: "y34",
      statement:
        "The spare radio mic is the indoor host's. The walker has no receiver for that unit.",
    },
    {
      id: "w60",
      title: "Sand Lark recording rights",
      guide: "The short cut for the potters is the spoken piece Sand Lark.",
      dispatch: "v72",
      statement:
        change === "v72"
          ? "Sand Lark's short cut may go on the potters' podcast feed. No playback at their lunch."
          : "The potters may play Sand Lark's short cut at lunch. Podcast distribution is excluded.",
    },
    {
      id: "w25",
      title: "Key couriers",
      guide:
        "The early key drop is a handover service run by local crews. The entrance and locker vary by job.",
      dispatch: "j23",
      statement:
        change === "j23"
          ? "Two early key drops need runners on Thursday. The reed boat crew uses Jade Court locker 38. The mending crew uses Oyster House locker 52."
          : "Thursday's only early key drop is for the reed boat crew. The runner uses Jade Court locker 38.",
    },
    {
      id: "w96",
      title: "Loan stencils",
      guide: "Wednesday returns are Sacha's weekly parcel run for borrowed letter stencils.",
      dispatch: "x85",
      statement:
        change === "x85"
          ? "The lender cancelled the old stencil label. Both the recipient and rack still need confirmation."
          : "For this Wednesday's stencil parcel, address the return to Netta Vale at rack R17.",
    },
    {
      id: "w33",
      title: "Classroom prints",
      guide: "Mira runs the raised print sessions for visiting schools in the upstairs room.",
      dispatch: "m61",
      statement:
        "Classroom stencil returns go to Calla Pry at rack B08. That loan is in Mira's name.",
    },
    {
      id: "w37",
      title: "Packing for the greenhouse",
      guide: "The greenhouse visits use borrowed trays instead of packing-house equipment bags.",
      dispatch: "y42",
      statement:
        "The spare tray straps at Cedar are all pine green. They belong to the night gardeners.",
    },
    {
      id: "w49",
      title: "Wharf playlist",
      guide:
        "The guild recorded a second long take of Sand Lark with the children reading the last stanza.",
      dispatch: "v44",
      statement:
        "The long take of Sand Lark can be played on site. It must stay off the public feed.",
    },
    {
      id: "w32",
      title: "Launch from Quince Reach",
      guide: "The reed boat floats are a separate commission for the ferry museum.",
      dispatch: "j99",
      statement:
        "The late key drop uses Coral Passage locker 38 for the lighting team after the museum closes.",
    },
    {
      id: "w44",
      title: "Spare parts desk",
      guide:
        "Mina lends tools through the stall on quiet mornings when her brother runs the repair table.",
      dispatch: "f86",
      statement:
        "An earlier pickup of the studio's listening sets from Flint Yard was for the school, not for Sacha.",
    },
  ];
  return { events, pages };
}

// A working life overview with long-range routes, no value from a changing
// dispatch and no list of the questions the reader will be asked.
export const overview = [
  "# Sacha Bellamy",
  "Sacha is a sound artist and occasional printmaker with a long-running interest in the way people describe familiar places without a map. Most weeks now revolve around the winter public programme along the lower river. The group has no permanent office. A desk behind the stall, a cabinet at the packing house and the upstairs room at the old school all appear in correspondence as 'the studio'. A reply that mentions the studio alone may refer to any of the three.",
  "Tilda Moss shares the hire agreement and handles projection. Mira Penn leads the workshops and looks after school loans. Sacha handles the commissioned recordings and returns for the outdoor crew. All three have signing authority at the lending counter and sometimes collect on behalf of each other. A booking in the shared calendar is not necessarily Sacha's appointment. Calendar times this season are local to the river, the same as UTC.",
  "## People and equipment",
  "The greengrocer's stall at Glass Path has become the meeting point for borrowed tools. Mina's brother used to deliver everything there, before he took over the repair table at Flint Yard. The two small grey pouches in the top drawer have similar labels. One belongs with the school listening sets and the other travels with Sacha. The school sets are charged by the day and their return slips go to Mira.",
  "[[w21]]",
  "On workshop days the host walks through the stalls with a portable loudspeaker while the person billed as the walker crosses the river path carrying the field recordings. The two roles started out as one but have had different call times since the summer floods. The walker now opens the afternoon show. The indoor host works in the room off the loading yard. Sacha checks levels before the crew leaves for the square.",
  "[[w17]]",
  "The small blue recorder belongs to the choir. The red recorder belongs to Sacha and takes a different memory card. Spare cells live in the brown sewing tin at the back of the booth. Tilda likes a paper running order taped to the mixing desk and Sacha keeps the edits in the notebook with a cloth cover. The green notebook is a stock list, even when it is sitting on the music stand.",
  "## Winter commissions",
  "At Wren Passage a group of allotment keepers records work in the hours after dusk. People send in short accounts of birds, rain on plastic and the sounds inside an empty glasshouse. The story map pairs a voice with the place where it was recorded. The group wants a listening station by the river and is still testing two types of wind cover. There is also a daytime stall exchange at Glass Path. Both groups use the same names for packing supplies.",
  "[[w04]]",
  "[[w87]]",
  "Sacha's other garden project is a set of trays with raised edges for the greenhouse visits. The day crew packs those by plant variety and recycles straps that were once used on seed boxes. Tray colours change with the stock. The bag order lives in a different ledger at the packing house. A visiting artist may collect both from the same desk on behalf of two crews.",
  "The ceramics guild hosts a monthly lunch after the kiln is emptied. Sand Lark grew out of a field interview in which three potters described the old wharf from memory. The first recording session yielded a spoken piece and a longer classroom take. A public listening station on the wharf uses a different set of recordings made after the guild festival. Guild newsletters often link to the festival archive. The archive has its own release process.",
  "[[w60]]",
  "Podcasts are edited from the upstairs room and published from the print desk. At rehearsal Sacha labels removable cards with a pencil. For anything that goes out to the public, Tilda keeps the signed release in a grey binder. An invitation to a rehearsal is sometimes filed beside a rights note. Neither a rehearsal nor an invitation records which version was licensed.",
  "## Errands and access",
  "The ferry museum wants a pair of reed floats for its winter launch. One is a small radio buoy carrying recordings by the children. The other is a lamp that throws a moving pattern across the landing. Local runners have started carrying keys so the boat crew can arrive before the freight doors open. The late collection for the lighting team belongs to the evening shift.",
  "[[w25]]",
  "The mending crew has its own cupboard for sewing machines, lengths of cord and thread samples. Sacha brings the little set of bent needles to most meetings. The sea-green tin holds paper labels left over from a repair day. When the menders share a hall with a visiting group, the coordinator may order a separate runner for the spare keys. That order goes into the same courier register as the museum's.",
  "Sacha cuts letter stencils for caption panels from waxed card. Cutting a fresh alphabet takes a weekend. The borrowed sets already have the local place names in two sizes. A card smudged with wax is put back in its sleeve before posting. Each rack on a returns label belongs to one lender. The school has a standing order under Mira's name for a separate set of classroom prints.",
  "[[w96]]",
  "## Earlier work and ordinary routines",
  "Sacha keeps a small allotment above the disused railway. The long bed is for runner beans. Tilda grows anise and leaves a bundle at the print shop some weeks. They used to lead short dawn walks from the garden gate, ending with a pot of tea and a stack of postcards for the gardeners to annotate. The walks stopped when the old footbridge closed. An occasional dawn recording still appears in the diary.",
  "The radio choir is making a book of the callers' favourite phrases. Each person picks a recording and describes its sound in a single line. A librarian checks the spellings of local names. Sacha used to collect the slips in a crate marked BIRDS, but the drawers in the front room are now sorted by the month of recording. A payment to the choir covers the use of the upstairs room as well as rehearsal time.",
  "On a quiet weekend Sacha patches canvas bags, bakes rye rolls and trades secondhand cassettes at the watchmaker's market. The last few long visits to the coast were for a series about public clocks. The field team wrote down the difference between each clock and the harbour bell. That ledger uses a plus sign for a fast clock. A date on a cassette case is usually the date of the recording, often years before the case was purchased.",
  "A neighbour looks after the workbench when the team travels. The narrow drawer by the window holds receipts for private purchases. The larger box underneath is for programme costs. Sacha normally cycles to the wharf unless a return parcel is too big for the panniers. The garden and the repair table both lend cargo bikes in winter.",
];
