// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Episode } from "./types.js";

export const household: Episode[] = [
  {
    key: "WEIR412",
    subject: "Courtyard rain tank overflow",
    thread: "Courtyard water",
    early:
      "Can I still order the diverter? The sketch in my notebook shows the pipe beside our kitchen window feeding the tank. Maya says check with the caretaker first.",
    bridge:
      "Site walk, Fictional Gardens. Green chalk means a roof outlet shared by all eight flats. Red marks a private waste line. The chalk came off in the rain so I took a photo.",
    late: "Sacha, the kitchen one was red! Use the green outlet behind the cycle racks on the revised plan. I'll bring the bracket to the next work party. — Nora",
    distraction:
      "The caretaker approved the kitchen window planter and its little drip tray this morning.",
    question: "Where should we connect the rain tank now and whose outlet is it?",
    before: "the pipe beside our kitchen window",
    after: "the green outlet behind the cycle racks",
    proof: "a roof outlet shared by all eight flats",
    action: "replace",
  },
  {
    key: "LILY208",
    subject: "Pump key rota",
    thread: "Courtyard water",
    early:
      "Should I put my name on the sheet again? I'm down for the first Sunday each month to take the pump key out of the tool cupboard.",
    bridge:
      "Priya here. The amendment we voted through is for the seed library only. The pump sheet is the one printed on waterproof paper.",
    late: "Found your old initials, Sacha. First Sundays are still yours. Keep the key until the evening check, even if the tank's empty.",
    distraction:
      "Sunday swap agreed. Priya will open the seed drawers on the first Sunday and Sacha on the third.",
    question: "What recurring pump shift do I have, and why didn't the swap alter it?",
    before: "the first Sunday each month",
    after: "First Sundays are still yours",
    proof: "for the seed library only",
    action: "keep",
  },
  {
    key: "SLAT731",
    subject: "Screen beside the cycle racks",
    thread: "Courtyard water",
    early:
      "The rain tank looks fine but the screen leans into the bicycle bay. Can someone get a straight edge on it before we sign off the work?",
    bridge:
      "Snag list entry from the caretaker. The panel label is cedar C, nearest the green outlet. The other two are meant to lean away from the lane.",
    late: "Just tested it with the cargo bike loaded. Panel reset and clearance signed off on the sheet in the pump cupboard. Thank you!",
    distraction: "I put a new hinge on cedar A. The wheelie bin lid opens all the way now.",
    question: "Which panel was blocking the bicycles and is the clearance check finished?",
    before: "screen leans into the bicycle bay",
    after: "Panel reset and clearance signed off",
    proof: "cedar C, nearest the green outlet",
    action: "close",
  },
  {
    key: "LOAM614",
    subject: "Whose mint in the planters",
    thread: "Courtyard water",
    early:
      "Maya's pencilled our flat's mint on the watering sketch. Did anyone check who planted it? I was hoping to cut a bunch for game night.",
    bridge:
      "Daniel left the split terracotta pot as a marker. Everything inside it is for the children's scent trail. Our own herbs are in a window box upstairs.",
    late: "The pot's gone since they moved the pump. I can see two patches of mint and neither patch has a label. I'll leave them alone till Daniel replies.",
    distraction:
      "Daniel says help yourself to the big pot of lemon balm by the gate. He has another four trays.",
    question:
      "Can I count on courtyard mint for game night and what arrangement makes that uncertain?",
    before: "our flat's mint",
    after: "neither patch has a label",
    proof: "for the children's scent trail",
    action: "investigate",
  },
  {
    key: "DIAL613",
    subject: "Meter cupboard humidity logger",
    thread: "Flat eight repairs",
    early:
      "The little logger gives a reading every ten minutes. Shall I buy the same model for the bathroom or has this one been missing samples?",
    bridge:
      "From the manufacturer's export guide. With the small clock symbol lit, every sixth sample goes into the file. The display refresh isn't the archive interval.",
    late: "Looked at my photos of the cupboard. Clock symbol lit in every shot. I'll graph this download at one saved reading an hour.",
    distraction:
      "The borrowed bathroom unit wrote six rows each hour on default settings. Its case looks identical.",
    question: "What time resolution should I use for the cupboard graph and what explains it?",
    before: "a reading every ten minutes",
    after: "one saved reading an hour",
    proof: "every sixth sample goes into the file",
    action: "replace",
  },
  {
    key: "FILM293",
    subject: "Window film colour check",
    thread: "Flat eight repairs",
    early:
      "Could you keep the trimming? Maya wants clear UV film for the room where she checks exhibition proofs. We haven't approved the sample yet.",
    bridge:
      "Maya's colour card test. The smoky swatch shifts the pale blue ink towards grey. The transparent one matches the control print by the window.",
    late: "Please keep the order as drawn. Transparent film confirmed for the proofing room. The smoky sheet can go back with the courier.",
    distraction:
      "Approved the smoke finish for both cabinet doors at the exhibition. Thanks for sending that little blue sample!",
    question: "Which film did Maya settle on for the flat and what decided it?",
    before: "clear UV film",
    after: "Transparent film confirmed",
    proof: "the pale blue ink towards grey",
    action: "keep",
  },
  {
    key: "HOOK529",
    subject: "Survey of the picture rail",
    thread: "Flat eight repairs",
    early:
      "I found a loose brass hook above the dining table while taking down the blue prints. Can the fitter come back before the game group meets?",
    bridge:
      "Snag ticket from the fitter. The fault is in the rail fixing behind the hook. Changing the brass alone won't close this ticket.",
    late: "We took the whole strip down, secured the fixing and tested it. Maya signed the repair slip and hung her botanical prints back up.",
    distraction:
      "Spare brass hooks have been posted. No installation visit is included in your order.",
    question: "What needed fixing on the dining room rail, and who accepted the finished work?",
    before: "loose brass hook",
    after: "signed the repair slip",
    proof: "the rail fixing behind the hook",
    action: "close",
  },
  {
    key: "MOTH882",
    subject: "Fabric sample storage",
    thread: "Flat eight repairs",
    early:
      "Can I send the green cloth back to Maya's studio this week? The whole roll is in the quarantine box after we saw holes near the selvedge.",
    bridge:
      "Studio inventory note. The artist owns the last two metres and wants the damaged end photographed before anything is cut or returned.",
    late: "Got the close-ups, thanks. Still waiting for the artist's release. Hold onto the end piece and the wrapper for now.",
    distraction:
      "The costume team has cleared its green felt for return. It was packed separately with the masks.",
    question: "What is keeping the cloth here and who has a claim on it?",
    before: "in the quarantine box",
    after: "Still waiting for the artist's release",
    proof: "The artist owns the last two metres",
    action: "investigate",
  },
  {
    key: "BELL437",
    subject: "Accessible door chime loan",
    thread: "Flat eight repairs",
    early:
      "Can the residents' group lend us a plug-in flashing chime while Maya has her noise-cancelling headphones on in the print room?",
    bridge:
      "The box labelled B came from the theatre. It only talks to the stage manager's transmitter. Box A was tested with our front door button.",
    late: "Sacha collected the battery unit from box A tonight. Loan runs until the last print is mounted. I'll leave the charger with the caretaker.",
    distraction:
      "The theatre's visiting designer collected box B for the dress rehearsal at lunchtime.",
    question: "Which chime did we borrow for the flat and why couldn't we use the theatre one?",
    before: "plug-in flashing chime",
    after: "the battery unit from box A",
    proof: "It only talks to the stage manager's transmitter",
    action: "replace",
  },
  {
    key: "SEAM935",
    subject: "Insulation around the loft hatch",
    thread: "Flat eight repairs",
    early:
      "Is it worth pushing the landlord again? There's a strip of daylight round the hatch above the bookcase and the room feels draughty.",
    bridge:
      "Inspection note. The opening over the shelves gives access to the communal aerial junction. The lease puts maintenance of this hatch with building management.",
    late: "Building manager here. Our carpenter replaced the strip and Maya checked it after sunset. No gap visible, ticket closed.",
    distraction:
      "Your request for draught proofing on the private cupboard door has been declined by the landlord.",
    question:
      "Who had responsibility for the hatch above our books, and did they complete the work?",
    before: "a strip of daylight round the hatch",
    after: "No gap visible, ticket closed",
    proof: "the communal aerial junction",
    action: "close",
  },
  {
    key: "GLAZE64",
    subject: "Clay trap service money",
    thread: "Studio accounts",
    early:
      "Maya, do I pay this from the household pot? I've been treating the £84 trap service as a flat expense because the bill came to our address.",
    bridge:
      "I checked the serial etched under the sink. It matches the wheel room at the shared studio. The supplier put my home down as the mailing address. — Maya",
    late: "Please charge £84 to the studio maintenance float. I've initialled the docket and left it in the tin by the glaze tests.",
    distraction:
      "I paid £84 from our joint account for the kitchen sink callout. The plumber left a spare plug.",
    question:
      "Where does the clay trap service belong in our budget, and which location did the serial identify?",
    before: "£84 trap service as a flat expense",
    after: "charge £84 to the studio maintenance float",
    proof: "the wheel room at the shared studio",
    action: "replace",
  },
  {
    key: "KILN271",
    subject: "Heatwork deposit refund",
    thread: "Studio accounts",
    early:
      "My statement still shows £36 refund pending for the cancelled test firing. Should I chase the studio or the payment desk?",
    bridge:
      "Found the booking slip. The desk used the card ending 4042 at the spring open day. The kiln bookings app couldn't accept payments that afternoon.",
    late: "Lantern Current posting confirmation. £36 credit posted from the heatwork desk against the original test firing. Pending authorisation removed.",
    distraction:
      "A £36 debit posted at the clay counter for a box of porcelain. Maya collected it with a bag of kiln wash.",
    question: "Has the test firing refund actually landed, and which card was used?",
    before: "£36 refund pending",
    after: "£36 credit posted",
    proof: "the card ending 4042",
    action: "close",
  },
  {
    key: "FIRE763",
    subject: "Shelf fee for shared firing",
    thread: "Studio accounts",
    early:
      "My envelope says one third of the shelf fee. Are we changing that now that Nora's made extra cups? I can bring coins to the glaze swap.",
    bridge:
      "Nora's cups are on the other shelf. The share sheet uses the footprint before firing, because the stoneware shrinks more than the terracotta.",
    late: "Same split for us, please. Our share remains a third. The extra cups are on the theatre workshop's account. — Maya",
    distraction:
      "The community kiln changed its class discount to half price for cups and bowls made by beginners.",
    question: "What share of the firing fee is ours and how is it calculated?",
    before: "one third of the shelf fee",
    after: "Our share remains a third",
    proof: "the footprint before firing",
    action: "keep",
  },
  {
    key: "PENCE587",
    subject: "Pottery stall cash discrepancy",
    thread: "Studio accounts",
    early:
      "Counted twice after the glaze swap. The till is £12 short. Did we put anything through on the little blue reader after the power cut?",
    bridge:
      "Reader export. A £12 jug sale at closing has a receipt number but no settlement batch. I put the duplicate paper slip inside the lid.",
    late: "The stall organiser hasn't got the acquirer file yet. Leave £12 in suspense until we see that file. The slip is a sale record only.",
    distraction:
      "Someone left £12 in the studio honesty box for a pack of tiles. It's in a labelled envelope.",
    question:
      "What is unresolved in the stall accounts and what is missing from the reader record?",
    before: "The till is £12 short",
    after: "Leave £12 in suspense",
    proof: "a receipt number but no settlement batch",
    action: "investigate",
  },
  {
    key: "WICK094",
    subject: "Drinks urn bond",
    thread: "Residents' supper",
    early:
      "Does anybody have the bond stub? Our supper ledger still has £25 out against the urn and the caretaker wants to balance petty cash.",
    bridge:
      "The borrower named on the green stub is the courtyard supper committee. I took it over on my bike but didn't put my own cash down. — Sacha",
    late: "Cash book, signed and counted. £25 bond returned in cash when Daniel brought back the dry urn. Green stub punched.",
    distraction:
      "Tea club took a £25 bond for the blue urn yesterday. The club still has the cash.",
    question: "Who was the borrower of record for supper and has the urn bond come back?",
    before: "£25 out against the urn",
    after: "£25 bond returned in cash",
    proof: "the courtyard supper committee",
    action: "close",
  },
  {
    key: "MALT841",
    subject: "Mushroom pie quantities",
    thread: "Residents' supper",
    early:
      "Sacha's shopping list for the common room says three deep pies. Are we cooking for both sittings in the same oven again?",
    bridge:
      "From Priya's seating plan. Eight volunteers eat before the doors open. Put their pie on the servery and count the seated guests separately.",
    late: "Oven test worked with two shelves. Make four deep pies in two batches, please. I'll collect a spare tin from the theatre.",
    distraction:
      "The menu proof still says three kinds of pie. The printer needs the allergen sheet before noon.",
    question: "How many pies should I make now, in how many batches, and who eats early?",
    before: "three deep pies",
    after: "four deep pies in two batches",
    proof: "Eight volunteers eat before the doors open",
    action: "replace",
  },
  {
    key: "RIND067",
    subject: "Ingredient cards for the pie table",
    thread: "Residents' supper",
    early:
      "Can someone make sure we've got large print ingredient cards before we lay out the pies? Last year it was impossible to read them under those lamps.",
    bridge:
      "Maya measured the holders. They fit A5 landscape with the fold at the top. I'll leave one by the studio printer so the next person can try it.",
    late: "Just saw the sample under the actual lamps. Stay with the enlarged lettering. We still need one card per tray, even where the filling repeats. — Nora",
    distraction:
      "The small upright cards are fine for assigning seats. No need for the larger size at the welcome desk.",
    question: "What did the lighting test settle for the ingredient cards, and which format fits?",
    before: "large print ingredient cards",
    after: "Stay with the enlarged lettering",
    proof: "A5 landscape",
    action: "keep",
  },
  {
    key: "TARE182",
    subject: "Borrowed kitchen scales",
    thread: "Residents' supper",
    early:
      "I left Priya's kitchen scales under the serving bench. Did anybody see them when the last pie tins were collected?",
    bridge:
      "Look under the battery cover for a little orange meeple sticker. There were two white scales that night and I took the plain pair to the club. — Daniel",
    late: "Priya just texted a photo from her kitchen. Her scales are home. They'd travelled inside the empty urn carton.",
    distraction:
      "A white scale without stickers is still on the lost property shelf under the stage.",
    question: "How could we tell Priya's scales apart, and are they still missing?",
    before: "Priya's kitchen scales under the serving bench",
    after: "Her scales are home",
    proof: "a little orange meeple sticker",
    action: "close",
  },
  {
    key: "LACE389",
    subject: "Quiet supper shift",
    thread: "Residents' supper",
    early:
      "Could I stay on washing up after the second sitting? I can get home from work by then and I like catching up in the kitchen. — Sacha",
    bridge:
      "The caretaker handed over new rules for the common room. The kitchen shutters come down at nine even when the hall stays open for games.",
    late: "Revised rota attached. Sacha now has first sitting dishes at eight. Daniel and I will pack the late crockery into crates. — Nora",
    distraction:
      "Priya's game group needs two volunteers for washing up after the late session in the theatre.",
    question: "Which washing-up shift is mine now and what building rule caused the move?",
    before: "washing up after the second sitting",
    after: "first sitting dishes at eight",
    proof: "The kitchen shutters come down at nine",
    action: "replace",
  },
  {
    key: "SPROUT27",
    subject: "Spore print display permission",
    thread: "Residents' supper",
    early:
      "Elliot gave us a provisional yes for displaying the spore prints. Could we use the same photos in the supper booklet and on the residents' site?",
    bridge:
      "Elliot here. The little mushroom silhouettes were drawn by the junior nature group. I own the photos of the glass slides only.",
    late: "I've approved the framed photos on the wall. Reproduction rights still need checking with the group leader before anything goes to press.",
    distraction:
      "The gardeners are happy for us to put their photos of the rain tank on the open day website.",
    question: "Can we print the spore photographs in the booklet and who supplied the drawings?",
    before: "a provisional yes for displaying the spore prints",
    after: "Reproduction rights still need checking",
    proof: "the junior nature group",
    action: "investigate",
  },
  {
    key: "BOLT518",
    subject: "Cycle light club purchase",
    thread: "Cycle workshop",
    early:
      "Is the rechargeable light on the club's inventory? I wrote £48 personal spending in my budget when I tapped my card at the pop-up repair stand.",
    bridge:
      "Workshop chair's minutes. The light has asset tag TW14 and stays on the evening loan bike. Sacha agreed to pay at the stand because the club card was away.",
    late: "Treasurer's reconciliation. Payment to Sacha has posted. Code that debit as £48 recoverable club costs with the matching reimbursement. No personal kit supplied.",
    distraction:
      "My helmet lamp cost £48 at the station shop. The batteries were included and I kept the box.",
    question: "How should I classify the light purchase, and what identifies it as club equipment?",
    before: "£48 personal spending",
    after: "£48 recoverable club costs",
    proof: "asset tag TW14",
    action: "replace",
  },
  {
    key: "SPOKE81",
    subject: "Workshop truing stand fund",
    thread: "Cycle workshop",
    early:
      "Can I move £110 from my own repair savings to Lantern Current now? I want to be ready for the stand supplier without blurring our books.",
    bridge:
      "Transfer memo. Both ends are in my name. The workshop order needs a separate vote before anybody can place it. Keep the envelope labelled tools.",
    late: "Matched the withdrawal to the incoming £110. Still an internal transfer on the household sheet. Nothing paid out to the supplier yet.",
    distraction:
      "The club shows a £110 payment to the shop for brake pads. It came directly from club funds.",
    question:
      "What did moving my repair savings represent, and what had to happen before buying the stand?",
    before: "£110 from my own repair savings",
    after: "Still an internal transfer",
    proof: "The workshop order needs a separate vote",
    action: "keep",
  },
  {
    key: "CHAIN560",
    subject: "Coin box for repair cables",
    thread: "Cycle workshop",
    early:
      "Anyone know why two cable kits have no payment mark? I can ask at the sign-in desk if the library sheet travelled with the tools.",
    bridge:
      "Workshop note. Each member can take one free kit for a supervised repair. The serials are logged by the volunteer standing at the bench.",
    late: "The sign-in book has both names, but the bench log is missing a page. I can't tell which kits were supervised. Leave the till sheet open.",
    distraction:
      "All the kits sold at the school fair had a receipt number and a plastic carry pouch.",
    question:
      "Should we treat the two unmarked kits as missing payments, and what exception matters?",
    before: "two cable kits have no payment mark",
    after: "the bench log is missing a page",
    proof: "one free kit for a supervised repair",
    action: "investigate",
  },
  {
    key: "HUB304",
    subject: "USD reserve for vintage wheel parts",
    thread: "Cycle workshop",
    early:
      "I found a hub from the same maker in the States. Should I hold USD 95 for the hub in my old checking account until they measure the axle?",
    bridge:
      "Workshop measurements sheet. Our loan bike has a 126 mm rear spacing. Supplier's photo only shows the hub shell and half the ruler.",
    late: "The seller measured again and sent a drawing. Too wide, so I've released the entire dollar reserve in my budget. No order placed and no bank movement.",
    distraction:
      "The touring tandem fund paid USD 95 for a matching front wheel. It's already in transit.",
    question: "What dimension mattered for our loan bike and what became of the dollar earmark?",
    before: "USD 95 for the hub",
    after: "released the entire dollar reserve",
    proof: "a 126 mm rear spacing",
    action: "close",
  },
  {
    key: "PURL672",
    subject: "Knitted saddle covers proceeds",
    thread: "Cycle workshop",
    early:
      "Could I hand all the cover donations to the bike club when we meet? Maya left the tin by the spore print frames.",
    bridge:
      "The crochet circle supplied the yarn under a small grant. Their agreement says the first £18 goes to the library van. Split the remainder evenly between the two groups.",
    late: "Count witnessed by Priya. £62 total. I delivered the envelopes with £22 to the bike club and £40 to the van. Receipts inside the tin.",
    distraction:
      "The knitted hat stall gave the full £62 to the cycling group after the rain cancelled the parade.",
    question:
      "How did the saddle cover donations split in the end and which grant condition explains it?",
    before: "all the cover donations to the bike club",
    after: "£22 to the bike club and £40 to the van",
    proof: "the first £18 goes to the library van",
    action: "replace",
  },
  {
    key: "MILE735",
    subject: "Loan bike distance counter",
    thread: "Cycle workshop",
    early:
      "I've pencilled in a service at 500 kilometres for the yellow loan bike. Is the handlebar counter set to kilometres now?",
    bridge:
      "Workshop manual insert. The computer on the yellow bike records miles after a battery change. There's a tiny MI on the bottom row in Sacha's photo.",
    late: "Please keep the 500 km service interval. I stuck a conversion card next to the loan sheet rather than reset the counter and lose the history.",
    distraction:
      "The blue loan bike has a new counter calibrated in kilometres. Its first check is due at 500 miles under the previous owner's plan.",
    question: "What is the yellow bike's service threshold and what unit is its counter using?",
    before: "a service at 500 kilometres",
    after: "the 500 km service interval",
    proof: "records miles after a battery change",
    action: "keep",
  },
  {
    key: "DRUM129",
    subject: "Hearing diary after rehearsals",
    thread: "Health notes",
    early:
      "What did I hear after the theatre rehearsal? I wrote a buzz in my left ear in the dark on the bus and now I can't tell which side I meant.",
    bridge:
      "Maya checked the voice memo I made before we boarded. I say the side facing the percussion stand. The seating diagram puts the stand on my right.",
    late: "Diary correction for the appointment. Buzz on the right after rehearsal. No entry for the following morning. Keep the original slip in the folder with the diagram.",
    distraction:
      "Daniel sat on the other side of the drummer and wrote down a buzz on his left too.",
    question:
      "What side should my hearing diary say for the rehearsal, and what did the recording actually say?",
    before: "a buzz in my left ear",
    after: "Buzz on the right after rehearsal",
    proof: "the side facing the percussion stand",
    action: "replace",
  },
  {
    key: "DAWN678",
    subject: "Missing nights in the sleep export",
    thread: "Health notes",
    early:
      "Can we use the seven nights after the supper to compare sleep with the rehearsal week? My wall calendar shows no other evening shifts.",
    bridge:
      "Device service receipt. I left the watch for a new strap on Monday and got it Wednesday. Two nights without the watch went in my paper notebook.",
    late: "The export now has five rows and no times for the two missing nights. I didn't write bedtimes in the notebook either, just whether I felt rested.",
    distraction:
      "Maya's watch recorded all seven nights. Her export is in the adjacent folder with the same week number.",
    question:
      "How complete is my post-supper sleep record and why are the remaining nights unavailable?",
    before: "seven nights after the supper",
    after: "no times for the two missing nights",
    proof: "Two nights without the watch",
    action: "investigate",
  },
  {
    key: "STEP440",
    subject: "Double counted walk to the theatre",
    thread: "Health notes",
    early:
      "The walk account has two walks of 2.4 km before rehearsal. Did I go home between them? I only remember getting a programme on the way in.",
    bridge:
      "The phone and wrist tracks start within six seconds of each other and end together at the stage door. Both show the same detour past the clay shop.",
    late: "I've archived the duplicate import. My activity log now counts one 2.4 km walk to rehearsal. The original tracks are in separate folders for the appointment.",
    distraction:
      "I walked the same distance on the way back with Nora. The street lights went out near the clay shop.",
    question: "How many outbound walks belong in the activity log and what was the time evidence?",
    before: "two walks of 2.4 km",
    after: "one 2.4 km walk to rehearsal",
    proof: "start within six seconds of each other",
    action: "replace",
  },
  {
    key: "FERN810",
    subject: "Grip diary for the print roller",
    thread: "Health notes",
    early:
      "Should I bring my grip notes to the review? I've got a stiff thumb after rolling ink in the margin of Maya's proof sheet.",
    bridge:
      "I checked the timelapse. The printing took three short runs with long breaks while the paper dried. The estimate of two straight hours was the whole booking.",
    late: "Reception confirmed my envelope arrived. Grip notes filed with the review paperwork. I haven't had the review itself yet. — Sacha",
    distraction:
      "Maya says her thumb felt fine on the day she demonstrated the press at the exhibition.",
    question: "What printing pattern should the reviewer see and has my diary reached them?",
    before: "a stiff thumb after rolling ink",
    after: "Grip notes filed with the review paperwork",
    proof: "three short runs with long breaks",
    action: "close",
  },
  {
    key: "LENS617",
    subject: "Reading glasses collection",
    thread: "Health notes",
    early:
      "Are we still using the Saturday collection desk for my spare glasses? The optician's voicemail cut out after the word Saturday.",
    bridge:
      "Collection information on the back of the order. Bring the original frame ticket if the second pair is going home with someone else.",
    late: "Sacha, your lenses made it in time. Saturday pickup is unchanged. The bench at the back closes early but the desk stays open all day.",
    distraction:
      "Your photography club has switched lens collections to Wednesday evenings. Please bring your club card.",
    question:
      "When can my spare spectacles be collected, and what does someone collecting for me need?",
    before: "the Saturday collection desk",
    after: "Saturday pickup is unchanged",
    proof: "Bring the original frame ticket",
    action: "keep",
  },
  {
    key: "NOTE743",
    subject: "Clinic correspondence format",
    thread: "Health notes",
    early:
      "Can I keep paper copies of appointment letters? The web portal started sending alerts when I changed my telephone number.",
    bridge:
      "Administrative reply. Your alert setting applies to new test documents only. We keep the postal preference under correspondence, separate from portal notifications.",
    late: "Printed confirmation enclosed. Appointments will continue by post. Let us know if you move again so the envelopes go to the right place.",
    distraction:
      "Maya has chosen electronic appointment letters for herself. The change applies immediately to her profile.",
    question: "How will I get appointment letters and what did the new alerts apply to?",
    before: "paper copies of appointment letters",
    after: "Appointments will continue by post",
    proof: "new test documents only",
    action: "keep",
  },
  {
    key: "COVE513",
    subject: "Unverified pool lengths",
    thread: "Health notes",
    early:
      "Could the swim watch be right about forty lengths in the smaller pool? We did a lot of stops for the underwater camera test.",
    bridge:
      "Pool hire sheet. The small pool was divided across the middle for lessons. Only the far side was available to photographers and their swimmers.",
    late: "Elliot lost the first half of the contact sheet when the film jammed. Total distance still uncertain. I left the distance field blank in my training book.",
    distraction:
      "The main pool coach counted forty lengths for the lane closest to reception. That lane was open all afternoon.",
    question:
      "Can I establish my swim distance from the watch, and what was unusual about the pool setup?",
    before: "forty lengths in the smaller pool",
    after: "Total distance still uncertain",
    proof: "divided across the middle for lessons",
    action: "investigate",
  },
  {
    key: "MICA248",
    subject: "Weekend care for a borrowed tortoise",
    thread: "Animal care",
    early:
      "Can Sacha still cover both days of Pepper's weekend care? Nora's going to the small theatre festival and Daniel may have to work. — Priya",
    bridge:
      "Nora's laminated sheet. Pepper stays in the heated room at Nora's while I'm away. I left the instructions with the spare key in the blue pouch.",
    late: "Daniel's Sunday shift has gone. Sacha covers Saturday only and Daniel will take over after breakfast the next morning. Please put the pouch back on its hook.",
    distraction:
      "The tortoise on the school poster is called Piper. Her weekend handler will collect her after assembly on Friday.",
    question: "Which day am I responsible for Pepper now and where am I expected to go?",
    before: "both days of Pepper's weekend care",
    after: "Sacha covers Saturday only",
    proof: "in the heated room at Nora's",
    action: "replace",
  },
  {
    key: "SHELL91",
    subject: "Returning the spare enclosure sensor",
    thread: "Animal care",
    early:
      "I brought home the spare temperature sensor in my photography bag by mistake. Shall I give it to Daniel at the next bike workshop?",
    bridge:
      "Daniel sent a close-up. The spare is the one with a crescent scratched beside the switch. The other is a light meter Elliot lent me for the darkroom.",
    late: "Handed the crescent unit to Nora during the pump check. Sensor returned and ticked off in Pepper's blue book. Daniel knows. — Sacha",
    distraction:
      "Elliot is still looking for the light meter I borrowed. He thinks I put it in the film case.",
    question: "How did I identify Pepper's spare instrument, and do I still need to return it?",
    before: "the spare temperature sensor",
    after: "Sensor returned and ticked off",
    proof: "a crescent scratched beside the switch",
    action: "close",
  },
  {
    key: "CLAW805",
    subject: "Cat flap log for downstairs",
    thread: "Animal care",
    early:
      "The neighbour's away. Can we work out whether Fig came home last night? The little app says entry at 23:10 and shows a green tick.",
    bridge:
      "Read the diagnostics page with the caretaker. The reader was in training mode during the evening test, so all the test tags logged as Fig.",
    late: "The hall camera was pointed at a delivery box until morning. No independent sighting overnight. The neighbour is checking with the person who stayed downstairs.",
    distraction:
      "Our other neighbour sent a video of Fig sitting on the stairs at 23:10 last Friday. It's a lovely clear shot.",
    question:
      "Do we know Fig came home on the night in question, and what affects the reliability of the log?",
    before: "entry at 23:10",
    after: "No independent sighting overnight",
    proof: "The reader was in training mode",
    action: "investigate",
  },
  {
    key: "TAIL026",
    subject: "Neighbour's cat care key",
    thread: "Animal care",
    early:
      "Do I keep the green key until the neighbour returns? I offered to drop it with Priya if rehearsals ran late. — Maya",
    bridge:
      "The handwritten tag says front entrance only. The inner door opens with a different key which is already with the overnight visitor.",
    late: "Please hold on to the green key for my return, Maya. Priya has enough to carry on the bike and the visitor will be in all day.",
    distraction:
      "The caretaker put the green pump cupboard key back on the public hook after Sunday's rota.",
    question: "Who is keeping the cat care key and which door can it actually open?",
    before: "the green key until the neighbour returns",
    after: "hold on to the green key for my return",
    proof: "front entrance only",
    action: "keep",
  },
  {
    key: "POND372",
    subject: "Pond camera recording agreement",
    thread: "Animal care",
    early:
      "Is it all right to leave overnight video enabled on our little wildlife camera? I'd like to see whether the hedgehog uses the ramp by the tank.",
    bridge:
      "The lake group sent a sketch showing a neighbouring window reflected in the pond. Reflections count under the courtyard camera agreement too.",
    late: "I've taken the memory card out and switched to a simple beam counter with no images. I'll read the number on my pump shift. — Sacha",
    distraction:
      "The wildlife centre keeps its trail camera recording every night. That enclosure backs onto a blank fence.",
    question: "What is monitoring the pond ramp now and what prompted the change?",
    before: "overnight video enabled",
    after: "a simple beam counter with no images",
    proof: "a neighbouring window reflected in the pond",
    action: "replace",
  },
  {
    key: "WING469",
    subject: "Missing pigeon ring report",
    thread: "Animal care",
    early:
      "Did we ever send the incomplete ring number to the bird group? Elliot thinks the last letter in the contact print is a B.",
    bridge:
      "The group archivist found our other photo. The mark is a scratch across the metal. The printed code ends with a numeral just before it.",
    late: "Acknowledgement from the bird group. Corrected sighting accepted under the shorter code. No need to chase a second photo.",
    distraction:
      "Ring number ending in B logged for a pigeon on the roof of the exhibition hall. Photo provided by the stage crew.",
    question:
      "What was the apparent last letter on our bird photo, and has the report been accepted?",
    before: "the incomplete ring number",
    after: "Corrected sighting accepted",
    proof: "The mark is a scratch across the metal",
    action: "close",
  },
  {
    key: "DICE981",
    subject: "Missing blue die from the lending shelf",
    thread: "Games library",
    early:
      "Priya, can you check your coat pockets? There's one blue die missing from the map game we played while the supper pies were baking.",
    bridge:
      "I photographed the setup. That die belongs to the rivers expansion which the club lends in a separate cloth bag. The base box has red dice. — Elliot",
    late: "Found it behind the tea tin and put it with the river tiles. Bag checked back into the library under my initials. — Priya",
    distraction:
      "I found a blue die with stars and put it in the astronomy game. The moon tokens were already there.",
    question: "Which set needed the missing die and has it gone back into circulation?",
    before: "one blue die missing",
    after: "Bag checked back into the library",
    proof: "the rivers expansion",
    action: "close",
  },
  {
    key: "MAP329",
    subject: "Voting rights for game purchases",
    thread: "Games library",
    early:
      "Should I send our choices to Priya separately? I'd understood we got one ballot per household when we joined the borrowing scheme.",
    bridge:
      "The secretary looked up our form. Sacha has a playing membership and Maya holds a separate designer membership. Both carry a vote on acquisitions.",
    late: "Correction to my last mail. The box is open for one vote per individual member. Two ballots are waiting for you at the games desk. — Priya",
    distraction:
      "The courtyard committee gives each household one ballot on pump repairs, even where both tenants attend.",
    question: "How many acquisition votes do we get now, and what membership does Maya hold?",
    before: "one ballot per household",
    after: "one vote per individual member",
    proof: "Maya holds a separate designer membership",
    action: "replace",
  },
  {
    key: "RUNE205",
    subject: "Large symbol edition of the map game",
    thread: "Games library",
    early:
      "Has our request for the high contrast edition gone in yet? I want to make sure we have a readable copy for the community room.",
    bridge:
      "Ordering note. Look for a silver triangle on the spine. The catalogues reuse the same illustration for the standard and large symbol boxes.",
    late: "I've kept the high contrast version on our order. Supplier hasn't dispatched it. Please check the spine when it comes. — Priya",
    distraction:
      "The ordinary map set is available for next day delivery. It has a silver river running through the cover art.",
    question: "What edition are we still waiting for, and how will we recognise it on arrival?",
    before: "the high contrast edition",
    after: "the high contrast version on our order",
    proof: "a silver triangle on the spine",
    action: "keep",
  },
  {
    key: "SCORE256",
    subject: "Board game league standings",
    thread: "Games library",
    early:
      "Can you make sense of the league results? The provisional sheet gives Sacha a win against Daniel in the river tournament.",
    bridge:
      "Our adjudicator marked the game paused for a faulty timer. The organisers need signatures from both players before a result can stand.",
    late: "I signed mine but Daniel's away with the theatre. The result is still provisional. Leave the trophy plate blank till we meet again.",
    distraction:
      "Sacha beat Daniel in the final practice round. I posted that photo to the club page with a trophy emoji.",
    question: "Does my league result count yet and why was play interrupted?",
    before: "a win against Daniel",
    after: "The result is still provisional",
    proof: "paused for a faulty timer",
    action: "investigate",
  },
  {
    key: "STACK932",
    subject: "Accessibility volunteers for library van",
    thread: "Games library",
    early:
      "Am I still meant to pack all the games in shallow crates? The library van lift struggled with our tall stack last month. — Sacha",
    bridge:
      "Driver's load chart. The lift has room for two crates side by side. The upper shelf takes the cards, which the driver can reach from inside.",
    late: "Keep the shallow crates for every game. I'll drop the empty ones at the clay studio while I pick up its donation envelope. — Daniel",
    distraction:
      "The theatre van can carry tall crates if they have straps. All the stage masks will go in one stack.",
    question:
      "What packing rule stayed in place for the games, and how wide is the lift in crates?",
    before: "all the games in shallow crates",
    after: "the shallow crates for every game",
    proof: "two crates side by side",
    action: "keep",
  },
  {
    key: "RAIL846",
    subject: "Box of prints on the stair landing",
    thread: "Building archive",
    early:
      "I listed Maya Reeves as an unknown lender on the stairwell archive card. Can someone check the old exhibition register before the labels go to print?",
    bridge:
      "An old note in the negative sleeve says Maya signed Reeves before our wedding. Same hand as on our flat inventory and the new studio lease. — Sacha",
    late: "Checked with Maya in person. Credit Maya Bellamy as the lender on the display label and keep the earlier signature on file.",
    distraction:
      "The frame supplier on our invoice is Reeves Display Works. They lent a sample stand for the exhibition.",
    question:
      "Who should get the lender credit for the stairwell prints, and why did the earlier name differ?",
    before: "Maya Reeves as an unknown lender",
    after: "Credit Maya Bellamy as the lender",
    proof: "Maya signed Reeves before our wedding",
    action: "replace",
  },
  {
    key: "DESK736",
    subject: "Address on the courtyard archive forms",
    thread: "Building archive",
    early:
      "Was the first of March really when we started living at Fictional Gardens? The archive volunteer copied it from our 2023 lease onto the resident interview form.",
    bridge:
      "Found my decorating diary. We had keys for painting in March while sleeping at Example Street. The movers crossed out the April provisional date on their card.",
    late: "Maya and I checked the first-night photo and signed the amendment. We moved in on 22 April 2023. The old rent ran to the end of that month.",
    distraction:
      "The decorator began working at the new flat on 15 April 2023. The paint tins and two folding chairs were already there.",
    question:
      "When did we actually start living at our current flat, and what were the March keys for?",
    before: "the first of March",
    after: "We moved in on 22 April 2023",
    proof: "We had keys for painting in March",
    action: "replace",
  },
  {
    key: "BEAM492",
    subject: "Loan of a slide viewer",
    thread: "Building archive",
    early:
      "Has anyone heard from Elliot about borrowing his slide viewer for the residents' interviews? I need a way to show the courtyard before the bike racks.",
    bridge:
      "Equipment note. The archive's larger slides need a wide gate adaptor. Elliot's box has one loose under the mains lead. The theatre viewer takes the narrow format only.",
    late: "Viewer arrived with the lead but I can't see the loose part. Waiting for Elliot to check his shelf. We haven't tested the big slides. — Maya",
    distraction:
      "The theatre viewer has been plugged in and all the small costume slides showed beautifully.",
    question: "Are we ready to show the archive slides, and what extra part do we need?",
    before: "borrowing his slide viewer",
    after: "Waiting for Elliot to check his shelf",
    proof: "a wide gate adaptor",
    action: "investigate",
  },
  {
    key: "SLEEVE62",
    subject: "Copyright slip for stairwell photographs",
    thread: "Building archive",
    early:
      "Maya, can I take down the sticky note saying awaiting permission from photographer? We have a loan form in the box and no other paperwork.",
    bridge:
      "The photographer circled the clause for display inside the residents' hall only. The signed permission is tucked into the sleeve behind the black and white print.",
    late: "I logged the signed sheet and cleared the indoor display hold. Keep the images out of the website gallery when you photograph the opening. — Nora",
    distraction:
      "The plant drawings are available for the public website. The artist supplied web versions late last night.",
    question:
      "What restriction did the photographer specify, and is the residents' display cleared?",
    before: "awaiting permission from photographer",
    after: "cleared the indoor display hold",
    proof: "display inside the residents' hall only",
    action: "close",
  },
  {
    key: "ECHO387",
    subject: "Oral history transcript edits",
    thread: "Building archive",
    early:
      "The interviewee asked for initials in the printed transcript. Do we still need to change the captions now that the family came to the opening?",
    bridge:
      "Permission form in Priya's folder. Their public appearance was as guests of the library van team. The interview consent has a separate box for print attribution.",
    late: "Please continue to use initials in print. I'm happy to speak about the van in person and would like to keep the printed piece as agreed.",
    distraction:
      "The library van volunteers all gave full names for the mural painted on its side. Photos are welcome.",
    question:
      "How should the interviewee be named in print, and in what capacity did they attend the opening?",
    before: "initials in the printed transcript",
    after: "continue to use initials in print",
    proof: "as guests of the library van team",
    action: "keep",
  },
  {
    key: "HEATH653",
    subject: "Community seed order exchange rate",
    thread: "Family travel pot",
    early:
      "Can we settle Nora's seed catalogue order from the euro pot? My estimate is EUR 42 before postage. They're sending the packets with our family parcel.",
    bridge:
      "Parcel note from my sister. The shop waived the shipping fee because she picked everything up in person. The seed swap paid for its own envelopes.",
    late: "The till slip includes a small discount. Please use EUR 38 as the reimbursement amount. Nora can settle with the household pot when she brings the pump key back.",
    distraction:
      "My sister spent EUR 42 on the train home. She kept that ticket with the seed order in the same parcel.",
    question: "What amount should Nora repay us for the seeds and why is there no shipping charge?",
    before: "EUR 42 before postage",
    after: "EUR 38 as the reimbursement amount",
    proof: "The shop waived the shipping fee",
    action: "replace",
  },
  {
    key: "TRAY568",
    subject: "Family pottery parcel damage",
    thread: "Family travel pot",
    early:
      "Can I file the claim with just the photo of two cracked saucers? The parcel also contained the seed envelopes and Maya's tiny serving tray.",
    bridge:
      "Carrier's web form says a photograph of the outer carton is mandatory. I put the box next to the folding chairs in case we needed it.",
    late: "Caretaker emptied the recycling before I got there. No carton photo found so far. My sister is checking her phone for a shot taken before she posted it.",
    distraction:
      "The ceramics studio sent a picture of two cracked plates in a packing crate. It was attached to their own freight claim.",
    question:
      "What evidence is still missing for our parcel claim and what requirement makes it important?",
    before: "two cracked saucers",
    after: "No carton photo found so far",
    proof: "a photograph of the outer carton is mandatory",
    action: "investigate",
  },
  {
    key: "STAMP904",
    subject: "Unused currency at the archive table",
    thread: "Family travel pot",
    early:
      "I found a sealed envelope of euros under the slide viewer. Should it be in the archive donation box? The supper volunteers have already counted the pounds.",
    bridge:
      "Maya recognised her old mark on the flap. The blue fern means family rail fares. She used the envelope as a weight while flattening the curled photo sleeves.",
    late: "Counted EUR 60 with Maya and returned it to the family travel wallet. The archive cash book has no entry for it and no donor receipt is due.",
    distraction:
      "Nora posted a photo of the envelope of euro coins the library collected on its exchange visit. Those went to the van fund.",
    question: "What did the blue mark on the envelope signify, and where did the money end up?",
    before: "a sealed envelope of euros",
    after: "returned it to the family travel wallet",
    proof: "The blue fern means family rail fares",
    action: "close",
  },
];
