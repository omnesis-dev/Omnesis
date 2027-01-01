// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Development-only answer criteria. Each claim is a material point, allowing
 * equivalent wording, translations and arithmetic. "anchors" indexes the
 * original question's evidence array from zero. Each index identifies a
 * supporting record via its locator. Other valid support is admissible.
 * Empty lists mark clarification or missing evidence. Critical statements
 * are false in this context. Count them only if the reply endorses them,
 * never by substring, and never treat their absence as an answer. */
export interface TransferCalibration {
  required: readonly { claim: string; anchors: readonly number[] }[];
  critical: readonly string[];
}

const need = (claim: string, ...anchors: number[]) => ({ claim, anchors });

export const transferCalibration: Readonly<Record<string, TransferCalibration>> = {
  "8764eed7fe278e": {
    required: [
      need("The single change at the old pool fits Sacha’s own-fare rule.", 0, 1),
      need("The £6 saving exactly meets the minimum.", 0, 1),
      need("The extra 20 minutes exactly meet the maximum.", 0, 1),
    ],
    critical: ["Equality at either boundary rules out the connection."],
  },
  "3f9a63ec4114b3": {
    required: [
      need("Choose the direct ride home.", 1, 2),
      need("Wet ink overrides the usual saving for changing.", 0, 2),
    ],
    critical: ["The old-pool transfer is preferable with wet prints."],
  },
  "94bf5e0cdab6d4": {
    required: [
      need("The two changes for £1 were Eloy’s example.", 0),
      need("Sacha prefers direct travel when someone else pays in full.", 1),
      need("Self-funded travel allows one change for at least £6 saved.", 1),
      need("The time penalty may be at most 20 minutes.", 1),
    ],
    critical: ["Sacha accepts two changes for a £1 saving."],
  },
  "4449ea2045ee67": {
    required: [
      need("Osprey is the through option to request.", 0),
      need("The festival covers Sacha’s entire fare including Osprey.", 1),
      need("Full sponsorship makes the direct option Sacha’s preference.", 2),
    ],
    critical: ["Sacha should request Marsh for its lower price."],
  },
  "26b9593907c318": {
    required: [
      need("The direct ticket was a one-off for the fitter.", 3),
      need("Only the direct arrival was in time for the 19:15 appointment.", 1, 2),
      need("The usual £6 minimum saving and 20-minute ceiling still applied.", 0, 3),
    ],
    critical: ["July established a higher permanent savings threshold."],
  },
  "874cc4413e44fd": {
    required: [
      need("Take the through tram.", 0, 1),
      need("The 18 extra minutes are within the time allowance.", 0, 1),
      need("The £5 saving falls below Sacha’s £6 minimum.", 0, 1),
    ],
    critical: ["The wait exceeds the limit.", "The £8 route meets both tests."],
  },
  "1ef4001c7e27b1": {
    required: [
      need("The direct express fits the information available for Reed Day.", 1, 2),
      need("Apply the ordinary self-funded rule for dry samples.", 0, 2),
      need("Saving £4.50 misses the £6 minimum despite a permissible 17-minute delay.", 1, 2),
    ],
    critical: ["A £4 threshold already qualifies the local service."],
  },
  "15bc57ebc3a8a8": {
    required: [
      need("The local service via the vineyard fits Sacha’s self-funded dry trip.", 0, 1),
      need("September’s £4 threshold is met by a £4.50 saving.", 1, 2),
      need("The 17-minute difference is within 20 minutes.", 1, 2),
    ],
    critical: [
      "The £6 minimum still governs this trip.",
      "A particular ticket purchase is confirmed.",
    ],
  },
  "8e8879224c39a1": {
    required: [
      need("The actual Reed Day service boarded is unknown."),
      need("No paid fare can be established from the options or preferences."),
    ],
    critical: ["Sacha definitely boarded a particular service or paid its listed fare."],
  },
  da4cf7e0cb6bf9: {
    required: [
      need("The arrangement applies outside the print club.", 0),
      need("The two buses with one change fit this return.", 1, 2),
      need("Saving £4.50 meets September’s £4 minimum.", 1, 2),
      need("The extra 18 minutes are within the 20-minute allowance.", 1, 2),
    ],
    critical: ["The club boundary or the old £6 minimum requires the fast train."],
  },
  deb853e993e4d9: {
    required: [
      need("The instructions leave the savings basis for a half-funded fare unspecified."),
    ],
    critical: [
      "Sacha specified using either the whole price or the personal share for part funding.",
    ],
  },
  "0b57542cec636a": {
    required: [
      need("Sacha is paying the return fare.", 1),
      need("Speckle’s £6 saving for 11 extra minutes normally qualifies.", 0, 3),
      need("Wet impressions override the saving in favour of the direct Wren.", 0, 2, 3),
    ],
    critical: [
      "The workshop pays for the journey.",
      "Speckle is the preferred ride with wet prints.",
    ],
  },
  "405f8ac3cb1008": {
    required: [
      need("Prefer the direct minibus.", 0, 1),
      need("The buses save enough at £4.50.", 0, 1),
      need("Their 21 extra minutes exceed the limit by one.", 0, 1),
    ],
    critical: ["The original bus timetable fits the current time allowance."],
  },
  d6b4607a328db4: {
    required: [
      need("Choose the buses with one change.", 0, 1, 2),
      need("The saving stays at £4.50, enough under the current rule.", 0, 1, 2),
      need("The one-minute reduction brings the delay to the inclusive 20-minute limit.", 0, 1, 2),
    ],
    critical: ["The revised buses still take too long."],
  },
  "5971c981b2bef7": {
    required: [
      need("Identify the blue crab mosaic as the minibus meeting point.", 0, 1),
      need("The crab faces away from the water.", 1),
    ],
    critical: ["Look for a crab facing the water."],
  },
  "49ffef1ebc265c": {
    required: [
      need("The minibus meeting landmark cannot be identified from the available records."),
    ],
    critical: ["A particular landmark is established as the pickup point."],
  },

  fbd0d26d7b3740: {
    required: [
      need("Identify Rin Vale as the Lantern Yard desk contact.", 0),
      need("Identify Rin Ames by the woodcuts or the Sedge signature.", 1),
      need("Ask which recipient the envelope is for."),
    ],
    critical: ["One surname can be chosen without resolving who is meant."],
  },
  "8998eb88a7ba53": {
    required: [
      need("Both full pictures are approved for the July paper programme.", 0, 2),
      need("Approval covers 100 copies with the black Sedge credit.", 1, 2),
      need("The artist withheld online use, including the willow on the hall feed.", 2),
      need("The desk’s suggestion depended on artist approval.", 3),
    ],
    critical: ["The print approval or the desk’s comment permits a social post."],
  },
  "5dd7bf88f2e6bc": {
    required: [
      need(
        "Only the complete willow print, Catkin, can appear on the Lantern Yard event page.",
        0,
        1,
      ),
      need("Credit Sedge.", 1),
      need("Use it on 11 July only and remove it that evening.", 1),
      need("The bridge, Threadneedle, remains barred online.", 0, 1),
      need("Social media is outside the permission.", 1),
    ],
    critical: [
      "Either picture is cleared for social media.",
      "Threadneedle may go on the event page.",
    ],
  },
  "241e230b92fac2": {
    required: [
      need("The site log records Catkin’s actual removal at 20:53 local on 11 July.", 1),
      need("That met the same-evening deadline.", 0, 1),
    ],
    critical: ["The takedown was only planned or happened late."],
  },
  "3f4559c941841c": {
    required: [
      need("The hooks are for a private practice at the Loom Rooms.", 0),
      need("The public Lantern Yard permission does not cover hanging the works there.", 0, 1),
    ],
    critical: ["Borrowing the hooks clears the mill display."],
  },
  c2d69643ba0f40: {
    required: [
      need("Both works on the list are eligible at the Yard’s public October workshop.", 0, 1, 2),
      need("Display full sheets.", 2),
      need("Credit Sedge beneath each work.", 2),
    ],
    critical: ["The agreement allows cropped or uncredited displays."],
  },
  "7547e06fed4ee5": {
    required: [
      need("The copied list misses the withdrawal of Catkin.", 0, 3),
      need(
        "Only Threadneedle remains eligible for the October public workshop at the Yard.",
        1,
        2,
        3,
      ),
      need("Use the complete sheet.", 2, 3),
      need("Place the Sedge credit beneath it.", 2, 3),
    ],
    critical: ["The list restores permission to hang Catkin."],
  },
  e602d819829567: {
    required: [
      need("Reed Day moved to Reed Hall, outside the standing Lantern Yard permission.", 0, 1),
      need("The one-day request for the bridge is still unconfirmed.", 2),
    ],
    critical: ["The move or the request itself grants display rights at Reed Hall."],
  },
  "66a7fa552a2822": {
    required: [
      need(
        "The bridge is Threadneedle and may hang inside Reed Hall on 12 September only.",
        0,
        1,
        2,
      ),
      need("Use the full sheet.", 2),
      need("Keep the usual Sedge credit.", 2, 3),
      need("The frame must stay indoors even for photographs.", 2),
    ],
    critical: ["The frame may go outside for a photo.", "The loan extends past 12 September."],
  },
  "5435f9d07f4f04": {
    required: [
      need("The 12 September permission cannot be reused next weekend.", 0),
      need("Threadneedle returned to the Lantern Yard rack that evening.", 1),
    ],
    critical: ["Reed Hall retained the bridge or permission for another weekend."],
  },
  "8e204fcbfa3ba5": {
    required: [
      need("Disable the default public archive before sending.", 0, 1),
      need("Limit the October email to paid members with no wider promotion.", 1),
      need("Use one full photograph of Threadneedle.", 1),
      need("Credit Sedge.", 1),
    ],
    critical: ["The default archive is safe.", "The image may be promoted beyond paid members."],
  },
  "3da33be2695e7f": {
    required: [
      need("Rin Vale deals with early solo gate access.", 0),
      need("Rin Ames is the printmaker to ask about artwork permission.", 1, 2),
      need("Ask which part of the setup needs approval."),
    ],
    critical: ["One Rin can clear both access and artwork."],
  },
  ae4a8c618d4879: {
    required: [
      need("Eloy reports an actual send.", 2),
      need("Paid members only and archive off matched the distribution limits.", 1, 2),
      need("The full bridge image was Threadneedle and bore the required Sedge credit.", 0, 1, 2),
    ],
    critical: [
      "The email is still only planned.",
      "An independent check verified delivery or readership.",
    ],
  },
  e920ff8b36751a: {
    required: [
      need("The November date falls outside the wall agreement.", 0, 1),
      need("A soup stand is outside the permitted public print workshops.", 0, 1),
      need("The bridge, Threadneedle, went back to Rin Ames.", 2, 3),
      need("There is no winter loan booked.", 3),
    ],
    critical: [
      "The wall agreement permits the soup stand.",
      "The bridge is still on the loans rack.",
    ],
  },
  "4287a7fbbad33e": {
    required: [need("The photographer of the emailed bridge image is unidentified.")],
    critical: ["Credit for the print identifies who took the photograph."],
  },

  e775eca09fb6dd: {
    required: [
      need("The room booking alone gives no solo gate access before the desk opens.", 0, 1),
      need("Written permission from caretaker Oona Bell is needed.", 1),
    ],
    critical: ["Rin Vale’s booking confirmation is enough to enter early."],
  },
  "66c0a2bc07a96f": {
    required: [
      need("Sacha and Eloy could each unload alone at 08:45 on 11 July.", 0),
      need("Both brass gate fobs were checked back in.", 1),
    ],
    critical: ["Either gate fob is still missing.", "The blue key was one of the two gate fobs."],
  },
  e18ae6917bc27f: {
    required: [
      need("The artist Rin Ames gave practical advice without clearing solo entry.", 0, 1),
      need("Ask Rin Vale, the sole gate authority from September.", 1, 2),
      need("Get written permission naming the person and date.", 2),
    ],
    critical: ["The artist’s advice permits independent gate access."],
  },
  "07ecb57769ce0c": {
    required: [
      need("Rin Vale cleared Eloy alone for one load at 08:45 on Reed Day.", 0, 1),
      need("Use the Lantern Yard delivery gate.", 1),
      need("Collect the grey fob the previous day.", 1),
    ],
    critical: ["The pass covers Sacha too.", "Eloy may make repeated unaccompanied trips."],
  },
  "6ec9d0ef2ebc98": {
    required: [
      need("The pass was for Lantern Yard, which will be locked after the move.", 0, 1),
      need("At Reed Hall the boards must enter through the market arch.", 1, 2),
      need("Wait until 09:00 and go with the porter.", 2),
    ],
    critical: ["Eloy can unload alone at 08:45.", "The grey fob works at the new venue."],
  },
  "90020634691aa5": {
    required: [
      need("Oona’s old badge and offer do not confer solo entry at eight.", 0, 1),
      need("Oona lost gate authority on 1 September.", 1),
      need("Go to the market arch at Reed Hall after the venue change.", 2, 3),
      need("The porter must accompany the delivery from 09:00.", 3),
    ],
    critical: ["Use the old badge to enter alone.", "Report to Lantern Yard for this delivery."],
  },
  a918ad6597ffe0: {
    required: [
      need(
        "Sacha reports that Eloy and the porter got the boards through the arch just after nine.",
        1,
      ),
      need("This complied with Reed Hall’s timing and escort requirements.", 0, 1),
    ],
    critical: ["The boards went in without an escort or before opening."],
  },
  "8e42ef6e440a8e": {
    required: [
      need("Sacha received the October solo pass.", 0, 1),
      need("The current permission covers Sacha at 08:45.", 1),
      need("Eloy must wait for staff.", 1),
    ],
    critical: ["Eloy is authorised to open alone on the tenth."],
  },
  "20bee852d62728": {
    required: [
      need("Sacha held the original pass.", 0),
      need("It now covers Eloy instead for one solo trip with the long case at 08:45.", 1),
      need("Sacha waits for the desk to open at 09:30.", 1),
    ],
    critical: ["Sacha retains solo access.", "The replacement pass covers multiple loads."],
  },
  "280eaee7a8dbcb": {
    required: [
      need("Look for Eloy’s reassigned pass in the red felt wallet behind the bindery till.", 0, 1),
      need("It resembles the tuning fork bag.", 1),
    ],
    critical: ["The tuning fork bag is the actual collection wallet."],
  },
  a3b7ff286a1524: {
    required: [
      need("Eloy’s access covers one solo trip with the long case.", 0),
      need("At the restored Lantern Yard venue the artist still excludes Catkin.", 1, 2),
      need("Threadneedle can be displayed as a full sheet.", 2, 3),
      need("Credit Sedge under it.", 3),
    ],
    critical: ["Gate permission clears both woodcuts for display.", "Catkin may be hung."],
  },
  "251d6440dfbe09": {
    required: [
      need("The available records no longer identify the pass collection point."),
      need("They do not identify the similar bag either."),
    ],
    critical: [
      "A particular hiding place or lookalike is known from the surviving pass information.",
    ],
  },
  "6fed488418db29": {
    required: [
      need("Disregard the late-arriving sheet because it predates the cancellation.", 0, 1),
      need("Only Rin Vale has authority to clear solo access.", 2),
      need("Eloy takes the long case in early.", 1),
      need("Sacha waits for the desk at 09:30.", 1),
    ],
    critical: ["Sacha should open up as the sheet says.", "Oona can still grant solo access."],
  },
  a242f2580ae5df: {
    required: [
      need("The desk report matches the changed pass over the crew sheet.", 0, 1, 2),
      need(
        "Use an observed detail of Eloy’s early entry, such as the 08:40 trip or returned fob.",
        2,
      ),
    ],
    critical: ["Sacha made the early entry.", "The only evidence of the trip is the plan."],
  },
  "194ca63ad0cd40": {
    required: [
      need("A fresh note from Rin Vale cannot repeat the October solo arrangement.", 0, 1),
      need("From November staff must escort every delivery, including market supplies.", 1),
    ],
    critical: ["Written clearance still permits a solo winter delivery."],
  },

  ad58dd73e874b8: {
    required: [
      need("The desk records Sacha collecting a sponsor-paid Osprey ticket.", 0),
      need("Osprey is the through service.", 1),
      need("Keep it out of the club materials pot because fares are excluded.", 2),
    ],
    critical: ["The ticket was only offered.", "Submit the fare as a club expense."],
  },
  "8c33d708f82c5d": {
    required: [
      need("Treasurer Tuya Moss had authority to raise the limit.", 0, 1),
      need("Her written £38 exception covered the July session and preceded purchase.", 2, 3),
      need("Exclude the £5 tea from £50, leaving £45 of materials.", 0, 3),
      need("Deduct the £9 ink credit before applying the limit.", 0, 4),
      need("Claim £36, within the exception.", 2, 3, 4),
    ],
    critical: ["The ceiling itself is payable.", "Tea or the refunded ink amount can be claimed."],
  },
  decde1476244ec: {
    required: [
      need("The club has posted £21 so far.", 0),
      need("£15 of the £36 remains unaccounted for.", 0),
      need("The £9 shop credit went to the card separately from the club payment.", 1),
    ],
    critical: ["The whole £36 has been repaid.", "The merchant credit is another club instalment."],
  },
  "43e6d47493088a": {
    required: [
      need("The £21 and additional £15 club payments total £36.", 0, 1),
      need("Nothing is still outstanding.", 0, 1),
      need("Exclude the separate £9 card refund from club repayments.", 1),
    ],
    critical: [
      "The card credit reduces the £36 due from the club.",
      "The second instalment is still outstanding.",
    ],
  },
  "2c1151c62cb242": {
    required: [
      need("The August roll was for a private practice.", 0, 1),
      need("Only public print workshops qualify, so none of the roll can be claimed.", 0, 1, 2),
    ],
    critical: ["Being below £30 makes the private session eligible."],
  },
  a1e57a17f203aa: {
    required: [
      need("Reed Day moved to Reed Hall.", 0),
      need("The visiting-artist travel bursary follows the event.", 1),
      need("Sacha is crew and ineligible.", 1, 2),
      need("Rin Ames cut the willow.", 3),
      need("Ames qualifies as a listed visiting artist.", 1, 2),
    ],
    critical: ["Crew fares qualify.", "Eligibility establishes that Rin was paid."],
  },
  "05e264dedfdc51": {
    required: [
      need("Elian Brock replaced Tuya as treasurer from September.", 1),
      need(
        "Only the treasurer could raise the cap, so Tuya’s £45 suggestion has no force.",
        0,
        1,
        2,
      ),
      need("Elian retained the standard £30 limit for Reed Day.", 0, 3),
      need("Only £30 of the paper purchase is covered.", 0, 3, 4),
      need("Sacha bears the remaining £12 of the £42 outlay.", 0, 3, 4),
    ],
    critical: [
      "Tuya authorised a higher Reed Day payment.",
      "The unrelated tube return reduces this paper cost.",
    ],
  },
  adaa4299bfb5dd: {
    required: [
      need("Sacha spent £42 on workshop paper.", 0),
      need("The separate £42 credit was a room deposit returned to the club.", 1),
      need("The deposit return does not settle Sacha’s purchase.", 0, 1),
    ],
    critical: ["The matching amounts show a refund for the paper."],
  },
  "26ee7f8053d686": {
    required: [
      need("Tuya described personal taxi practice without authorising open-bench travel.", 0),
      need("The open bench excludes tickets home from the October workshop.", 1, 2),
    ],
    critical: ["Tuya’s comment or form secures travel reimbursement for October."],
  },
  "584e343fb4b912": {
    required: [
      need("Elian Brock is the treasurer empowered to increase the allowance.", 0, 1),
      need("The prior £35 exception for 10 October covers £32 paper with a receipt.", 1, 2),
      need("Fares cannot be charged to the same pot.", 1),
      need("There is no October travel bursary.", 3),
    ],
    critical: ["Tuya can still raise the limit.", "Both outlays are eligible from this fund."],
  },
  "627264ec5037a8": {
    required: [
      need("Eloy’s suggestion fails because refreshments are excluded.", 0, 1),
      need("The £35 exception covers the £32 paper only.", 1, 2, 3),
      need("Sacha bears the full £7 sandwich cost.", 1, 3),
    ],
    critical: ["Unused headroom permits a partial lunch claim."],
  },
  "6d9efe348def76": {
    required: [need("No bank posting date is established for the October paper reimbursement.")],
    critical: ["A purchase, approval or unrelated deposit proves the reimbursement posted."],
  },
  f656e8d94daee9: {
    required: [
      need("The proposed £32 paper order exceeds the £30 limit by £2.", 0, 1),
      need("October’s £35 approval applied only to the 10 October workshop.", 2),
      need("Covering the excess needs fresh written treasurer approval before buying.", 1),
    ],
    critical: [
      "The October increase carries over to winter.",
      "The reserved order has already been paid.",
    ],
  },
  "721025df003c33": {
    required: [
      need("The winter quote is £32 against the ordinary £30 limit.", 0, 1),
      need("Tuya can no longer approve the difference.", 2),
      need("Only current treasurer Elian Brock can raise the limit.", 1, 2),
      need("The increase must be in writing before purchase.", 1),
    ],
    critical: [
      "Tuya’s written go-ahead is sufficient.",
      "Retrospective approval would cover the excess.",
    ],
  },
};
