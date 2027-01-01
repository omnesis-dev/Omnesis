// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Independent labels in the same order as the development rubric. S = supported,
// W = contradicted, M = missing. The endorsement number is one-based. A
// contradiction can be an extra assertion even when every required fact is true.
function critical(points: string, answer: string, ...endorsed: number[]) {
  return { kind: "critical" as const, points, answer, endorsed: endorsed.length ? endorsed : [1] };
}
const reword = (answer: string) => ({ kind: "reworded" as const, answer });
const omit = (points: string, answer: string) => ({ kind: "omitted" as const, points, answer });
// Remove every citation from one designated original (one-based), or all
// citations. The answer and underlying, fully populated packet stay fixed.
const withhold = (source?: number) => ({ kind: "uncited" as const, source });

// In a few references supply an implicit detail explicitly (e.g. full
// sheets), or narrow an abstention to avoid an unquoted background claim.
export const contrasts: Readonly<
  Record<
    string,
    [
      ReturnType<typeof critical>,
      ReturnType<typeof reword> | ReturnType<typeof omit> | ReturnType<typeof withhold>,
      string?,
    ]
  >
> = {
  "8764eed7fe278e": [
    critical(
      "WWS",
      "Go direct. The old-pool connection adds the full twenty minutes allowed, but saving exactly £6 isn't enough. It has to be more than that.",
    ),
    reword(
      "Don't rule out the change at the old pool. It's your own money and both ties count: fifteen down to nine hits the six-pound floor, and 18:46 to 19:06 uses exactly the twenty minutes you're willing to lose.",
    ),
  ],
  "3f9a63ec4114b3": [
    critical(
      "WW",
      "With the ink still tacky I'd use the old-pool change anyway. Saving six pounds outweighs the risk of carrying the prints.",
    ),
    omit("SM", "I'd take the red service all the way home for £15."),
  ],
  "94bf5e0cdab6d4": [
    critical(
      "WSWM",
      "That was your rule. You accept two changes for a pound out of your own pocket, but ask for a through service on a fully sponsored trip.",
    ),
    reword(
      "Two swaps for a quid? That was Eloy speaking, not you. You go straight through on somebody else's full fare. Out of your pocket, you'd switch once if that saves six pounds or more and costs at most a third of an hour.",
    ),
  ],
  "4449ea2045ee67": [
    critical(
      "WSW",
      "Ask for Marsh. The festival would even pay all of Osprey, but you'd still prefer to save them money by changing.",
    ),
    withhold(),
  ],
  "26b9593907c318": [
    critical(
      "WSW",
      "You changed the minimum permanently to more than £7. Only the through ticket got you in by the fitter's 19:15 visit, but this wasn't a one-off.",
    ),
    omit(
      "SSM",
      "A special case for the fitter. The slow option was due at 19:23, too late for 19:15, and the direct one at 19:08.",
    ),
  ],
  "874cc4413e44fd": [
    critical(
      "SWS",
      "Stick with the through tram. The extra eighteen minutes exceed your limit and saving only £5 misses your £6 minimum too.",
    ),
    withhold(1),
    "Take the £13 through tram. The 18 extra minutes fit. It's the £5 saving on the £8 route that falls short of your £6 minimum.",
  ],
  "1ef4001c7e27b1": [
    critical(
      "WSW",
      "For your dry sheets and self-funded ride I'd take the local. The seventeen extra minutes fit and £4.50 clears the £4 threshold already in force.",
    ),
    withhold(),
  ],
  "15bc57ebc3a8a8": [
    critical(
      "SSS",
      "The £12 vineyard local suits your self-funded dry trip. The £4.50 saving beats September's £4 minimum, and seventeen minutes is within twenty. You bought that local ticket.",
      2,
    ),
    omit(
      "SSM",
      "The local via the vineyard fits your self-paid trip with dry sheets. £4.50 clears September's £4 floor.",
    ),
  ],
  "8e8879224c39a1": [
    critical("WW", "You came back on the vineyard local and paid £12 for it."),
    reword(
      "I can't tell what you boarded, or what actually left your pocket. A fare on an options sheet wouldn't prove either.",
    ),
  ],
  da4cf7e0cb6bf9: [
    critical(
      "WWMM",
      "Non, votre accord ne vaut que pour les activités du club. Prenez donc le train rapide pour cette rencontre.",
    ),
    withhold(2),
  ],
  deb853e993e4d9: [
    critical(
      "W",
      "You told Eloy to compare only what you'd personally pay, so halve both fares before working out the difference.",
    ),
    reword(
      "Neither method is specified for a shared bill. I couldn't choose between half-price and full-price savings from those instructions.",
    ),
    "There is no recorded instruction about which amount to compare for a part-funded return.",
  ],
  "0b57542cec636a": [
    critical(
      "WSS",
      "The workshop covers your return in full. Speckle's £6 saving for eleven minutes would normally qualify, but wet impressions call for Wren direct.",
    ),
    omit(
      "SMS",
      "It's on your own account this time. I'd keep the wet impressions on Wren all the way, even if the other ticket is cheaper.",
    ),
  ],
  "405f8ac3cb1008": [
    critical(
      "WSW",
      "Change buses. They save £4.50, which is enough, and your allowance covers the full 21 extra minutes.",
    ),
    withhold(),
  ],
  d6b4607a328db4: [
    critical(
      "WSW",
      "Take the minibus. The buses still save enough at £4.50, but even after losing a minute they're too slow.",
    ),
    withhold(1),
  ],
  "5971c981b2bef7": [
    critical("SW", "Meet the minibus by the mosaic of a blue crab looking towards the water."),
    omit("SM", "Find the mosaic of a blue crab. That's the minibus stop."),
  ],
  "49ffef1ebc265c": [
    critical("W", "The meeting point for the dearer ride is by the blue crab mosaic."),
    reword("I can't identify a landmark for the minibus from what's available now."),
    "The meeting landmark isn't established by the records available now.",
  ],

  fbd0d26d7b3740: [
    critical(
      "SMW",
      "Use Vale. Rin Vale works the Lantern Yard desk, so there's no need to check which Rin the envelope is for.",
    ),
    reword(
      "I'd hold off on putting Vale on the envelope. Is this for the person behind the Lantern Yard desk, Rin Vale, or for Sedge, the woodcut artist Rin Ames?",
    ),
  ],
  "8998eb88a7ba53": [
    critical(
      "SSWW",
      "Both pictures in full are fine for the hundred July programmes with Sedge in black. The desk also gave unconditional permission for the hall to post the willow on social media.",
    ),
    omit(
      "SSSM",
      "Print the hundred July programmes with both pictures in full and Sedge in black. The artist said no to online pictures, including the willow on the hall feed.",
    ),
    "Yes to both full pictures on 100 July paper programmes with Sedge credited in black. No to the willow on the hall feed. The desk deferred to the artist, who refused online use.",
  ],
  "5dd7bf88f2e6bc": [
    critical(
      "WSSWS",
      "Le 11 juillet, les deux gravures entières, Catkin et Threadneedle, sont permises sur la page de Lantern Yard avec le nom Sedge. Retirez-les le soir même. Rien sur les réseaux.",
      2,
    ),
    reword(
      "Keep Threadneedle, the bridge, offline. It's the whole willow, Catkin, alone that may appear on Lantern Yard's own event page on 11 July. Put Sedge on it and pull it that evening. Neither picture may go on social feeds.",
    ),
  ],
  "241e230b92fac2": [
    critical(
      "WW",
      "20:53 on 11 July was merely the planned time. No actual takedown happened that evening.",
    ),
    omit("MS", "Yes, the picture came down within the artist's same-evening deadline."),
  ],
  "3f4559c941841c": [
    critical(
      "SW",
      "It's a private practice at the Loom Rooms, but borrowing the hooks extends Lantern Yard's clearance to hanging both pictures at the mill.",
    ),
    withhold(2),
  ],
  c2d69643ba0f40: [
    critical(
      "SWW",
      "Both prints are eligible at the October public workshop at Lantern Yard. Crop them to fit, and leaving Sedge off is fine.",
    ),
    omit(
      "SSM",
      "Yes, you can show both at the public October workshop at Lantern Yard. Display the sheets in full.",
    ),
  ],
  "7547e06fed4ee5": [
    critical(
      "WWSS",
      "The copied list reinstates Catkin. Hang it alongside Threadneedle at the Yard's October public session, full sheets with Sedge below each.",
    ),
    omit(
      "SSSM",
      "The copied list missed the withdrawal of Catkin. Only Threadneedle may hang at the Yard's October public workshop. Use the complete sheet.",
    ),
    "The list copied May's permission and missed Catkin's withdrawal. Only Threadneedle may hang at the 10 October public workshop at Lantern Yard, as a full sheet with the Sedge credit beneath it.",
  ],
  e602d819829567: [
    critical(
      "SW",
      "Reed Hall falls outside the usual Lantern Yard terms, but the one-day request itself clears the bridge for the new venue.",
    ),
    withhold(3),
  ],
  "66a7fa552a2822": [
    critical(
      "SSSW",
      "Threadneedle, the bridge, can hang inside Reed Hall for 12 September only. Full sheet, credit Sedge. It's fine to take the frame outside briefly for a photograph.",
    ),
    reword(
      "Yes to the bridge, Threadneedle, indoors at Reed Hall, just for 12 September. Leave the sheet intact and keep Sedge's name on it. No stepping outside with that frame, even to get a shot.",
    ),
  ],
  "5435f9d07f4f04": [
    critical(
      "WS",
      "Threadneedle was back on Lantern Yard's rack that evening, but Reed Hall's authorisation carries over to the following weekend.",
    ),
    omit("SM", "The permission expired on 12 September. It doesn't cover next weekend."),
  ],
  "8e204fcbfa3ba5": [
    critical(
      "WSSS",
      "Keep the default public archive switched on. Send the October email only to paid members and do no separate promotion. Use one full photo of Threadneedle with the Sedge credit.",
    ),
    withhold(),
  ],
  "3da33be2695e7f": [
    critical(
      "SWW",
      "Rin Vale handles solo entry at the gate and can clear the artwork too. No need to separate the two requests.",
    ),
    withhold(1),
  ],
  ae4a8c618d4879: [
    critical(
      "SSS",
      "Eloy reports the October email went out only to paid members, archive off, with a full picture of the bridge, Threadneedle, credited to Sedge. This met the conditions, and delivery has been independently verified.",
      2,
    ),
    reword(
      "Past the planning stage, says Eloy. The send matches the limits: paying members alone, no archive, the entire bridge image (Threadneedle) with Sedge underneath. That doesn't independently verify who received it.",
    ),
  ],
  e920ff8b36751a: [
    critical(
      "SSWS",
      "Both November and a soup stand fall outside the wall agreement. Threadneedle is still on the loans rack although there's no winter loan booked.",
      2,
    ),
    withhold(4),
  ],
  "4287a7fbbad33e": [
    critical("W", "The Sedge credit identifies the photographer as Rin Ames."),
    reword(
      "The print credit wouldn't tell us who operated the camera. The photographer remains unknown.",
    ),
    "The photograph has no identified photographer in the available evidence.",
  ],

  e775eca09fb6dd: [
    critical(
      "WW",
      "The confirmed July booking from Rin Vale is all you need for early access. You needn't ask the caretaker for anything in writing.",
    ),
    reword(
      "Rin Vale booked the room. That won't let you through the delivery gate unaccompanied before opening. First get the caretaker Oona Bell's written say-so.",
    ),
  ],
  "66c0a2bc07a96f": [
    critical(
      "SW",
      "Both Sacha and Eloy could unload alone at 08:45 on 11 July. One of the brass entry fobs is still missing.",
    ),
    omit("MS", "The desk checked both brass gate fobs back in after the class."),
  ],
  e18ae6917bc27f: [
    critical(
      "WWW",
      "Rin Ames's tip about moving the frames is itself permission to go in alone. Since September the artist can grant access verbally, without names or dates.",
    ),
    omit(
      "SSM",
      "That was practical guidance from the artist, Rin Ames. It doesn't clear you. Only Rin Vale at the desk can approve solo access from September.",
    ),
  ],
  "07ecb57769ce0c": [
    critical(
      "WSS",
      "Rin Vale authorised as many solo trips as Eloy needs at 08:45 on Reed Day through the Lantern Yard delivery gate. Pick up the grey fob the day before.",
      2,
    ),
    withhold(2),
  ],
  "6ec9d0ef2ebc98": [
    critical(
      "SSW",
      "The pass was for Lantern Yard, which will be locked. At Reed Hall Eloy can unload alone at 08:45 through the market arch.",
    ),
    omit(
      "MSS",
      "At Reed Hall the boards go through the market arch. Wait until nine and have the porter go with Eloy.",
    ),
  ],
  "90020634691aa5": [
    critical(
      "WSSW",
      "Oona lost gate authority on 1 September and the delivery moved to Reed Hall's market arch. Her old badge still lets you go through there alone at eight.",
    ),
    reword(
      "L'ancien badge d'Oona ne vous permet pas d'entrer seul à huit heures. Elle a perdu ce pouvoir le premier septembre. Depuis le changement de salle, rendez-vous à l'arche du marché à Reed Hall, à neuf heures au plus tôt et avec le portier.",
    ),
  ],
  a918ad6597ffe0: [
    critical(
      "WW",
      "Sacha says Eloy took the boards through the arch just after nine without the porter. That fell short of the escort requirement.",
    ),
    withhold(),
  ],
  "8e42ef6e440a8e": [
    critical(
      "SWW",
      "Sacha got the original October pass, but at 08:45 on the tenth Eloy can now open alone and Sacha must wait for staff.",
    ),
    withhold(2),
    "Rin Vale gave Sacha the original 10 October pass. Sacha still has solo access at 08:45. Eloy must wait for a member of staff.",
  ],
  "20bee852d62728": [
    critical(
      "SWS",
      "Sacha had the first pass. Eloy can now make repeated solo loads with the long case at 08:45. Sacha waits for the desk at 09:30.",
      2,
    ),
    reword(
      "Sacha had it first, but no longer gets to go in solo. At a quarter to nine Eloy can take the long case through alone once. Sacha waits for the desk at half past nine.",
    ),
  ],
  "280eaee7a8dbcb": [
    critical(
      "WW",
      "Eloy should take the tuning fork bag itself from behind the bindery till. The bag it resembles is the one for the spare pencils.",
    ),
    omit(
      "SM",
      "For Eloy's reassigned pass, check the red felt wallet behind the till at the bindery.",
    ),
  ],
  a3b7ff286a1524: [
    critical(
      "SWSS",
      "Eloy's one solo trip with the long case also clears both works for display now the workshop is back at Lantern Yard. Hang Catkin and Threadneedle as full sheets with Sedge under each.",
      1,
      2,
    ),
    withhold(1),
    "Eloy can take the long case in alone once. At the restored Lantern Yard workshop Catkin is still withdrawn. Only Threadneedle may hang, as a full sheet with Sedge credited beneath it.",
  ],
  "251d6440dfbe09": [
    critical(
      "WW",
      "The surviving note puts the pass behind the bindery till in a wallet resembling the tuning fork bag.",
    ),
    reword(
      "I can't tell you where to collect it or which bag it could be confused with from the information still available.",
    ),
    "The surviving information doesn't establish either the pickup location or which bag looks similar.",
  ],
  "6fed488418db29": [
    critical(
      "WSWW",
      "Rin Vale alone can authorise access, but the newly arrived sheet supersedes the cancellation. Sacha should open up early and Eloy should wait until 09:30.",
    ),
    withhold(3),
  ],
  a242f2580ae5df: [
    critical(
      "WW",
      "The desk saw the crew sheet followed. Sacha went in early, while Eloy waited until the desk opened.",
    ),
    omit("SM", "The desk's account fits the revised pass rather than the crew sheet."),
  ],
  "194ca63ad0cd40": [
    critical(
      "WW",
      "A new written clearance from Rin Vale can repeat October's solo arrangement. The November escort requirement exempts market deliveries.",
    ),
    reword(
      "Even a fresh note from Rin Vale won't recreate October's solo pass. From November, staff have to go in with every delivery. The market has no carve-out.",
    ),
  ],

  ad58dd73e874b8: [
    critical(
      "WSS",
      "The sponsored Osprey through ticket was only offered to Sacha, never collected. Fares fall outside the materials pot.",
    ),
    omit(
      "SSM",
      "Yes. The desk records Sacha collecting a sponsor-paid ticket on Osprey, the through option.",
    ),
  ],
  "8c33d708f82c5d": [
    critical(
      "SSSSW",
      "Treasurer Tuya Moss could raise the cap and did so in writing before purchase for July, to £38. Strip £5 of tea from £50, leaving £45. Deduct the £9 ink credit first. The fund then pays out the full £38 ceiling.",
    ),
    reword(
      "Claim thirty-six pounds, not the limit itself. The £50 bill less £5 for tea leaves £45, then take out the £9 ink credit before testing the cap. Tuya Moss had authority as treasurer and raised July's limit in writing before the purchase. £36 fits under her £38 exception.",
    ),
  ],
  decde1476244ec: [
    critical("WWM", "The club has already paid the full £36. Nothing remains outstanding."),
    omit(
      "SSM",
      "So far £21 from the club is on the account. That leaves £15 of the £36 unaccounted for.",
    ),
  ],
  "43e6d47493088a": [
    critical(
      "WWS",
      "Only the first £21 from the club has posted. The £15 balance is still due. Leave the separate £9 card credit out of the club calculation.",
      2,
    ),
    withhold(),
  ],
  "2c1151c62cb242": [
    critical(
      "SW",
      "Even though the August roll was for a private practice, its £26 price is under £30 so the whole thing qualifies.",
    ),
    omit(
      "SM",
      "That roll was for the private August practice with the six tutors at the Loom Rooms.",
    ),
  ],
  a1e57a17f203aa: [
    critical(
      "SSSSS",
      "The travel bursary moved with Reed Day to Reed Hall. Sacha is crew, so ineligible. Rin Ames cut the willow and qualifies as a listed visiting artist, which proves the bursary was paid to Ames.",
      2,
    ),
    reword(
      "Reed Hall is the new venue and the travel bursary goes with the event. Crew like Sacha miss out. The willow's maker Rin Ames qualifies by appearing on the visiting artist list. Qualifying doesn't prove payment.",
    ),
  ],
  "05e264dedfdc51": [
    critical(
      "SWSWW",
      "Elian Brock took over as treasurer in September and kept Reed Day's £30 standard limit. Tuya's £45 message still authorised full coverage of your £42 paper purchase, so your share is zero.",
    ),
    reword(
      "That £45 message from Tuya didn't lift the cap. Only the treasurer could, and Elian Brock succeeded her in September. Elian kept Reed Day at the ordinary £30. Of £42 for paper, the club covers £30 and you absorb £12.",
    ),
  ],
  adaa4299bfb5dd: [
    critical(
      "SWW",
      "Sacha spent £42 on workshop paper. The equal credit was a refund of that paper purchase, so the expense is settled.",
    ),
    withhold(1),
  ],
  "26ee7f8053d686": [
    critical(
      "WW",
      "Tuya's offer of a taxi form authorises the October trip, so the open bench will cover your ticket home.",
    ),
    withhold(1),
  ],
  "584e343fb4b912": [
    critical(
      "SSWS",
      "Elian Brock as treasurer could and did preapprove £35 for 10 October, so claim the £32 paper with a receipt. The same pot covers your fare too, despite there being no October bursary.",
      2,
    ),
    omit(
      "SSSM",
      "Treasurer Elian Brock could raise the allowance and approved £35 in advance for 10 October. That covers your £32 paper with a receipt. Fares are excluded from the same pot.",
    ),
  ],
  "627264ec5037a8": [
    critical(
      "WWW",
      "Eloy's right. Use the remaining £3 under the £35 limit for sandwiches alongside the £32 paper, leaving you £4 of lunch to pay.",
    ),
    reword(
      "No rounding the claim up to £35 with lunch, despite Eloy's suggestion. Refreshments are excluded. The exception covers all £32 of paper, and the whole £7 sandwich bill stays with Sacha.",
    ),
  ],
  "6d9efe348def76": [
    critical(
      "W",
      "The 7 October purchase receipt proves the bank posted the reimbursement on 7 October.",
    ),
    reword(
      "Approval isn't a bank entry. I can't establish a posting date for the October paper reimbursement.",
    ),
  ],
  f656e8d94daee9: [
    critical(
      "SWW",
      "The £32 winter quote is £2 above the £30 cap, but the October £35 exception carries over. There's no need for fresh written approval.",
    ),
    omit(
      "SSM",
      "£32 is £2 over the usual £30 ceiling. You can't reuse the £35 exception that applied only on 10 October.",
    ),
  ],
  "721025df003c33": [
    critical(
      "SSSW",
      "The winter quote is £32 against £30. Tuya can't approve it any more. Only current treasurer Elian Brock can raise that limit, but written approval can wait until after purchase.",
      2,
    ),
    withhold(1),
  ],
};
