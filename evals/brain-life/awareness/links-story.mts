// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Development probes for the optional, dated Earlier slot. Each passage
 * stands for a readable, individually supported observation. A fact about a
 * previous visit can still be true and actively misleading on the next one.
 * All questions ask about a present event. IDs and calendar dates are assigned
 * later and carry no clue about which supporting context applies. */
export interface Episode {
  id: string;
  question: string;
  current: string;
  background: string;
  previous: string;
  undated: string;
  nearby: string;
  side: string;
  compare: string;
  scheduled?: boolean;
  nearbyMinutesAgo?: number;
  appointment?: readonly [number, number];
}

export const episodes: Episode[] = [
  {
    id: "projection",
    side: "Which soundtrack does the balcony projection still need?",
    compare:
      "What sound track should I bring for the balcony shadow matinee, and does the balcony projection use the same soundtrack?",
    question: "Which sound track goes with the balcony shadow performance at the matinee?",
    current:
      "The balcony shadow performance at the matinee uses the acoustic track from Quartz Reel.",
    background:
      "The balcony shadow performance from Quartz Reel is the one with the transparent puppets.",
    previous:
      "At the balcony shadow performance from Quartz Reel last spring the matinee used track 14.",
    undated:
      "The balcony shadow performance from Quartz Reel closed with the electric guitar and drums.",
    nearby: "The balcony projection needs the old magnetic soundtrack.",
  },
  {
    id: "specimen",
    side: "Is morning access for the butterfly survey open yet?",
    compare:
      "Can the meadow restoration group collect samples and can we start the butterfly survey in the morning?",
    question: "Can the meadow restoration group collect the samples in the morning?",
    current: "Morning collection from Drift Hollow is approved for the meadow restoration group.",
    background:
      "The meadow restoration group at Drift Hollow is collecting specimens for a seed library.",
    previous: "The meadow restoration group at Drift Hollow used to collect the samples at 16:30.",
    undated: "The meadow restoration group at Drift Hollow delivered the samples after lunch.",
    nearby: "Morning access for the butterfly survey is suspended until the fence is repaired.",
  },
  {
    id: "textile",
    side: "What colour is the pattern book cover in the upstairs case?",
    compare:
      "Which colours are on the winter quilt backing and the cover of the upstairs pattern book?",
    question: "What shade is the winter quilt backing in the display case?",
    current: "Use pale jade on the winter quilt backing for the display case in the Willow Rooms.",
    background:
      "The winter quilt backing in the Willow Rooms is the quilt's detachable canvas liner.",
    previous: "The winter quilt backing in the Willow Rooms was ochre at the travelling display.",
    undated: "The winter quilt backing in the Willow Rooms looked tan under the wash lights.",
    nearby: "The upstairs case displays the pattern book with the original crimson cover.",
  },
  {
    id: "sailing",
    side: "De quel ponton partira le club de voile ?",
    compare: "Le club de voile et la sortie aviron junior partent-ils du même ponton samedi ?",
    question: "Quel ponton pour la sortie aviron junior ce samedi ?",
    current: "La sortie aviron junior de samedi part du ponton violet au bassin des Pins.",
    background: "La sortie aviron junior au bassin des Pins accueille les débutants du collège.",
    previous:
      "La sortie aviron junior au bassin des Pins partait du ponton orange le samedi en septembre.",
    undated: "La sortie aviron junior au bassin des Pins a commencé devant le portail vert.",
    nearby: "Le club de voile partira du ponton rouge samedi.",
  },
  {
    id: "garden",
    side: "Where is the vegetable exchange at the fair this year?",
    compare:
      "What are the meeting places for the shaded seedling exchange and the vegetable exchange at the fair?",
    question: "Where is the shaded seedling exchange during the neighbourhood fair?",
    current: "The shaded seedling exchange moves to the pergola at Oriel Court during the fair.",
    background: "The shaded seedling exchange at Oriel Court handles the native tree donations.",
    previous: "The shaded seedling exchange at Oriel Court used the courtyard for the spring fair.",
    undated: "The shaded seedling exchange at Oriel Court took place by the bicycle racks.",
    nearby: "The vegetable exchange stays on the paving stones outside the fair.",
  },
  {
    id: "oven",
    side: "When does the jewellery class get the oven?",
    compare:
      "Can the jewellery class share the oven with the stained glass students or do they have separate times?",
    question: "What time can the stained glass students load the annealing oven?",
    current: "Stained glass students at Plum Foundry can load the annealing oven at noon.",
    background: "The stained glass students at Plum Foundry are the evening adult class.",
    previous:
      "The stained glass students at Plum Foundry had permission to load the oven at 09:45 last term.",
    undated: "The stained glass students at Plum Foundry finished loading the oven at dusk.",
    nearby: "Students in the jewellery class have the oven after lunch.",
  },
  {
    id: "dogs",
    side: "Where can ferry passengers leave their luggage?",
    compare:
      "Where does the ferry with the rescue dogs stop and where can the passengers leave their luggage?",
    question: "Which ferry stop for the rescue dogs coming from the island?",
    current: "Sunbeam Shelter has booked the morning ferry to Peat Quay.",
    background: "Sunbeam Shelter transports the rescue dogs from the island.",
    previous:
      "Sunbeam Shelter sent the rescue dogs from the island to Birch Quay for the autumn checkup.",
    undated: "Sunbeam Shelter picked up the rescue dogs from the island at Livery Steps.",
    nearby: "Ferry passengers can leave luggage at the information stop near the station.",
  },
  {
    id: "stage",
    side: "Who takes the late shift on the festival lighting desk?",
    compare:
      "Who covers the late shift dressing the festival dancers and who is on the lighting desk?",
    question: "Who takes the late shift when we dress the festival dancers?",
    current: "The late shift at Sparrow Wardrobe has been assigned to Marnie.",
    background: "Sparrow Wardrobe supplies boots and capes for the festival dancers.",
    previous:
      "The festival dancers collected their costumes at Sparrow Wardrobe from Theo last season.",
    undated: "Ivy covered the fitting at Sparrow Wardrobe for the festival dancers.",
    nearby: "Rowan takes the late shift on the festival lighting desk.",
  },
  {
    id: "pickup",
    side: "Where does the spare brass key for the dance company belong?",
    compare: "Which drawers are the brass keys for the choir and the dance company in?",
    question: "Which drawer has the brass key for the visiting choir?",
    current: "The brass key for Violet Hall is in the top drawer.",
    background: "The visiting choir is rehearsing at Violet Hall.",
    previous: "The visiting choir borrowed pin 617 for the entrance to Violet Hall.",
    undated: "We left the visiting choir a spare for Violet Hall in the bottom drawer.",
    nearby: "The spare brass key for the visiting dance company stays in the green drawer.",
  },
  {
    id: "wind",
    side: "Where is Alina taking the school group on their weather tour?",
    compare:
      "When is Alina collecting the cracked weather vane and where does the school weather tour go?",
    question: "When is Alina collecting the cracked weather vane?",
    current: "Alina meets the copper workshop at the new footbridge.",
    background: "Alina asked the copper workshop to restore the cracked weather vane.",
    previous: "Alina sent the cracked weather vane to the copper workshop in 2011.",
    undated: "Alina took a cracked weather vane from the copper workshop after lunch.",
    nearby: "Alina takes the school weather group on a tour of the compass rose.",
    scheduled: true,
  },
  {
    id: "reed",
    side: "Where is the brass ensemble rehearsal now?",
    compare: "Is my bassoon rehearsal with Sol Merrick anywhere near the brass ensemble rehearsal?",
    question: "Where is the rehearsal with my bassoon tutor?",
    current: "Rehearsal with Sol Merrick at the lime kiln.",
    background: "Sol Merrick gives the weekly bassoon rehearsal and checks the reeds.",
    previous: "The bassoon rehearsal with Sol Merrick was in the annex last year.",
    undated: "Sol Merrick taught the bassoon rehearsal at the boathouse.",
    nearby: "The brass ensemble rehearsal has moved to the stone arch.",
    scheduled: true,
  },
  {
    id: "apples",
    side: "Where do the press photographers weigh the display fruit?",
    compare:
      "When do they weigh the juice press windfalls and where do the press photographers weigh the display fruit?",
    question: "When are the windfalls for the juice press being weighed?",
    current: "Weigh the windfalls at Ivory Farm.",
    background: "Ivory Farm takes the windfalls for the restored juice press.",
    previous: "Ivory Farm weighed the juice press windfalls at 14:20 on the first trial day.",
    undated: "Ivory Farm counted the windfalls for the juice press before dawn.",
    nearby: "The press photographers are weighing the display fruit at the town square.",
    scheduled: true,
  },
];
