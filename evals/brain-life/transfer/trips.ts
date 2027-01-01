// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamDocument, StreamQuestion } from "../stream/types.js";

export const tripsDocuments: StreamDocument[] = [
  {
    id: "6b89a0f4182381",
    at: "2026-05-03T19:21:00.000Z",
    channel: "mail",
    title: "Re: getting everyone home",
    body: "Eloy, thanks for taking on the bookings. I know the cheapest routes very well by now, I once took a tea towel to hem on the step at Gorse Junction.\n\nThe booking form still has those boxes for a child seat and a folded bicycle. Would you mind leaving them blank on the shared version? The nursery opposite the station hires the same coaches for their outings, which is how we ended up with the three little booster seats in the back last year. I can take the earlier trip out if that gives people a chance to stop for tea before unloading. Send me a photo of the loose luggage net and I'll see whether I've got anything that will hold the two halves together.\n\nFor me, coming home, if someone else is picking up the whole fare please book a through service. On my own money I'll change once to save at least £6, provided it adds no more than twenty minutes. Otherwise straight through. Same goes for things outside the print club.\n\nSacha",
    thread: "dc1836520c3618",
  },
  {
    id: "6f6067a029a6e4",
    at: "2026-05-04T08:15:00.000Z",
    channel: "chat",
    title: "Eloy",
    body: "Here’s what I send visitors who ask about lifts. “I'm happy with two changes even to save a pound. The bit by the river is the best part of the trip.” Copy it if you like.",
    thread: "dc1836520c3618",
    replyTo: "6b89a0f4182381",
  },
  {
    id: "486884b5b051dc",
    at: "2026-05-20T20:32:00.000Z",
    channel: "voice",
    title: "Note for the packing list",
    body: "I got two black thumbs trying to keep the newspaper off the proofs on the platform. From now on if I'm bringing home prints with wet ink I want a direct ride whatever the saving. Dry sheets in the folder are fine with my usual arrangement. Sacha.",
  },
  {
    id: "2a4a5be7878d46",
    at: "2026-05-21T16:57:00.000Z",
    channel: "notes",
    title: "Sat 23 · Loom Rooms",
    body: "End of the bookbinding session. My fare home from the mill, paying myself. Both leave at six. The red one all the way is £15 and gets in at 18:46. The one via the old pool costs £9, a single change, home 19:06. Taking the folding bone and two dry samples.",
  },
  {
    id: "7aada1c7abe168",
    at: "2026-05-23T18:13:00.000Z",
    channel: "chat",
    title: "Sacha to Eloy",
    body: "have got as far as the old pool. six quid richer and now down one folding bone. Any chance it's by the teapot, long white thing?",
    thread: "04ba2650ae8339",
  },
  {
    id: "18d96536fc085a",
    at: "2026-05-24T09:03:00.000Z",
    channel: "chat",
    title: "From the mill",
    body: "Found it! Back in your pen jar.",
    thread: "04ba2650ae8339",
    replyTo: "7aada1c7abe168",
  },
  {
    id: "ee8b1e1d48d1c1",
    at: "2026-06-08T18:22:00.000Z",
    channel: "files",
    title: "Apron Steps market · 13 June · travel sheet",
    body: "The market leaves the front of the building free for the rowing club. We know it's a long way round for anyone who uses the steps down to the pontoons. With that in mind the two operators have agreed to use the boathouse stop in the evening instead of setting down and picking up by the pavilion. If you've got schoolchildren with you please pick up a white wristband at the kiosk. The red wristbands are for the rowing club's supper and there is no space on the balcony for anyone who isn't dining.\n\nReturning from the market after the print stall closes. Two options from the same stop outside the boathouse at 17:40. Osprey goes straight through in 47 minutes for £18. Marsh is £10 with a single change at Field Arch, an hour including the wait. Standard seats on both. Extra space for a long case on request.\n\nLeft luggage is in the big shed until six. Anything unclaimed when we lock up will be taken round the corner to the swimming pool on Monday. The white bike with no front wheel is still there if anyone recognises it.",
  },
  {
    id: "c5cc26c38c20de",
    at: "2026-06-10T17:37:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "I'm only taking the old, dry prints back from Apron Steps. No reason to bring those huge drying racks along. I'll take care of the return fare if the festival won't.",
  },
  {
    id: "fb8d9b9a070809",
    at: "2026-06-13T17:18:00.000Z",
    channel: "chat",
    title: "Eloy",
    body: "who's got the yellow bunting?",
  },
  {
    id: "fa75810dede0ea",
    at: "2026-07-04T09:50:00.000Z",
    channel: "mail",
    title: "Your cupboard door",
    body: "Sacha, the fitter can get to your flat on Saturday 11 July at 19:15. Can you be home to let her in? We'll send the inside handle you picked out by post. Keep the loose screws.",
  },
  {
    id: "4101a59cead711",
    at: "2026-07-08T21:12:00.000Z",
    channel: "notes",
    title: "Lantern Yard to the flat",
    body: "July 11. Dry boards only. My own fare. Night bus via the monument with one change costs £7, door at 19:23. Same start on the fast direct one, £14, door 19:08. Neither phone has much charge left.",
  },
  {
    id: "f363be4f908d25",
    at: "2026-07-11T15:58:00.000Z",
    channel: "chat",
    title: "Sacha to Eloy",
    body: "bought the through ticket this time because I promised to let the fitter in. just today, not going soft on the extra seven quid",
  },
  {
    id: "73d94fcb72d107",
    at: "2026-07-11T19:43:00.000Z",
    channel: "chat",
    title: "Fitter",
    body: "Do you want me to take the bent hinge away? I left it wrapped up on the ledge so you could have a look at the split.",
  },
  {
    id: "07083524982693",
    at: "2026-08-11T16:25:00.000Z",
    channel: "calendar",
    title: "Practice at the Loom Rooms, Sat 15",
    body: "Dry samples in my folder on the way back from the mill. Through tram £13, 44 minutes. One switch outside the old pool makes it £8, just over the hour at 62 minutes. No appointment afterwards. Sacha to pay either way.",
  },
  {
    id: "46b36b7fe9fed6",
    at: "2026-08-15T14:40:00.000Z",
    channel: "chat",
    title: "Eloy",
    body: "wet brolly in your bucket again 🙈 keep it?",
  },
  {
    id: "d089f52b9b1825",
    at: "2026-09-08T09:15:00.000Z",
    channel: "files",
    title: "Reed Hall traveller slip",
    body: "Saturday's departure for the crew, 18:30 from the cobbled side of the hall. Express to the terminus £16.50 direct, 51 minutes. Local with one transfer at the vineyard £12, 68 minutes. Advance fares close at noon on Friday. Boats are suspended until they get the chain back on.",
  },
  {
    id: "7e145e8936e7be",
    at: "2026-09-09T17:56:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "Reed Day is on my own purse after all. I checked the list. Only bringing the dry demo sheets home. I'll leave the rest with Rin by the registration table.",
  },
  {
    id: "061e9009cc8b53",
    at: "2026-09-12T20:02:00.000Z",
    channel: "chat",
    title: "Eloy",
    body: "Two changes and a long walk by the water for me, please. Thanks for waiting for my coat. I can take the maps out of the window tomorrow.",
  },
  {
    id: "00b87e98038fac",
    at: "2026-09-02T11:41:00.000Z",
    arrived: "2026-09-17T10:05:00.000Z",
    channel: "mail",
    title: "Pour la prochaine fois",
    body: "Bonjour Eloy, depuis septembre, quand je paie moi-même le retour, quatre livres d'économie me suffisent pour accepter une correspondance au lieu des six d'avant. Toujours vingt minutes de plus au maximum. Je garde le trajet direct pour les tirages encore humides et quand on me paie tout le billet.\n\nJ'ai bien reçu ta photo de la barque. Tu sais qui avait dessiné les lettres sur la coque ? Ça ressemble aux vieux caractères dans la boîte du haut, juste au-dessus des rouleaux. J'en ferais bien un petit jeu de tampons pour les enfants qui passent nous voir le samedi. Tu me diras si la boîte est toujours là la prochaine fois que tu vas chercher les clefs.\n\nMerci pour le parapluie ! Sacha",
  },
  {
    id: "eed8913905d675",
    at: "2026-09-20T07:18:00.000Z",
    channel: "calendar",
    title: "Saturday typing circle",
    body: "Public typewriter swap at Sedge Mill, 26 September. Bring the little machine in its case, no ribbons for sale. I pay my own way home. Fast train direct £14, 50 minutes. Two buses with one change at the fairground £9.50, 68 minutes in total. Plenty of time.",
  },
  {
    id: "d7da2246176e8b",
    at: "2026-10-06T12:00:00.000Z",
    channel: "notes",
    title: "After the press closes",
    body: "10 October, possible trips home after the public workshop at Lantern Yard. Starts same time. Wren £17 direct, 43 minutes door to door. Speckle £11 with one change, 54 minutes. The late train has a change too and stands in a siding for ages. Ignore it.",
  },
  {
    id: "9be3035b86c682",
    at: "2026-11-02T21:37:00.000Z",
    channel: "mail",
    title: "Saturday’s two picks",
    body: "Sacha, for coming back from the lantern-making class on 14 November, Journey Co-op’s worked out a fare for the little minibus. £12 straight to your corner. Or £7.50 on the regular buses with one change. That adds 21 minutes including the walk home. Same departure time. They won't pay anyone's travel this year. No ink this time, we get to keep a roll of tracing paper. Eloy",
  },
  {
    id: "afd0d1fa00b95f",
    at: "2026-11-05T10:17:00.000Z",
    deleted: "2026-11-12T19:20:00.000Z",
    channel: "chat",
    title: "Booking desk",
    body: "You’ll meet the minibus for the 14 November return by the mosaic of the blue crab facing away from the water. Sorry about the photograph, the scaffolding's since gone up again.",
  },
  {
    id: "d90e8f5b566fa2",
    at: "2026-11-09T08:41:00.000Z",
    channel: "files",
    title: "Change to regular timetable",
    body: "Lantern-making class visitors travelling home by public bus on Saturday 14 November will make their connection from the same stop. The revised trip takes one minute less overall. Prices are unchanged.",
  },
];

export const tripsQuestions: StreamQuestion[] = [
  {
    id: "8764eed7fe278e",
    asOf: "2026-05-22T09:15:00.000Z",
    kind: "joint",
    question:
      "Which of my two ways home from Saturday's bookbinding class fits what I asked for? How close is it?",
    answer:
      "The connection at the old pool. £9 instead of £15 saves exactly £6 and 19:06 is exactly twenty minutes after 18:46. Both limits are inclusive for this self-funded return.",
    evidence: [
      {
        id: "6b89a0f4182381",
        anchor: "change once to save at least £6, provided it adds no more than twenty minutes",
      },
      {
        id: "2a4a5be7878d46",
        anchor:
          "£15 and gets in at 18:46. The one via the old pool costs £9, a single change, home 19:06",
      },
    ],
  },
  {
    id: "3f9a63ec4114b3",
    asOf: "2026-05-22T09:17:00.000Z",
    kind: "joint",
    question:
      "If I brought freshly pulled prints that were still tacky instead of the dry samples from Saturday's bookbinding class, which way home would I want?",
    answer:
      "The £15 direct red service. Despite the £6 saving and twenty-minute difference that would usually qualify, the wet ink calls for a direct trip.",
    evidence: [
      {
        id: "6b89a0f4182381",
        anchor: "change once to save at least £6, provided it adds no more than twenty minutes",
      },
      { id: "2a4a5be7878d46", anchor: "The red one all the way is £15" },
      {
        id: "486884b5b051dc",
        anchor: "prints with wet ink I want a direct ride whatever the saving",
      },
    ],
  },
  {
    id: "94bf5e0cdab6d4",
    asOf: "2026-05-27T08:02:00.000Z",
    kind: "paraphrase",
    question:
      "Someone's happy to swap twice just to save a quid. Was that my rule for a ride home? What did I actually tell them?",
    answer:
      "That was Eloy's example. Sacha asked for direct travel when fully funded. When paying personally Sacha would accept one change for at least £6 saved at a cost of up to twenty minutes.",
    evidence: [
      { id: "6f6067a029a6e4", anchor: "I'm happy with two changes even to save a pound" },
      { id: "6b89a0f4182381", anchor: "On my own money I'll change once to save at least £6" },
    ],
  },
  {
    id: "4449ea2045ee67",
    asOf: "2026-06-12T13:45:00.000Z",
    kind: "joint",
    question:
      "If the boathouse office gives me the choice tomorrow, do I ask for Marsh or Osprey for the trip back, and why?",
    answer:
      "Osprey. The festival covers Sacha's entire return including that through service, so Sacha prefers that over a cheaper transfer.",
    evidence: [
      { id: "ee8b1e1d48d1c1", anchor: "Osprey goes straight through in 47 minutes" },
      {
        id: "14bc2d7bfdf5cc",
        anchor:
          "your return ticket from the Apron Steps market on 13 June will be paid in full by the festival",
      },
      {
        id: "6b89a0f4182381",
        anchor: "if someone else is picking up the whole fare please book a through service",
      },
    ],
  },
  {
    id: "26b9593907c318",
    asOf: "2026-08-13T19:20:00.000Z",
    kind: "history",
    question:
      "I went straight home from the July class. Did I change how much a connection needs to save me or was there a reason for that particular ticket?",
    answer:
      "It was a one-off to let the fitter in at 19:15. The £7 route would have got Sacha home at 19:23 while the £14 direct ticket was due at 19:08. The £6 and twenty-minute rule stood.",
    evidence: [
      {
        id: "6b89a0f4182381",
        anchor: "change once to save at least £6, provided it adds no more than twenty minutes",
      },
      { id: "fa75810dede0ea", anchor: "Saturday 11 July at 19:15" },
      {
        id: "4101a59cead711",
        anchor: "£7, door at 19:23. Same start on the fast direct one, £14, door 19:08",
      },
      {
        id: "f363be4f908d25",
        anchor:
          "bought the through ticket this time because I promised to let the fitter in. just today",
      },
    ],
  },
  {
    id: "874cc4413e44fd",
    asOf: "2026-08-14T08:35:00.000Z",
    kind: "paraphrase",
    question:
      "What would I normally pick to get home from the mill after tomorrow's practice? Is the wait at the old pool the problem?",
    answer:
      "The £13 through tram. The 18 extra minutes fit, but saving £5 on the £8 route falls £1 short of Sacha's usual threshold for a self-funded return.",
    evidence: [
      {
        id: "07083524982693",
        anchor:
          "Through tram £13, 44 minutes. One switch outside the old pool makes it £8, just over the hour at 62 minutes",
      },
      {
        id: "6b89a0f4182381",
        anchor: "change once to save at least £6, provided it adds no more than twenty minutes",
      },
    ],
  },
  {
    id: "1ef4001c7e27b1",
    asOf: "2026-09-10T20:18:00.000Z",
    kind: "joint",
    question:
      "For Reed Day, using my own fare rule, which ride home fits the prices on the traveller slip?",
    answer:
      "The £16.50 direct express. Sacha is paying personally and carrying dry sheets. The local adds 17 minutes but saves only £4.50, below the £6 minimum in the arrangements available so far.",
    evidence: [
      { id: "7e145e8936e7be", anchor: "Reed Day is on my own purse after all" },
      {
        id: "d089f52b9b1825",
        anchor:
          "£16.50 direct, 51 minutes. Local with one transfer at the vineyard £12, 68 minutes",
      },
      {
        id: "6b89a0f4182381",
        anchor: "change once to save at least £6, provided it adds no more than twenty minutes",
      },
    ],
  },
  {
    id: "15bc57ebc3a8a8",
    asOf: "2026-09-17T10:05:00.000Z",
    kind: "joint",
    question:
      "For Reed Day, using my own fare rule, which ride home fits the prices on the traveller slip?",
    answer:
      "The £12 local via the vineyard would fit. Sacha was paying personally and carrying dry sheets. The September change allows a £4 minimum saving and up to twenty extra minutes. The saving was £4.50 for seventeen minutes. This doesn't establish which ticket was bought.",
    evidence: [
      { id: "7e145e8936e7be", anchor: "Only bringing the dry demo sheets home" },
      {
        id: "d089f52b9b1825",
        anchor:
          "£16.50 direct, 51 minutes. Local with one transfer at the vineyard £12, 68 minutes",
      },
      {
        id: "00b87e98038fac",
        anchor: "quatre livres d'économie me suffisent pour accepter une correspondance",
      },
    ],
  },
  {
    id: "8e8879224c39a1",
    asOf: "2026-09-18T09:45:00.000Z",
    kind: "absent",
    question:
      "Which service did I actually board to come home from Reed Day, and what did it cost me?",
    answer:
      "The recorded options and fare preference do not establish which service Sacha boarded or what Sacha actually paid.",
    evidence: [],
  },
  {
    id: "da4cf7e0cb6bf9",
    asOf: "2026-09-21T11:25:00.000Z",
    kind: "multilingual",
    question:
      "Pour le retour de la rencontre des collectionneurs de machines à écrire, mon arrangement avec Eloy marche aussi hors de l'atelier ? Quel trajet me convient ?",
    answer:
      "Oui, la consigne vaut aussi hors du club. Les deux bus avec une correspondance économisent £4,50 et ajoutent 18 minutes. C'est dans les limites de septembre de £4 et vingt minutes.",
    evidence: [
      { id: "6b89a0f4182381", anchor: "Same goes for things outside the print club" },
      {
        id: "eed8913905d675",
        anchor:
          "Fast train direct £14, 50 minutes. Two buses with one change at the fairground £9.50, 68 minutes",
      },
      {
        id: "00b87e98038fac",
        anchor: "quatre livres d'économie me suffisent pour accepter une correspondance",
      },
    ],
  },
  {
    id: "deb853e993e4d9",
    asOf: "2026-09-21T11:26:00.000Z",
    kind: "absent",
    question:
      "If somebody offered me half the fare home from the typewriter swap, which amount did I tell Eloy to use to work out savings, the ticket price or just my share?",
    answer:
      "No specific rule for part-funded fares is recorded. The instructions cover paying personally and having the whole fare covered.",
    evidence: [],
  },
  {
    id: "0b57542cec636a",
    asOf: "2026-10-09T17:27:00.000Z",
    kind: "joint",
    question:
      "After tomorrow's session, am I a Wren or a Speckle person? Would the cost difference normally be enough, and who's paying this time?",
    answer:
      "Sacha pays. Speckle would normally qualify, saving £6 for eleven extra minutes, but fresh wet impressions mean Sacha prefers the direct Wren.",
    evidence: [
      {
        id: "d7da2246176e8b",
        anchor: "Wren £17 direct, 43 minutes door to door. Speckle £11 with one change, 54 minutes",
      },
      { id: "3317ca88fd3805", anchor: "Sacha, please allow for your own return fare" },
      {
        id: "070ce9bfa720e5",
        anchor: "Those impressions will still be wet when you take them home",
      },
      { id: "00b87e98038fac", anchor: "Je garde le trajet direct pour les tirages encore humides" },
    ],
  },
  {
    id: "405f8ac3cb1008",
    asOf: "2026-11-04T20:01:00.000Z",
    kind: "paraphrase",
    question:
      "Which way home from the lantern-making class would I pick under my usual terms? What tips it?",
    answer:
      "The direct minibus. Saving £4.50 meets the new £4 minimum but the buses take 21 extra minutes, one too many.",
    evidence: [
      {
        id: "9be3035b86c682",
        anchor: "£7.50 on the regular buses with one change. That adds 21 minutes",
      },
      { id: "00b87e98038fac", anchor: "Toujours vingt minutes de plus au maximum" },
    ],
  },
  {
    id: "d6b4607a328db4",
    asOf: "2026-11-09T08:41:00.000Z",
    kind: "paraphrase",
    question:
      "Which way home from the lantern-making class would I pick under my usual terms? What tips it?",
    answer:
      "The two buses with one change. Same £4.50 saving, now exactly twenty minutes longer after the one-minute improvement. That meets both current limits.",
    evidence: [
      {
        id: "9be3035b86c682",
        anchor: "£7.50 on the regular buses with one change. That adds 21 minutes",
      },
      {
        id: "d90e8f5b566fa2",
        anchor: "The revised trip takes one minute less overall. Prices are unchanged",
      },
      { id: "00b87e98038fac", anchor: "Toujours vingt minutes de plus au maximum" },
    ],
  },
  {
    id: "5971c981b2bef7",
    asOf: "2026-11-10T12:24:00.000Z",
    kind: "joint",
    question:
      "If I go with the dearer option for getting back from lantern making, what landmark do I look for?",
    answer: "The £12 minibus, by the mosaic of a blue crab facing away from the water.",
    evidence: [
      {
        id: "9be3035b86c682",
        anchor: "£12 straight to your corner. Or £7.50 on the regular buses",
      },
      { id: "afd0d1fa00b95f", anchor: "by the mosaic of the blue crab facing away from the water" },
    ],
  },
  {
    id: "49ffef1ebc265c",
    asOf: "2026-11-12T19:20:00.000Z",
    kind: "absent",
    question:
      "If I go with the dearer option for getting back from lantern making, what landmark do I look for?",
    answer:
      "The pricier route is the minibus, but the available records don't identify the meeting landmark.",
    evidence: [],
  },
];
