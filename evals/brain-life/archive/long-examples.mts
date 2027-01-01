// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Group } from "./schema.mjs";

// Paragraph order matters. An identifying heading, a date in an early draft
// and the eventual exception can be in different chunks of one original.
export const longExamples: Group[] = [
  {
    key: "lens",
    kind: "revision",
    entries: [
      [
        "2026-10-05",
        "letter",
        "Loan guide for the Horizon telescope and its brass solar viewer",
        `This copy belongs with the portable Horizon telescope. Store it in the long pocket on the lid, away from the alignment card. The serial on the frame should agree with the serial written on the linen square. If the square is missing, record that observation in the lending book before leaving the building.

Collection and return of the brass solar viewer
The club's original form says 〔all accessories must be back in the west cabinet before noon on Monday〕. At the time it was printed we had a volunteer in the building all day. Please check the later handwritten entries before making a journey. The director has added up-to-date arrangements as opening times have changed.

Inventory of cases
First case, length seventy centimetres, green felt on three sides. There are two foam blocks along the upper edge. The cloudy plastic sheet beneath them protects the label during transport. The missing thumb screw was replaced in spring. A blue ribbon marks the front of the base and the tiny pocket on the left holds a spare strap.

Second case, square, black leather exterior with a canvas hinge. The original brass clasp stays open unless pressed firmly. This case contains a folder of exercises for the first meeting, the red pencil and six graph paper inserts. The two star cards are reproductions. Return unused paper to the art room. A folded sheet of tissue keeps the pencil clear of the book cover.

Handwriting on the inner lid
The marks in pencil refer to the autumn club programme. They have no bearing on taking equipment home. One line tells the reader to bring chalk for the public talk. A drawing shows the outline of a boat as seen through an inverted prism. On the opposite side is a list of lecture dates without a year.

Administrative notes
One adult should sign for every group of students. A school may send an inventory in place of separate slips for each child. The committee meets in January to review the lending period and has asked borrowers to write down suggestions on the back of the detachable card. There is no requirement to keep the original receipt when returning the complete set. The shop duplicate is acceptable if the owner has lost the slip.

Last handwritten entry, signed by the director
【For this loan alone, hand the small brass attachment directly to the librarian at the east kiosk by 17:30 on Tuesday】. The large instrument goes back as printed. 〖The club is considering a private purchase of the map shop〗.`,
      ],
      [
        "2026-10-06",
        "chat",
        "Telescope returns",
        "Does the latest handwritten entry apply to both cases?",
      ],
      [
        "2026-10-07",
        "note",
        "Horizon telescope · west cabinet",
        "Large optical tube and tripod packed together. Return form in the pocket.",
      ],
      [
        "2026-10-09",
        "event",
        "East kiosk",
        "Public astronomy meeting. Bring drawings of the brass accessory.",
      ],
    ],
    views: [
      [
        "en",
        "What return arrangement supersedes the printed instructions for the brass solar viewer on the Horizon telescope loan?",
      ],
      [
        "en",
        "For the small attachment, what place, person and deadline did the director write in by hand?",
      ],
      [
        "fr",
        "Pour le viseur solaire en laiton du télescope Horizon, quelles modalités de retour remplacent celles du formulaire imprimé ?",
      ],
    ],
  },
  {
    key: "conservatory",
    kind: "join",
    entries: [
      [
        "2026-04-05",
        "form",
        "Location du jardin couvert des Papillons · formule anniversaire",
        `La formule anniversaire permet à un groupe de disposer du salon, de la terrasse abritée et de la petite bibliothèque. 【La location du jardin couvert des Papillons inclut douze chaises pliantes et trois tables rondes】. Des éléments supplémentaires sont disponibles sur demande au moins une semaine avant la date prévue.

Mise en place
Deux adultes peuvent accéder à la salle une heure avant le début de la fête pour préparer les tables. La vaisselle est rangée dans le placard près du point d'eau. Un compteur permet de vérifier le nombre de verres avant et après la location. Les chemins de table restent dans la pièce et ne doivent pas servir à protéger le sol de la terrasse.

Activités
Le personnel propose un jeu de piste autour des plantes carnivores. Les enfants utilisent des crayons de couleur et des feuilles de papier recyclé fournies par l'animatrice. Il est permis de dessiner dans la serre, mais les supports rigides doivent rester dans la bibliothèque pour ne pas gêner la circulation dans les allées étroites.

Accès aux espaces extérieurs
La terrasse est ouverte quand les conditions météorologiques le permettent. Le côté de la fontaine est réservé aux groupes de visite. L'aire de jeux publique ferme en même temps que le parc. Les parents qui souhaitent poursuivre le goûter à l'extérieur doivent donc vérifier les horaires affichés à la grille du parc avant de sortir avec le groupe.

Rangement
À la fin de la séance, remettre les livres dans les compartiments indiqués et enlever les papiers accrochés aux murs. Les décorations en papier sont admises sur les panneaux de liège. Le matériel de dessin, les trousses et les chevalets empruntés sont à rapporter au magasin, où un membre de l'équipe fera le compte devant vous.

Questions fréquentes
Une famille peut-elle apporter ses propres boissons ? Les boissons sans alcool sont autorisées dans le salon. Il faut utiliser un plateau pour transporter les bouteilles depuis le local de préparation. Les carafes en verre sont disponibles au point d'eau. La personne responsable de la séance reste sur place jusqu'au départ du dernier enfant.

Avenant concernant les gâteaux
【Un dessert préparé à la maison est admis uniquement avec une liste écrite de tous les ingrédients remise au comptoir à l'arrivée】. Cette règle concerne aussi les petits biscuits. 〖La fête surprise des grands-parents est programmée le lendemain〗.`,
      ],
      [
        "2026-04-08",
        "letter",
        "Plan de route pour les familles",
        "Pour l'anniversaire aux Papillons 【l'entrée en poussette se fait par le passage aux fougères】. La grille principale a deux marches.",
      ],
      [
        "2026-04-09",
        "event",
        "Anniversaire aux Papillons",
        "Prévoir une place à table pour chaque enfant et confirmer la liste des invités.",
      ],
      [
        "2026-04-10",
        "scan",
        "Tarif visites scolaires",
        "〔Les groupes scolaires disposent de vingt tabourets et de bancs〕.",
      ],
    ],
    views: [
      [
        "fr",
        "Pour l'anniversaire aux Papillons, quels meubles sont inclus, quelle règle pour un gâteau maison et par où entrer en poussette ?",
      ],
      [
        "fr",
        "Je prépare la fête au jardin couvert. Combien de chaises et de tables, que fournir pour le dessert et quel accès sans marches ?",
      ],
      [
        "en",
        "At the Papillons birthday venue, what furniture comes with the rental, how do I bring a homemade cake and where is the stroller entrance?",
      ],
    ],
  },
  {
    key: "quarry",
    kind: "detail",
    entries: [
      [
        "2026-11-11",
        "scan",
        "Schieferbruch · Protokoll der Tonaufnahmen",
        `Die Tonaufnahmen im Schieferbruch verteilen sich auf drei Tage. Am ersten Tag stand die Suche nach einem ruhigen Standort im Vordergrund. Die Gruppe traf sich zu Fuß am ehemaligen Werkstor. Die Karte mit den Messpunkten ist in der Mappe der Gemeindebibliothek abgelegt. Für die spätere Auswahl wurden alle Proben nummeriert.

Montag
Vormittags war der Wind zu stark. Wir haben die Stoffhaube aufgezogen und eine halbe Stunde gewartet. Währenddessen wurde das Stativ unter dem dichtesten Baum aufgestellt. Beim ersten Versuch war deutlich ein Traktor zu hören. Der zweite Versuch enthält eine Reihe heller Rufe von der anderen Seite des Hangs. Am Nachmittag zogen Wolken auf und wir gingen zum Unterstand an der Biegung.

Dienstag
Die Steine sind nach dem Regen noch dunkel. Der Klang des Wassers ist jetzt wesentlich lauter als gestern. Die Gruppe hat sich auf zwei Plätze verteilt. Auf der unteren Ebene liegen viele lose Zweige. Wir verlegten den Weg zur Messstelle deshalb auf die andere Seite des Grabens. Beim Abbau bemerkten wir ein leises Rattern im rechten Kanal. 〔Die Probe vom unteren Weg ist mit Feldnummer 18 beschriftet〕.

Mittwoch
Ein Schwarm kleiner Vögel hat sich am Rand der Steilwand niedergelassen. Nur im oberen Teil ist die Luft heute still genug für eine längere Pause zwischen den Rufen. Ein Mitarbeiter der Gemeinde hat uns den Fußweg zur letzten Terrasse gezeigt. Hinter der Mauer steht ein niedriger Holzpfahl mit einem verblichenen Schild. Das mittlere Gerät wurde dort befestigt.

Nachtrag zur technischen Prüfung
Die Dateien sind auf zwei getrennten Karten gespeichert. Der angezeigte Zeitstempel stammt aus der letzten Testreihe und stimmt nur bei dem Gerät mit dem roten Punkt. Die handschriftlichen Angaben im Feldbuch haben daher Vorrang. Einige kurze Proben wurden bei der Vorführung auf dem Markt abgespielt. Die übrigen Aufnahmen liegen unverändert im Archiv. Die Leiterin hat die Störgeräusche nachträglich in einer eigenen Liste vermerkt.

Auswahl für den Rundgang
【Für die Hörstation an der oberen Terrasse wurde Probe 43 mit den drei einzelnen Krähenrufen freigegeben】. Die längere Folge wird im Winter noch einmal geprüft.`,
      ],
      [
        "2026-11-12",
        "note",
        "Tonarchiv",
        "Die Hörstation braucht neue Kopfhörer. Das Modell mit langem Kabel ist ausverkauft.",
      ],
      [
        "2026-11-13",
        "letter",
        "Steinbruchführung",
        "Die erste Gruppe kommt um zehn. Welche Probe können wir an der oberen Terrasse abspielen?",
      ],
      ["2026-11-15", "chat", "Markttag", "Die kurze Aufnahme vom unteren Weg kam gut an."],
    ],
    views: [
      [
        "de",
        "Welche Nummer und welches Vogelgeräusch wurden im Aufnahmeprotokoll für die Hörstation oben im Schieferbruch ausgewählt?",
      ],
      [
        "de",
        "Was genau dürfen wir an der oberen Terrasse abspielen, und wie finde ich die richtige Feldaufnahme?",
      ],
      [
        "en",
        "Which recording number and bird sound were approved for the listening post on the upper quarry terrace?",
      ],
    ],
  },
];
