// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Episode } from "./types.js";

export const expeditions: Episode[] = [
  {
    key: "TIDAL641",
    subject: "Saltwick lantern walk",
    thread: "Saltwick field weekend",
    early:
      "Maya, I drew the lantern walk starting at the old lime kiln. Do we need to avoid the flats on the way back?",
    bridge:
      "From the tide desk at Saltwick. The survey stakes disappear forty minutes before dusk. Walk leaders have copies of the revised tide table.",
    late: "Sacha, print the version starting at the upper signal box. We'll finish inland by the bird hide. Same hand lanterns as last year.",
    distraction:
      "The school geology party will still assemble at the old lime kiln before lunch, returning by coach.",
    question:
      "Where did we intend to start the lantern walk, when do the stakes disappear and where should it start now?",
    before: "the old lime kiln",
    after: "the upper signal box",
    proof: "forty minutes before dusk",
    action: "replace",
  },
  {
    key: "HIDE642",
    subject: "Marsh hide sketch session",
    thread: "Saltwick field weekend",
    early:
      "Can Maya keep the west window for the field sketches if the bird count needs both ends of the hide?",
    bridge:
      "Count rota signed by Z. Winslow. Only the east slit faces the roost. We need a clear view over the reedbed.",
    late: "Maya B. has the west window confirmed until noon. Please take the pencil shavings home this time.",
    distraction:
      "Booking change for the upstairs hide. West window now reserved for tripod trials, sketches moved to the roof.",
    question:
      "Which window did Maya want, why could the counters work around it and what did the final booking retain?",
    before: "the west window",
    after: "west window confirmed",
    proof: "the east slit faces the roost",
    action: "keep",
  },
  {
    key: "WADER643",
    subject: "Ringed plover photograph",
    thread: "Saltwick field weekend",
    early:
      "Elliot reckons our bird has a green band over white. Can you ask the recorder if that identifies the nesting site?",
    bridge:
      "I found the old ringing leaflet in the hide drawer. Both estuaries used that combination. We need the two letters on the flag.",
    late: "Enlargement from Sacha’s negative attached. The leg is sharp but one character is hidden by mud. I can send the other frame after scanning.",
    distraction:
      "A bird at North Wick was identified from the white flag on its right leg. Its code was read through a scope.",
    question:
      "What band colours did Elliot see, what other code identifies the site and why is our reading incomplete?",
    before: "a green band over white",
    after: "one character is hidden by mud",
    proof: "the two letters on the flag",
    action: "investigate",
  },
  {
    key: "RUBY644",
    subject: "Ruby skiff paddle return",
    thread: "Saltwick field weekend",
    early:
      "I borrowed a pair of red paddles from the Ruby skiff for collecting the hide screens. Where should I leave them if the boathouse is shut?",
    bridge:
      "Ruby is the little skiff with the square stern. Her gear goes in the numbered rack under the steps. Please don't leave it in the hull.",
    late: "Evening inventory signed by Finn. Both Ruby paddles checked in, blades washed, no damage. Thank you Sacha.",
    distraction:
      "One red paddle still out on the training canoe. The junior class has it on the canal.",
    question:
      "What did I borrow for the skiff, which rack takes it and what did the inventory confirm?",
    before: "a pair of red paddles",
    after: "Both Ruby paddles checked in",
    proof: "the numbered rack under the steps",
    action: "close",
  },
  {
    key: "WICK645",
    subject: "Field group rail stop",
    thread: "Saltwick field weekend",
    early:
      "Sacha, our group ticket says Saltwick Central. Is that close enough to walk the hide screens to the quay?",
    bridge:
      "Station staff reply. The central lift won't reopen for field weekend and the trolley cannot go on the stairs.",
    late: "Exchange receipt for field party. Destination changed to Saltwick Ferry Halt. The old group barcode has expired. Keep the trolley folded on board.",
    distraction:
      "Central platform reopens for the garden festival, with a temporary ramp at the south end only.",
    question:
      "Which stop was on our first ticket, what stopped us using it and where did the exchange send us?",
    before: "Saltwick Central",
    after: "Saltwick Ferry Halt",
    proof: "the trolley cannot go on the stairs",
    action: "replace",
  },
  {
    key: "REED646",
    subject: "Sound map release",
    thread: "Saltwick field weekend",
    early:
      "I’d like to put the reedbed recordings behind Maya’s sketches online. Does our field pass cover that?",
    bridge:
      "The pass permits personal listening. For publication the warden needs a signed location waiver so nest locations can be removed.",
    late: "The office confirms receipt of the sound files. The line headed permission remains blank on the returned sheet.",
    distraction:
      "The archive released last spring’s cliff recordings under a public licence. The post includes the same gull calls.",
    question:
      "Which audio did I want to publish, what paperwork is required and does the response show permission?",
    before: "the reedbed recordings",
    after: "permission remains blank",
    proof: "a signed location waiver",
    action: "investigate",
  },
  {
    key: "LOFT647",
    subject: "Net loft sleeping spaces",
    thread: "Saltwick field weekend",
    early:
      "Nora saved us two lower bunks in the net loft. Is the rowing club taking over the room on Saturday?",
    bridge:
      "The rowers have hired the drying floor downstairs. The overnight licence only covers the upper room.",
    late: "Saltwick Harbour Trust guest list. Bellamy party retains both lower berths. Bring pillowcases and collect sheets after the lantern walk.",
    distraction:
      "Rowing club circular asks overnight guests in the rigging shed to move their bedding upstairs.",
    question:
      "What had Nora saved, what part did the rowers hire and what sleeping space is still ours?",
    before: "two lower bunks",
    after: "retains both lower berths",
    proof: "the drying floor downstairs",
    action: "keep",
  },
  {
    key: "BELL648",
    subject: "Quay bell volunteer cover",
    thread: "Saltwick field weekend",
    early:
      "I put myself down for the last bell shift. Who can take over if the lantern group gets in after dark?",
    bridge:
      "The quay rota uses a brass tally for each round. A spare key by itself doesn't count as a handover.",
    late: "Jamie here. I signed for your tally at dusk and rang the final round myself. Enjoy the walk.",
    distraction:
      "The ferry captain rang twice when the boat came in. Somebody filmed it from the kiln.",
    question:
      "Which bell duty was mine, what counts as handing it over and did anyone actually do it?",
    before: "the last bell shift",
    after: "rang the final round myself",
    proof: "a brass tally for each round",
    action: "close",
  },
  {
    key: "KELP649",
    subject: "Dune planting day route",
    thread: "Saltwick field weekend",
    early:
      "Volunteer map draft puts us through Gull Cut with the marram bundles. Has the ranger cleared the path?",
    bridge:
      "Surveyors roped the gap off this morning. Two nests inside the turning circle have been marked on the confidential map.",
    late: "New route for the planting trolley goes via the sheep wash. Pick up gloves at the signal box on the way. Please recycle the earlier map.",
    distraction:
      "The ranger opened Gull Cut to a small counting party carrying no equipment, escorted all the way.",
    question:
      "Which route was on the planting map, what did the surveyors discover and which way should we go now?",
    before: "through Gull Cut",
    after: "via the sheep wash",
    proof: "Two nests inside the turning circle",
    action: "replace",
  },
  {
    key: "BASK650",
    subject: "Missing picnic hamper deposit",
    thread: "Saltwick field weekend",
    early:
      "Nora, the field kitchen took a £24 hamper deposit on my card. Did it come back after lunch?",
    bridge:
      "From the kitchen van. We only release the deposit once the blue liner is scanned. The lid has a separate stock tag.",
    late: "Card activity for Saltwick Kitchen. Return of £24 pending merchant processing. No posting date yet.",
    distraction:
      "Saltwick Kitchen card credit £24 posted for a duplicate breakfast order. Receipt lists six porridge bowls.",
    question: "How much did the kitchen take, what releases it and has the hamper refund posted?",
    before: "a £24 hamper deposit",
    after: "pending merchant processing",
    proof: "once the blue liner is scanned",
    action: "investigate",
  },
  {
    key: "DRIFT651",
    subject: "Drift fence tally sheets",
    thread: "Saltwick field weekend",
    early:
      "The warden still needs four handwritten tally sheets before we leave the loft. Did anyone copy the wet one?",
    bridge:
      "Zoe took the carbon copies home. For the salt-stained row use the pencilled total on the reverse, initialled by both counters.",
    late: "Records office receipt for the drift fence survey. All four originals accepted, including the amended row. Filed beside the reedbed map.",
    distraction:
      "Three photocopies of the visitor counts were put in the kitchen folder. A fourth is due next week.",
    question:
      "Which tally sheets did we owe, how was the wet row corrected and what did the records office accept?",
    before: "four handwritten tally sheets",
    after: "All four originals accepted",
    proof: "the pencilled total on the reverse",
    action: "close",
  },
  {
    key: "SHELL652",
    subject: "Shell collection loan",
    thread: "Saltwick field weekend",
    early:
      "Marc offered to lend six casts of fossil shells for the pop-up case. Did the museum ask us for real specimens instead?",
    bridge:
      "Exhibit checklist from Maya. The case has no humidity control. Use teaching replicas except in the sealed drawer.",
    late: "Marc rang back. The six plaster casts are still booked for the pop-up display. He's packed the foam inserts too.",
    distraction:
      "The museum will exhibit a genuine shell collection in its climate-controlled main gallery this winter.",
    question: "What did Marc offer, why does the case matter and which objects are now booked?",
    before: "six casts of fossil shells",
    after: "six plaster casts are still booked",
    proof: "The case has no humidity control",
    action: "keep",
  },
  {
    key: "DORY653",
    subject: "Tide table print order",
    thread: "Saltwick field weekend",
    early:
      "I asked the printer for a hundred pocket cards. Is that enough to cover the lantern group and the volunteer tents?",
    bridge:
      "Counting correction from Nora. The field leaders share a card but each tent needs two copies in case a team splits up.",
    late: "Press ticket approved by Sacha. Run one hundred and forty cards on waterproof stock. Front has the tide chart, back has the sheep wash detour.",
    distraction:
      "One hundred pocket guides to the bird hide were collected from the same print shop this morning.",
    question:
      "How many tide cards did I first ask for, how many per tent and what was the final print run?",
    before: "a hundred pocket cards",
    after: "one hundred and forty cards",
    proof: "each tent needs two copies",
    action: "replace",
  },
  {
    key: "TORCH711",
    subject: "Relay handover marker",
    thread: "Bramblebank relay and cycle club",
    early:
      "Jamie, shall we exchange the baton beside the bronze stag on the second leg? I can chalk a line after the morning ride.",
    bridge:
      "Miles tested the radios on the route. The bus shelter by the statue creates a blind spot for the timekeepers.",
    late: "Marshal amendment for leg two only. New exchange under the striped awning opposite the bakery. The finish is unchanged.",
    distraction:
      "Junior relay first leg ends beside the bronze stag. Collect your family pass at the bus shelter.",
    question:
      "Where was our second exchange planned, why did the timekeepers object and where is it now?",
    before: "beside the bronze stag",
    after: "under the striped awning",
    proof: "a blind spot for the timekeepers",
    action: "replace",
  },
  {
    key: "SPOKE712",
    subject: "Tandem repair workshop",
    thread: "Bramblebank relay and cycle club",
    early:
      "I left a tandem rear wheel with the club mechanic. Does the hub need replacing before the family ride?",
    bridge:
      "Mechanic’s bench note. Bearings smooth after cleaning. Replaced three spokes on the drive side and checked rim tension.",
    late: "Sacha here. Wheel fitted and road tested with Jamie on the back. No click on either climb. I crossed the repair off the list.",
    distraction:
      "The workshop ordered a new hub for a second tandem with a cracked flange. It won't arrive before the ride.",
    question:
      "What did I leave at the workshop, what was replaced and did the repaired part make it back onto our bike?",
    before: "a tandem rear wheel",
    after: "Wheel fitted and road tested",
    proof: "three spokes on the drive side",
    action: "close",
  },
  {
    key: "BIB713",
    subject: "Team points appeal",
    thread: "Bramblebank relay and cycle club",
    early:
      "Results sheet shows a missing split for Jamie between the bakery and the cricket pitch. Can the league restore our team points?",
    bridge:
      "Timing contractor traced the chip to the spare bib issued in pen three. The outgoing marshal signed the swap.",
    late: "League secretary reply. Evidence added to the appeal folder, panel decision still outstanding. Standings will refresh after review.",
    distraction:
      "Jamie was awarded a point in the winter hill league after a faulty reader at the pitch. The league published the amended table.",
    question:
      "Whose split was missing at Bramblebank, where did the timer find the chip and are the points reinstated?",
    before: "a missing split for Jamie",
    after: "panel decision still outstanding",
    proof: "the spare bib issued in pen three",
    action: "investigate",
  },
  {
    key: "RACK714",
    subject: "Cycle van loading order",
    thread: "Bramblebank relay and cycle club",
    early:
      "Miles listed the tandem first in the club van. Do the junior bikes have to go in ahead of us?",
    bridge:
      "Van trial photographs. That long frame clears the roof only when the centre rail is empty. The short bikes clip on afterwards.",
    late: "Same sheet for Sunday please. Tandem loads before the juniors. Put the Saltwick trolley in the footwell if it fits.",
    distraction:
      "The shuttle trailer has a low rear lip, so the juniors load first on the return from North Spur.",
    question: "What order did we plan and retain for the van and what clearance issue settled it?",
    before: "the tandem first",
    after: "Tandem loads before the juniors",
    proof: "when the centre rail is empty",
    action: "keep",
  },
  {
    key: "LOOP715",
    subject: "Beginners pace group",
    thread: "Bramblebank relay and cycle club",
    early:
      "Jamie, I offered to lead the steady five kilometre group at the open evening. Are there enough new starters to split it?",
    bridge:
      "Sign-in desk update. Eleven walkers chose the short route, including three people who brought poles. Nora is already guiding the five.",
    late: "Final rota from Miles. Sacha leads the two kilometre walk. Meet at the chalk arrows by the awning, no pacing watch needed.",
    distraction:
      "Open evening last term had Sacha down for five kilometres with half a dozen experienced runners.",
    question:
      "Which group did I volunteer for, how many chose the shorter route and which group am I actually leading?",
    before: "the steady five kilometre group",
    after: "the two kilometre walk",
    proof: "Eleven walkers chose the short route",
    action: "replace",
  },
  {
    key: "LAMP716",
    subject: "Wheel light compliance",
    thread: "Bramblebank relay and cycle club",
    early:
      "We have amber spoke lights from the lantern weekend. Can I put them on the tandem for the indoor parade?",
    bridge:
      "Parade terms version B. The organiser requires a continuous light setting during the slow lap so the camera crew can focus.",
    late: "Maya tried one on the back wheel. Only the flashing mode worked with the batteries we had. She's asked the maker about the switch.",
    distraction:
      "The outdoor parade organiser approves flashing amber bands on bags for the approach to the park.",
    question:
      "Which lights did we want to reuse, what mode is required and what did Maya manage to test?",
    before: "amber spoke lights",
    after: "Only the flashing mode worked",
    proof: "a continuous light setting",
    action: "investigate",
  },
  {
    key: "FLASK717",
    subject: "Volunteer water invoice",
    thread: "Bramblebank relay and cycle club",
    early:
      "The café counted nine insulated jugs for the relay. Can we settle once Miles confirms how many actually came out?",
    bridge:
      "Control tent log signed at noon. Two jugs stayed sealed on the shelf. Staff took those straight back into stock.",
    late: "Café payment receipt. Seven refills at £4 each, £28 paid in full by the club. Invoice balance zero.",
    distraction:
      "Nine jugs of tea at £4 went out to a cycling class the following morning. Payment due next week.",
    question:
      "How many jugs were on the estimate, why was the count reduced and what did the club settle?",
    before: "nine insulated jugs",
    after: "£28 paid in full",
    proof: "Two jugs stayed sealed",
    action: "close",
  },
  {
    key: "MILE718",
    subject: "Autumn distance marker",
    thread: "Bramblebank relay and cycle club",
    early:
      "My map puts mile three by the orchard. Did the path resurfacing shift the measured course?",
    bridge:
      "Survey note from the lead rider. The replacement surface follows the original row of boundary stones. The calibration wheel matched the old sheet.",
    late: "Course certificate renewed. Orchard marker stays in place for the autumn series. New paint on the path, same distance.",
    distraction:
      "The apple farm fun run moved its third marker to the footbridge after a change of sponsor.",
    question:
      "Where was our marker, which alignment was checked and did the resurfacing change the certified position?",
    before: "mile three by the orchard",
    after: "Orchard marker stays in place",
    proof: "the original row of boundary stones",
    action: "keep",
  },
  {
    key: "BOLT719",
    subject: "Borrowed toolkit custodian",
    thread: "Bramblebank relay and cycle club",
    early:
      "I made Elliot the toolkit holder for rides that start by the bakery. Does his new darkroom shift clash?",
    bridge:
      "Elliot’s message. The club gave me every Saturday morning in the print room. Happy to do the other days instead.",
    late: "Sacha, I signed the Saturday box out to Leila for weekend starts. Elliot still has the spare tyre levers at home. Miles",
    distraction:
      "The photo club has Elliot’s name against a box of precision screwdrivers for enlarger maintenance.",
    question:
      "Who was the original bike toolkit holder, what commitment intervened and who has Saturday custody now?",
    before: "Elliot the toolkit holder",
    after: "Leila for weekend starts",
    proof: "every Saturday morning in the print room",
    action: "replace",
  },
  {
    key: "GRIT720",
    subject: "Canal gravel detour",
    thread: "Bramblebank relay and cycle club",
    early:
      "Draft circuit shows a towpath crossing at Mill Bend. Is the repaired bridge wide enough to take the tandem and trailer?",
    bridge:
      "Diagram from the hire shop. At the outside of the wheel nuts the trailer spans 91 centimetres. We can't fold it with the screen case inside.",
    late: "Bridge clerk sent a picture with no measurement between the posts. Jamie has a tape and will stop there on his way home.",
    distraction:
      "Mill Bend road bridge has a two metre cycle lane marked in green, one street up from the canal.",
    question:
      "Where did we intend to cross, how much width does our trailer take and what still prevents us confirming access?",
    before: "a towpath crossing at Mill Bend",
    after: "no measurement between the posts",
    proof: "the trailer spans 91 centimetres",
    action: "investigate",
  },
  {
    key: "FLAG721",
    subject: "Finish gantry fabric",
    thread: "Bramblebank relay and cycle club",
    early:
      "Sacha, can you return the violet finish banner to the makers after the appeal photos are done?",
    bridge:
      "Fabric workshop note. We need the stitched edge with the pocket intact to compare the wind damage. Leave the ties in the bag.",
    late: "Collection ticket signed by the maker. Violet banner received complete and credited to the club’s loan record. The storage tube stays with Miles.",
    distraction:
      "Blue start banner is still hanging in the gym. Makers asked for it before the next course survey.",
    question:
      "Which finish item did I owe, which feature mattered to the maker and is its return recorded?",
    before: "the violet finish banner",
    after: "Violet banner received complete",
    proof: "the stitched edge with the pocket",
    action: "close",
  },
  {
    key: "CLOCK722",
    subject: "Track stopwatch calibration",
    thread: "Bramblebank relay and cycle club",
    early:
      "We proposed a five second starting delay on the accessible trial lap. Will the track display pick that up automatically?",
    bridge:
      "Controller manual, relay page. The display starts when the gate sensor breaks contact, even if the manual watch is paused.",
    late: "Trial log from Jamie. We switched to a rolling start without delay for the accessible lap. Both watches matched the board.",
    distraction:
      "The sprint heats still have a five second gap between the ready call and the gun.",
    question:
      "What was our proposed delay, what triggers the display and which start did we use instead?",
    before: "a five second starting delay",
    after: "a rolling start without delay",
    proof: "the gate sensor breaks contact",
    action: "replace",
  },
  {
    key: "CLUB723",
    subject: "Sunday kit cupboard access",
    thread: "Bramblebank relay and cycle club",
    early:
      "Nora gave me a Sunday key to cupboard C. Does the new lock mean I'll need to collect a fob at the track office?",
    bridge:
      "Facilities update. Only the outside door changed. The duty marshal will admit all volunteers at seven.",
    late: "I tried it after the relay. My old key still opens C. Left the empty water jugs on the shelf below. Sacha",
    distraction: "Cupboard D now opens by staff fob only. Keep the electronic timing kit in there.",
    question:
      "Which key was issued to me, what changed in the building and did the key still work?",
    before: "a Sunday key to cupboard C",
    after: "My old key still opens C",
    proof: "Only the outside door changed",
    action: "keep",
  },
  {
    key: "PEAR741",
    subject: "Orchard supper venue",
    thread: "Bellamy orchard gathering",
    early:
      "Ines pencilled in the pear terrace for our big family supper outside Lyon. Can we get the long table up there without taking it apart?",
    bridge:
      "Marc measured after lunch. The gate is narrower than the tabletop even without the hinges. Folding legs won't make any difference.",
    late: "Celine booked the old pressing room for supper. Same chairs, bring a jumper. Maya can hang her sketches on the empty wall.",
    distraction:
      "The terrace will host the breakfast table for four on the day after the gathering. The small table is already there.",
    question:
      "Which supper venue did Ines suggest, what obstructed the table and where did Celine book?",
    before: "the pear terrace",
    after: "the old pressing room",
    proof: "The gate is narrower than the tabletop",
    action: "replace",
  },
  {
    key: "JAR742",
    subject: "Aunt Solange’s quince jars",
    thread: "Bellamy orchard gathering",
    early:
      "Aunt Solange asked me to bring back eight square jars after the club cake sale. Did anyone take the box off the train?",
    bridge:
      "Voice message from Maya. I gave the crate with blue string to Marc at the platform while you were collecting the tandem.",
    late: "Merci Sacha, all eight are on my shelf. I've set aside a jar of the new quince jelly for the journey home. Solange",
    distraction:
      "Marc counted only six round jars in the green crate and called the bake stall to look for the others.",
    question: "What was I returning, who took the marked crate and did Solange get everything?",
    before: "eight square jars",
    after: "all eight are on my shelf",
    proof: "the crate with blue string to Marc",
    action: "close",
  },
  {
    key: "HEAR743",
    subject: "Grandfather’s harvest interview",
    thread: "Bellamy orchard gathering",
    early:
      "I'm cutting a recording of Grandad singing into the family orchard film. Did he ever say we could screen it at the photo club too?",
    bridge:
      "Ines found the permissions envelope. His initials sit alongside family viewing only. The club night is open to guests.",
    late: "Celine left a voicemail asking him. No reply about public playback as of the last edit. I've exported a version with the sound muted.",
    distraction:
      "The village choir gave unrestricted screening rights for its own performance of the same song.",
    question: "What recording was proposed, what use was agreed and is club playback cleared?",
    before: "a recording of Grandad singing",
    after: "No reply about public playback",
    proof: "family viewing only",
    action: "investigate",
  },
  {
    key: "TABLE744",
    subject: "Cousins’ game night",
    thread: "Bellamy orchard gathering",
    early:
      "Priya lent us the French edition of Orchard Keys. Should I exchange it for the English box before the cousins arrive?",
    bridge:
      "Ines has played both. The English copy leaves out the illustrated scoring cards that the younger cousins know by sight.",
    late: "Packing note from Sacha. French box stays in the bag, plus my handwritten English rules inside the lid. Room for a few preserves too.",
    distraction:
      "Priya is swapping her club's English Orchard Keys set for a newer printing at the library.",
    question:
      "Which edition did we borrow, what difference mattered to the cousins and what did I pack?",
    before: "the French edition of Orchard Keys",
    after: "French box stays in the bag",
    proof: "the illustrated scoring cards",
    action: "keep",
  },
  {
    key: "PRESS745",
    subject: "Cider press repair estimate",
    thread: "Bellamy orchard gathering",
    early:
      "Uncle Luc thinks the wooden screw has split. Can we approve the carpenter's estimate before the orchard open day?",
    bridge:
      "A note tucked under the press. The estimate covers the oak crossbar alone. The screw has a different order number.",
    late: "Carpenter rang after inspection. Price for the screw still to follow. No work authorised on that part. Marc took a photo of the stamp.",
    distraction:
      "Luc approved a quote for the separate apple crusher screw at his allotment. Work starts on Friday.",
    question:
      "What damage did Luc suspect, which part was actually quoted and what price do we still need?",
    before: "the wooden screw has split",
    after: "Price for the screw still to follow",
    proof: "the oak crossbar alone",
    action: "investigate",
  },
  {
    key: "FIG746",
    subject: "Family recipe translation",
    thread: "Bellamy orchard gathering",
    early:
      "Celine’s scan says two cups of dried figs. Is this the version to print for the family supper cards?",
    bridge:
      "Aunt Solange remembers the little enamel measure. Her cup held 90 millilitres. Our kitchen cups are much bigger.",
    late: "Corrected typescript for Maya. Print 180 ml of loosely packed figs and leave the rest of Celine's recipe as written.",
    distraction:
      "The preserve stall's double batch uses two large measuring cups of figs. That recipe goes on the shop labels.",
    question:
      "What was in the scan, how big was Solange’s cup and what did the final family card specify?",
    before: "two cups of dried figs",
    after: "180 ml of loosely packed figs",
    proof: "Her cup held 90 millilitres",
    action: "replace",
  },
  {
    key: "CRATE747",
    subject: "Family slide collection",
    thread: "Bellamy orchard gathering",
    early:
      "I signed for three yellow slide trays to scan at Elliot’s print room. Have we sent the originals back to Ines?",
    bridge:
      "Scanning register. The duplicate frames are marked a small purple dot on the mount. Leave those in place for the family index.",
    late: "Parcel opened in Lyon. Three trays back with Ines, dots intact. She sent a photo of the box beside the quince jelly.",
    distraction:
      "The print room is missing a yellow tray of empty mounts donated by a school. It was never sent abroad.",
    question:
      "How many trays did I borrow, what marked the duplicate frames and who has the originals now?",
    before: "three yellow slide trays",
    after: "Three trays back with Ines",
    proof: "a small purple dot on the mount",
    action: "close",
  },
  {
    key: "LINEN748",
    subject: "Long table cloth",
    thread: "Bellamy orchard gathering",
    early:
      "Maya saved the cream linen cloth from our housewarming for the pressing room. Is it long enough with both leaves in?",
    bridge:
      "Ines tested it over a paper pattern. There will be a handspan left at each end once the centre seam is lined up.",
    late: "Celine agrees we should use the cream linen as planned. She's bringing clips for the corners and a spare for the serving table.",
    distraction:
      "The breakfast on the terrace needs a smaller striped cloth. Leave the large cream one indoors.",
    question:
      "Which cloth did Maya choose, how much overhang did Ines measure and did that choice stand?",
    before: "the cream linen cloth",
    after: "use the cream linen as planned",
    proof: "a handspan left at each end",
    action: "keep",
  },
  {
    key: "CASK749",
    subject: "Orchard tour language",
    thread: "Bellamy orchard gathering",
    early:
      "I offered to translate the whole tour into English. Would that help Maya's cousins who are coming on the morning train?",
    bridge:
      "Luc checked the timings on his rehearsal. Repeating every stop would mean missing the last shuttle to lunch.",
    late: "Tour sheet approved. Sacha gives an English introduction at the gate and hands out bilingual maps. Luc leads the walk in French.",
    distraction:
      "The orchard museum added a full English audio tour for self-guided visits on weekdays.",
    question:
      "What had I offered to translate, what was the timing conflict and which speaking role remains?",
    before: "the whole tour into English",
    after: "an English introduction at the gate",
    proof: "missing the last shuttle to lunch",
    action: "replace",
  },
  {
    key: "GRAFT750",
    subject: "Heritage pear label",
    thread: "Bellamy orchard gathering",
    early:
      "Marc calls the old tree beside the wash house Belle de Verre. Can we put that name on the family tree map?",
    bridge:
      "The nursery register records two cultivars grafted on one trunk. The pencilled arrow points to the eastern branch only.",
    late: "Celine's close-up shows a label, but the branch junction is out of frame. Ines is waiting for a wider shot before printing.",
    distraction:
      "Belle de Verre won a prize at the village hall for a pear grown in the school garden.",
    question:
      "Which name did Marc suggest, why might it cover only part of the tree and what is missing from the photo?",
    before: "Belle de Verre",
    after: "the branch junction is out of frame",
    proof: "two cultivars grafted on one trunk",
    action: "investigate",
  },
  {
    key: "TIN751",
    subject: "Cousin’s biscuit tin",
    thread: "Bellamy orchard gathering",
    early:
      "Cousin Aline left a blue enamel tin with me after game night. Can anyone take it to her before we head for the coast?",
    bridge:
      "Ines collected it while I was packing. Aline runs the Thursday stall at the arcade, just past the cookery bookshop.",
    late: "Aline sent a photo from her stall. Tin returned with the recipe cards inside. She had been looking for those all week.",
    distraction:
      "Another blue tin was handed in at the bookshop. This one contains knitting needles and has no lid.",
    question: "What did Aline leave, where could Ines find her and what came back inside the tin?",
    before: "a blue enamel tin",
    after: "Tin returned with the recipe cards inside",
    proof: "the Thursday stall at the arcade",
    action: "close",
  },
  {
    key: "SEED752",
    subject: "Seed swap pledge",
    thread: "Bellamy orchard gathering",
    early:
      "I promised Marc four packets of runner beans for the family seed swap. Does the new limit cut that down?",
    bridge:
      "Organiser’s note. The two-packet rule covers imported seed from outside the district. These were saved in the pressing room garden.",
    late: "Marc, I've counted ours into envelopes. All four local packets are going on your stall, just as we agreed. Sacha",
    distraction:
      "Four packets of mail-order runner beans were put aside for next year because the import limit applied.",
    question:
      "What did I promise, what is subject to the limit and how many packets are still going?",
    before: "four packets of runner beans",
    after: "All four local packets are going",
    proof: "imported seed from outside the district",
    action: "keep",
  },
  {
    key: "PLATE753",
    subject: "Portrait display credit",
    thread: "Bellamy orchard gathering",
    early:
      "The first orchard poster credited the harvest portrait to Elliot. Is that his picture or just his scan of our family print?",
    bridge:
      "The negative sleeve turned up in the press cupboard. On the back it says photographed by Aunt Solange, with Elliot's scan date in a different hand.",
    late: "Maya sent the revised proof. Under the portrait it now reads Solange Bellamy, digitised by Elliot Rowan. The typography matches the recipe cards.",
    distraction:
      "Elliot took the colour portrait of the whole family by the press last weekend and kept the negative.",
    question:
      "Whose name was first on the poster, what did the sleeve say and how are the roles now credited?",
    before: "the harvest portrait to Elliot",
    after: "Solange Bellamy, digitised by Elliot Rowan",
    proof: "photographed by Aunt Solange",
    action: "replace",
  },
  {
    key: "PINE761",
    subject: "Coach connection at Pinecross",
    thread: "Orchard coast rail circuit",
    early:
      "The printout sends us to bay seven for the coach beyond Pinecross. Is that still right with the station roof works?",
    bridge:
      "Station steward’s chalkboard. Scaffolding blocks the luggage doors on the original side of the forecourt. All through luggage goes via the park.",
    late: "Dispatch text for Sacha and Maya. Your coach will pick up at the park gate by the fountain. Leave the station through the covered arcade.",
    distraction: "Local buses for Pinecross village still use bay seven, with hand luggage only.",
    question:
      "Where was our coach pickup, what did the works block and where are we meant to board?",
    before: "bay seven",
    after: "the park gate by the fountain",
    proof: "Scaffolding blocks the luggage doors",
    action: "replace",
  },
  {
    key: "BERTH762",
    subject: "Night train compartment",
    thread: "Orchard coast rail circuit",
    early:
      "Maya, I ticked a private twin sleeper on the request form. Have they given us a cabin together yet?",
    bridge:
      "The night desk says a carriage and berth number for each traveller should appear below the fare when space is assigned.",
    late: "Receipt for two paid fares attached. Berth fields are still blank in both passenger rows. I'll check after the next allocation.",
    distraction:
      "Single cabin assigned to Ines on the earlier night service from Lyon. Coach six, lower bunk.",
    question:
      "What compartment did we request, how can we tell if it was assigned and what does our paid receipt show?",
    before: "a private twin sleeper",
    after: "Berth fields are still blank",
    proof: "a carriage and berth number for each traveller",
    action: "investigate",
  },
  {
    key: "PANN763",
    subject: "Folding pannier allowance",
    thread: "Orchard coast rail circuit",
    early:
      "I measured two folded panniers as one bag on the outward train. Does the coast operator count them differently?",
    bridge:
      "Harriet from the cycle desk. Paired bags qualify together if one strap encloses both handles. Your photo shows the right fastening.",
    late: "Baggage tag printed for Bellamy. One item accepted for the pair, with the loose buckle tucked away. Same allowance for the return.",
    distraction:
      "Unstrapped panniers count separately on the luggage shuttle. Extra labels available by the fountain.",
    question:
      "How had I counted the panniers, what fastening mattered and how many items did the desk accept?",
    before: "two folded panniers as one bag",
    after: "One item accepted for the pair",
    proof: "one strap encloses both handles",
    action: "keep",
  },
  {
    key: "JETTY764",
    subject: "Ferry crossing attendance",
    thread: "Orchard coast rail circuit",
    early:
      "We hold two foot passenger tickets from Glass Quay to the dunes. Did we actually make the sailing after the coach delay?",
    bridge:
      "Harbour desk recorded a delayed departure because the ramp motor needed resetting. Boarding stayed open for another twenty minutes.",
    late: "Maya to Celine. We both got off at Dune Pier with the cases and had soup at the shelter. The tide was already turning.",
    distraction:
      "Two cyclists missed the same crossing after waiting at the vehicle gate. Their tickets were moved to tomorrow.",
    question:
      "What did we book, why was boarding extended and where did Maya confirm we had arrived?",
    before: "two foot passenger tickets",
    after: "We both got off at Dune Pier",
    proof: "the ramp motor needed resetting",
    action: "close",
  },
  {
    key: "CAPE765",
    subject: "Signal cape baggage claim",
    thread: "Orchard coast rail circuit",
    early:
      "My receipt lists a grey roll bag checked through to Signal Cape. Has it been located since inspection at the quay?",
    bridge:
      "Harriet looked up the handwritten addendum. Ours carries a triangular sail repair patch underneath, almost invisible when it's standing up.",
    late: "Lost property photo arrived. It shows a grey bag with the base cropped out. I asked for a second picture before paying for collection.",
    distraction:
      "A grey roll bag with an orange stripe was claimed by a surf instructor at Signal Cape this morning.",
    question:
      "Which bag did I check, how can we identify it and does the lost property photo settle the match?",
    before: "a grey roll bag",
    after: "with the base cropped out",
    proof: "a triangular sail repair patch",
    action: "investigate",
  },
  {
    key: "PIER766",
    subject: "Coastal day ticket boundary",
    thread: "Orchard coast rail circuit",
    early:
      "My route sketch has our rail pass ending at Driftwood Road. Is the short branch down to the pier included in the day price?",
    bridge:
      "The ticket desk found a small-print exception for journeys continuing from the overnight service. Our stamped pass is in that category.",
    late: "Conductor endorsed both tickets. Travel through to Jetty End included without supplement. Keep the sleeper stub clipped to each pass.",
    distraction:
      "Ordinary weekend rovers terminate at Driftwood Road and require a supplement for Jetty End.",
    question:
      "Where did I think the pass ended, which exception applied and what was the endorsed destination?",
    before: "at Driftwood Road",
    after: "Travel through to Jetty End included",
    proof: "journeys continuing from the overnight service",
    action: "replace",
  },
  {
    key: "SURF767",
    subject: "Hire locker balance",
    thread: "Orchard coast rail circuit",
    early:
      "I paid a €15 key deposit at the sea pool. Can you check whether the return went back to the family card?",
    bridge:
      "Till slip under the locker lid. Locker 18 uses a separate terminal from board hire. Refund receipt number ends in 604.",
    late: "Family card statement in euros. €15 credit posted from Sea Pool Lockers, receipt ending 604. Balance updated the following morning.",
    distraction:
      "Board hire authorisation for €15 expired unused. The pending row has disappeared from the family card.",
    question:
      "What deposit did we pay, why check a separate terminal and has the actual refund posted?",
    before: "a €15 key deposit",
    after: "€15 credit posted",
    proof: "Locker 18 uses a separate terminal",
    action: "close",
  },
  {
    key: "PACK768",
    subject: "Walking pack collection",
    thread: "Orchard coast rail circuit",
    early:
      "Harriet offered storage until six for our walking packs while we ride the branch train. Does the early shop closure affect collection?",
    bridge:
      "The left luggage slips say the café counter holds the claims book when the shop closes. Ring the small brass bell by the cakes.",
    late: "Text from Harriet. Six o’clock collection is fine for the Bellamy pair. Bring both cardboard tags. The evening staff know your names.",
    distraction:
      "All bicycle hires must come back before the shop shuts at four. Staff at the café cannot inspect frames.",
    question:
      "What pickup time did we arrange, who handles claims after closing and is our time still good?",
    before: "storage until six",
    after: "Six o’clock collection is fine",
    proof: "the café counter holds the claims book",
    action: "keep",
  },
  {
    key: "MAP769",
    subject: "Coastal navigation sheets",
    thread: "Orchard coast rail circuit",
    early:
      "Maya clipped the blue northern sheet to the handlebar pouch. Does it show the old lime railway all the way to the inn?",
    bridge:
      "Route notes from Leila. The path crosses the grid boundary at Chalk Pots just as the railway track disappears into grass.",
    late: "Packing list ticked. Southern sheet in the pouch instead, with the northern approach photographed on Maya's phone. No second paper map needed.",
    distraction:
      "The blue northern sheet has a full inset of the railway museum but only a partial view of the track.",
    question:
      "Which paper map was in the pouch, where does the route cross the grid and which one replaced it?",
    before: "the blue northern sheet",
    after: "Southern sheet in the pouch",
    proof: "the grid boundary at Chalk Pots",
    action: "replace",
  },
  {
    key: "NEST770",
    subject: "Cliff shelter opening",
    thread: "Orchard coast rail circuit",
    early:
      "Elliot heard the cliff shelter opens at dawn. Can I leave the tripod there while I walk round to the sea pool?",
    bridge:
      "Local access board. Morning opening during nesting season depends on the warden clearing the ledge on the previous evening patrol.",
    late: "Message from the patrol. Rain ended our round by the lighthouse. Ledge inspection deferred until we get enough light to return.",
    distraction:
      "The lifeguards unlocked the sea pool shelter at dawn for a swimming lesson, with a rack for dry bags.",
    question:
      "What opening did Elliot expect, whose clearance matters and has the necessary check happened?",
    before: "the cliff shelter opens at dawn",
    after: "Ledge inspection deferred",
    proof: "the warden clearing the ledge",
    action: "investigate",
  },
  {
    key: "INN771",
    subject: "Courtyard room access",
    thread: "Orchard coast rail circuit",
    early:
      "We reserved the ground floor courtyard room near the old railway. Will the building work move us up the spiral stairs?",
    bridge:
      "Housekeeper note on the booking. The repairs stop at the archway. The short passage from reception will stay clear all week.",
    late: "Arrival envelope for Sacha and Maya. Courtyard room retained on ground level. Your key also opens the gate beside the map cabinet.",
    distraction:
      "The courtyard suite in the neighbouring guesthouse has been relocated upstairs while scaffolding is removed.",
    question: "What room had we reserved, where do repairs stop and what room did the inn retain?",
    before: "the ground floor courtyard room",
    after: "Courtyard room retained on ground level",
    proof: "The repairs stop at the archway",
    action: "keep",
  },
  {
    key: "CASE772",
    subject: "Return of map cabinet key",
    thread: "Orchard coast rail circuit",
    early:
      "I found a little key on a cork float in the pouch after we left the inn. Do I still need to send it back?",
    bridge:
      "Reception reply. The brass one on cork belongs to the railway map cabinet. The bedroom key was scanned at checkout, thank you.",
    late: "Parcel desk update. The innkeeper signed for the envelope and tested the key in the cabinet. She has closed the loss ticket.",
    distraction:
      "A guest posted a brass room key back to the neighbouring guesthouse. Reception hasn't matched it to a room yet.",
    question:
      "What did I find, which lock was it for and what did the innkeeper do when it arrived?",
    before: "a little key on a cork float",
    after: "tested the key in the cabinet",
    proof: "the railway map cabinet",
    action: "close",
  },
  {
    key: "BELL773",
    subject: "Return bike reservation",
    thread: "Orchard coast rail circuit",
    early:
      "My confirmation shows two solo bike hooks on the last train home. Can we use both together for the club tandem?",
    bridge:
      "Cycle office diagram. The central partition is fixed and the hooks face opposite directions. Neither row is long enough for that frame.",
    late: "Replacement travel docket. Tandem space on the earlier train confirmed in the guard’s van. Both old hook bookings released. Maya has the passenger tickets.",
    distraction:
      "Leila booked two hooks on the last service for her pair of solo bikes after the club returned its reservation.",
    question:
      "Which bike spaces did we have, why wouldn't they fit the tandem and what did the cycle office issue instead?",
    before: "two solo bike hooks",
    after: "Tandem space on the earlier train",
    proof: "the hooks face opposite directions",
    action: "replace",
  },
];
