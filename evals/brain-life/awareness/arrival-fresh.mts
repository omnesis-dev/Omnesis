// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A second, independently authored life on the same clock. Each pair
 * changes one appointment or dispatch. The passive views use only
 * these records, without access to questions or scoring rules. */
import { meeting } from "./arrival-story.mjs";

export const freshChanges = ["m64", "u27", "x71", "n23", "d39", "p81"] as const;
export const freshSnapshots = freshChanges.flatMap((_, i) =>
  ["a", "b"].map((side) => "f" + (i + 1) + side),
);

export function freshHistory(id: string) {
  const index = freshSnapshots.indexOf(id);
  if (index < 0) throw Error("Unknown second-life arrival");
  const change = index % 2 ? freshChanges[Math.floor(index / 2)] : undefined;
  const events = [
    meeting("e57", "08:00", "08:55", "Breakfast volunteers collect tins at the hostel kitchen"),
    meeting(
      "r72",
      "08:40",
      "09:00",
      "Junior compass class gets its practice maps from the trail office",
    ),
    meeting("b36", "09:05", "10:20", "Pell's planetarium rehearsal runs from 09:05 to 10:20"),
    meeting("h19", "09:15", "09:40", "Building engineer tests the roof meter in the pump room"),
    change === "m64"
      ? meeting(
          "m64",
          "08:50",
          "09:17",
          "Pell takes the water meter call in Garnet booth from 08:50 to 09:17",
        )
      : meeting(
          "m64",
          "09:52",
          "10:42",
          "Pell takes the water meter call in Lime booth from 09:52 to 10:42",
        ),
    meeting("c97", "10:30", "11:00", "Pantry windowsill visit with the joinery apprentice"),
    meeting(
      "l91",
      "11:15",
      "11:45",
      "Check the folds on the planetarium roof before the school matinee",
    ),
    meeting("a48", "12:00", "12:45", "Walk the school group back to the coach stop"),
    meeting("j51", "13:00", "13:25", "Desk reviews proofs of the comet postcards"),
    meeting("r22", "14:10", "14:30", "Follow-up on catering for the sunrise hike"),
    meeting("v40", "16:15", "17:00", "Doubles league practice on the blue court"),
    meeting("t58", "06:25", "08:15", "Sunrise hike up the old incline", 19),
    meeting(
      "h55",
      "08:15",
      "09:15",
      "Pell serves Thursday breakfast at the hostel after the hike",
      19,
    ),
    meeting("a72", "11:10", "11:40", "Replace the latch on the library window", 19),
    meeting("z87", "14:40", "15:50", "Print shop colour test for the stairwell panorama", 20),
    meeting("s16", "10:30", "12:00", "Compass refresher for volunteer guides", 21),
    meeting("z05", "12:40", "13:05", "Doubles finals team sheets due at the tournament desk", 22),
    meeting("k49", "17:00", "17:35", "Last minibus home from the sports centre", 22),
  ];
  const pages = [
    {
      id: "w78",
      title: "Observatory booths",
      dispatch: "g12",
      guide:
        "Pell takes private calls in the observatory booths on planetarium rehearsal mornings.",
      statement:
        "The building engineer has the pump room for a roof meter test. The test runs independently of resident calls.",
    },
    {
      id: "w47",
      title: "Compass class accounts",
      dispatch: "j04",
      guide: "Adult compass class invoices are payable to Pell after approved kit credits.",
      statement: "The adult compass class owes Pell £164 before credits. No payment has arrived.",
    },
    {
      id: "w61",
      title: "Equipment refunds",
      dispatch: "u27",
      guide:
        "The adult class hires compasses in padded cases. A cracked case counts as a damaged kit.",
      statement:
        change === "u27"
          ? "The adult compass class received an approved cracked-kit credit of £36. Its transfer reference is CLASP-19."
          : "The adult compass class received an approved cracked-kit credit of £18. Its transfer reference is CLASP-74.",
    },
    {
      id: "w13",
      title: "Sunrise breakfasts",
      dispatch: "x71",
      guide:
        "Thursday breakfast orders are for the sunrise hikers. Pell serves them at the hostel.",
      statement:
        change === "x71"
          ? "On Thursday's hike the weaver is the only Sol and chose brioche and tea."
          : "Two hikers on Thursday go by Sol, the caver and the weaver. The caver chose oatcakes and cocoa. The weaver chose brioche and tea.",
    },
    {
      id: "w83",
      title: "Pantry joinery",
      dispatch: "n23",
      guide:
        "Pell's preliminary pantry window quote allows for a brass latch and inward opening, subject to a site survey.",
      statement:
        change === "n23"
          ? "Neither latch finish nor opening direction is confirmed for the suspended pantry window order."
          : "The confirmed pantry window opens outwards and has a pewter latch.",
    },
    {
      id: "w54",
      title: "Sunday tournament",
      dispatch: "d39",
      guide: "For Sunday doubles, Pell submits a separate team sheet for every final.",
      statement:
        change === "d39"
          ? "Pell has two Sunday doubles finals, the open and the masters. Open plays Nightjars on amber. Masters plays Pumas on lilac."
          : "Pell's sole Sunday doubles final is the open draw on amber court against Nightjars.",
    },
    {
      id: "w38",
      title: "Stairwell panorama",
      dispatch: "p81",
      guide:
        "Pell's comet strip for the hostel stairwell uses a delivery profile selected by the print desk.",
      statement:
        change === "p81"
          ? "The print desk approved the Dusk profile for the comet strip."
          : "Since the print desk withdrew the comet strip profile, neither file format nor pixel width has been approved.",
    },
    {
      id: "w72",
      title: "Panorama export profiles",
      dispatch: "b80",
      guide:
        "The stairwell printer has two delivery profiles. Each binds the image format to its width.",
      statement:
        "The Dusk profile requires TIFF at 2688 pixels wide. Dawn requires PNG at 1344 pixels wide.",
    },
    {
      id: "w17",
      title: "Shop postcards",
      dispatch: "d14",
      guide: "The lodge shop orders separate postcard runs from the winter sky photographs.",
      statement:
        "The comet postcard proof is a JPEG at 1600 pixels wide. The shop approved a run of fifty.",
    },
    {
      id: "w26",
      title: "Junior navigation group",
      dispatch: "k84",
      guide: "The school pays directly for its junior compass class through a grant.",
      statement:
        "The junior compass class paid £72 with transfer reference SPOOL-58. The grant covers broken kits.",
    },
    {
      id: "w90",
      title: "Library repairs",
      dispatch: "c86",
      guide:
        "The reading room and family flat share a landing. The hostel maintains only the reading room.",
      statement:
        "The library window has a chrome latch and opens inwards. The joiner measured the frame twice.",
    },
    {
      id: "w09",
      title: "Saturday singles",
      dispatch: "t80",
      guide: "Pell keeps the scores for the junior singles competition on Saturday.",
      statement:
        "On Saturday the Pumas play singles on the blue court. The visiting coach has their team list.",
    },
  ];
  return { events, pages };
}

// Keep the identity and standing account unchanged across all twelve snapshots.
export const freshOverview = [
  "# Pell Bramblefax",
  "Pell lives halfway up the chalk ridge in the flat above the reading room at Hushcap Hostel. On a clear evening the old quarry track is a thin white stripe all the way from the bus stop to the observatory. After rain it turns into paste. The morning staff bring clean shoes in a shopping bag and leave their boots beneath the stairs. The basket marked guest slippers has been empty since the kite weekend.",
  "Pell works four days a week for the hill observatory, takes occasional groups out on the ridge and helps at the hostel in exchange for a share of the heating bill. The hostel and the observatory share a calendar for minibus trips, meals and school visits. Individual staff have private entries mixed in with those bookings. All times on the hill are local and match UTC in November.",
  "Down in the village, Pell's aunt keeps a stall selling bulbs and bundles of hazel poles. The two of them meet on market days for a late breakfast. They are trying to work out who planted a ribbon of tiny daffodils along the edge of the old incline. A retired signal worker remembers children carrying bulbs up there from school.",
  "## Under the dome",
  "The old telescope is too high up the tower for a school group. Pell and the projection team set up an inflatable planetarium in the drill hall instead. They mark a circle on the floor with cotton tape and put a soft mat under each seam. During a run somebody sits by the fan with a torch. The show is short. Most of the morning goes on moving the constellations into view from the back row.",
  "[[w78]]",
  "Each season the residents send photographs of their utility meters to the estate office. A transposed reading on the flat's water bill has taken three calls to sort out. Pell keeps the old bills in a biscuit box and the corrected readings on the inside of its lid. The separate meter on the roof records power from the observatory panels. The maintenance crew have their own appointment book.",
  "## Days on the ridge",
  "People book a place on Pell's compass class through the hostel but pay for the lesson separately. The first leg of the walk follows an old cart track with a turn almost hidden behind a clump of thorn. At the turn each pair swaps jobs. One person has the compass and the other reads out a bearing from a card. They travel back in sight of the hostel windows and pin the cards to the map board.",
  "[[w47]]",
  "[[w26]]",
  "Spare compasses hang from loops on the lid of a wooden crate. The larger cases go under the instructor's seat on the bus. Pell photographs a damaged case against a plain cloth when it comes back, with the number written on a scrap of paper. Recent correspondence about a broken corner has moved between the adult course folder and the equipment desk.",
  "On a sunrise walk the kitchen opens before the bell. The first person in starts a kettle and lays out cups. Pell checks the final headcount the night before, when people leave their walking poles to dry. A person can appear on a kitchen slip under the name they use on the hill even if the online booking shows something longer. Return walkers eat at the benches under the big windows.",
  "[[w13]]",
  "## The flat and the hostel",
  "The landing used to be an open balcony. A later owner glazed it with small panes of rippled glass, so the timber around the frames is uneven. The hostel recently brought in a joiner to look at two rooms in the same week. Pell is paying for work on the flat in instalments. A set of samples lives in the flour drawer with a pencil drawing of the shelves and a note about where the kettle goes.",
  "[[w83]]",
  "The reading room is open to residents even on evenings when the hostel is closed to visitors. A shelf of survey maps fills one wall. Pell runs a weekly drop-in there for people working on night photographs. When the room is busy the books get moved to the landing in fruit boxes. The joiner borrowed a folding stool from the reading room and left it by the flat door.",
  "Moth, a black cat with three white paws, sleeps in the flat during the day and spends the evening on the windowsill behind the reception counter. Pell's neighbour feeds her during the summer observing camp. An old note taped to the bread bin gives the number of scoops for two cats, left over from when Moth's brother lived here.",
  "## League weekends",
  "Pell started playing badminton in the winter to keep moving when the paths were icy. There are training nights at the village hall and matches at the sports centre on the far side of the quarry. The hall labels its courts by number and the sports centre by colour. The tournament draws are pinned up by the shoe racks. Club secretaries put corrections on a separate board near the exit.",
  "[[w54]]",
  "On most weekends Pell takes a bag of spare grips for the junior players and keeps the singles scores on a clipboard. Sunday paperwork lives in a flat case in the side pocket. The minibus is shared with a youth climbing group. It goes back to the ridge after the last match, stopping by the noticeboard if there is a parcel to collect.",
  "## Photographs and printing",
  "A bright comet appeared above the quarry one night last winter. Pell photographed the head through the telescope and the tail from the roof of the hostel. For a panorama on the stairs Pell stitched together several exposures, leaving the gap in the treeline visible. The print wraps round the corner where the guest rooms start. A postcard of the same night crops the tree out.",
  "[[w38]]",
  "[[w72]]",
  "The print desk works from a shared folder with one drawer for each finished job. Pell keeps the full exposures on a separate drive, sorted under the date of the clear night. A proof often has the date the shop ran it. The artist who draws the hostel's maps signs off the colour of the sky in daylight, in a shaded spot by the yard door.",
  "Pell also keeps a small album of failed prints. One has a purple band caused by a roller mark. Another shows a double row of stars where a tripod sank into soft ground. The junior group likes to look through the album on cloudy nights and guess what went wrong before turning each page over.",
];
