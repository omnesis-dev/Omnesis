// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { longExamples } from "./long-examples.mjs";
import type { Group } from "./schema.mjs";

// A community archive assembled around a fictional household. The three
// questions in a group ask for the same evidence in different words.
export const demo: Group[] = [
  ...longExamples,
  {
    key: "custodian",
    kind: "identity",
    entries: [
      [
        "2026-10-16",
        "event",
        "Open studio evening",
        "The loan desk holds unclaimed musical instruments for one month.",
      ],
      [
        "2026-10-17",
        "letter",
        "The two fabric cases",
        "Dova from weaving found the wooden shuttle at the washstand. 〔Dova from costume has the reed case〕.",
      ],
      [
        "2026-10-18",
        "chat",
        "Reed repairs",
        "I can fix a broken shuttle but I haven't seen yours. Ask the person who ran the weaving lesson.",
      ],
      [
        "2026-10-19",
        "note",
        "Collection after lessons",
        "【Dova who teaches weaving left my wooden shuttle with the caretaker in the locked drawer below the hatch】. 〖The gift for the retiring tutor is a silver thimble〗.",
      ],
      [
        "2026-10-20",
        "chat",
        "Caretaker",
        "The drawer holds plenty of pencils too. Knock when you arrive.",
        ["replies-to", 3],
      ],
      [
        "2026-11-14",
        "form",
        "Lost property at the open studio",
        "The shuttle bus driver returned the costume case. Contact the steward for proof of ownership.",
      ],
    ],
    views: [
      ["en", "Where did Dova from weaving put my wooden shuttle?"],
      ["en", "Who has the loom accessory I left by the washstand, and exactly where is it stored?"],
      ["fr", "Où Dova, la prof de tissage, a-t-elle laissé ma navette en bois ?"],
    ],
  },
  {
    key: "estuary",
    kind: "revision",
    entries: [
      [
        "2026-07-04",
        "form",
        "Estuary ferry pass P-614",
        "Adult fare includes one bicycle. 〔The booking shows the 07:40 crossing from Saltfen〕.",
      ],
      [
        "2026-07-05",
        "letter",
        "Saltfen passenger changes",
        "From Monday the 07:40 crossing moves to the lower slip. Season tickets are unaffected.",
      ],
      ["2026-07-06", "chat", "Paper tickets", "Is P-614 the pass for me or for the bicycle?"],
      [
        "2026-07-07",
        "letter",
        "Exchange completed",
        "【P-614 was replaced with pass R-628 for the 09:05 sailing from Brine Cross】. Use the pedestrian ramp.",
        ["succeeds", 0],
      ],
      [
        "2026-07-09",
        "event",
        "Midweek ferry excursion",
        "〔Saltfen departure at 07:40 is still on the shared calendar〕.",
      ],
      [
        "2026-07-11",
        "letter",
        "P-641",
        "Bicycle booking P-641 has moved to the 10:15 crossing from Saltfen.",
      ],
      [
        "2026-07-12",
        "note",
        "Receipts to sort",
        "Return fare is in a different envelope from the outward ticket. 〖The locker takes a round brass token〗.",
      ],
    ],
    views: [
      ["en", "Which pass, departure point and time replaced my ferry booking P-614?"],
      [
        "en",
        "My first ticket was P614. What did the operator actually issue for my outward crossing?",
      ],
      ["es", "¿Qué pase, puerto y hora me asignaron al cambiar el billete de ferry P-614?"],
    ],
  },
  {
    key: "spring",
    kind: "detail",
    entries: [
      [
        "2025-04-05",
        "note",
        "Metronome service history",
        "The brass wind-up metronome with the cracked dial was a gift. Its little spring catches twice.",
      ],
      [
        "2025-04-13",
        "scan",
        "Bench measurements",
        "For the brass metronome 【fit a flat spring 4.6 mm wide with a right-hand hook】. The old spring has stretched.",
      ],
      [
        "2025-04-14",
        "letter",
        "Workshop order",
        "〔The 4.8 mm spring is for the walnut case〕. We cannot interchange the hooks.",
      ],
      [
        "2025-04-21",
        "form",
        "Replacement winding key",
        "Measure the shaft from the base of the brass instrument. No spring is supplied.",
      ],
      [
        "2026-03-17",
        "chat",
        "Wind-up trouble",
        "I tightened the pendulum on the walnut model and it keeps excellent time.",
      ],
      [
        "2026-07-29",
        "note",
        "Clockmaking",
        "Spring course on brass mechanisms postponed until May.",
      ],
    ],
    views: [
      ["en", "What width and hook do I need for the brass metronome spring?"],
      [
        "en",
        "Can you find the exact mainspring spec from the bench notes for my wind-up timekeeper?",
      ],
      ["de", "Welche Breite und welchen Haken braucht die Feder des Messingmetronoms?"],
    ],
  },
  {
    key: "allotment",
    kind: "join",
    entries: [
      [
        "2026-03-08",
        "letter",
        "Allotment 52 · new holders",
        "The gate is padlocked outside public hours. 【Collect the allotment key at the seed library against the signed lease】.",
      ],
      [
        "2026-04-19",
        "form",
        "Seed library",
        "Each plot is entitled to one packet of climbing beans in the first season.",
      ],
      [
        "2026-05-02",
        "chat",
        "Key exchange",
        "I can take in spare tools. I have no key for the communal gate.",
      ],
      [
        "2026-05-21",
        "event",
        "Water rotation",
        "〔Plots 25 to 51 have the evening tap on Tuesday〕.",
      ],
      [
        "2026-05-22",
        "note",
        "Plots on the upper bank",
        "【Plots 52 to 66 may run the hose on Friday from 06:30 to 08:00】. Hand watering is unrestricted.",
      ],
      [
        "2026-05-25",
        "scan",
        "Hose distributor",
        "The allotment pump is off when the cistern is empty. 〖The beekeeper's spare hive is behind the hedge〗.",
      ],
    ],
    views: [
      [
        "en",
        "For allotment 52, where can I pick up the key, what should I take and when can I use the hose?",
      ],
      [
        "en",
        "I'm signing for plot fifty-two. How do I get through the gate and what's my irrigation slot?",
      ],
      [
        "it",
        "Per l'orto 52, dove e con quale documento ritiro la chiave, e quando posso usare il tubo per irrigare?",
      ],
    ],
  },
  {
    key: "keel",
    kind: "chain",
    entries: [
      [
        "2026-01-05",
        "letter",
        "Cabane des courants",
        "【Les fragments de la barque Sans-Sillage portent la cote VX-304】. Le bordé est trop fragile pour une caisse ordinaire.",
      ],
      [
        "2026-02-10",
        "form",
        "Répartition des caisses",
        "【VX-304 voyage dans le coffre de transit Mistral】. La mousse noire ne doit pas toucher le bois.",
        ["accompanies", 0],
      ],
      [
        "2026-02-11",
        "chat",
        "Mistral",
        "Tu confirmes le prochain lieu de dépôt pour le coffre Mistral ?",
      ],
      [
        "2026-02-12",
        "chat",
        "Re",
        "【Chez le relieur, par l'entrée de la cour aux mûriers】. On laisse le chariot dehors.",
        ["replies-to", 2],
      ],
      [
        "2026-02-13",
        "letter",
        "Réception VX-340",
        "〔Le dépôt VX-340 est à la capitainerie〕. La clef se retire avec un reçu.",
      ],
      [
        "2026-04-11",
        "event",
        "Sortie Sans-Sillage",
        "Visite de la cabane. Les enfants peuvent apporter une maquette de barque.",
      ],
      ["2026-07-14", "note", "Avis de mistral", "Renoncer à la mise à l'eau en cas de rafales."],
    ],
    views: [
      [
        "fr",
        "Quelle cote et quel coffre pour les fragments de la barque Sans-Sillage, et où faut-il les déposer ?",
      ],
      [
        "fr",
        "Je dois suivre le trajet du bois de Sans-Sillage jusqu'au destinataire. Quels repères et quelle entrée dois-je chercher ?",
      ],
      [
        "en",
        "Which accession and transit chest belong to the Sans-Sillage boat fragments and where exactly do I drop them off?",
      ],
    ],
  },
  {
    key: "gloss",
    kind: "date",
    entries: [
      [
        "2026-08-08",
        "letter",
        "Stage de traduction · version courte",
        "〔Retour des glossaires le 8 octobre〕 pour l'équipe du soir.",
      ],
      [
        "2026-08-14",
        "form",
        "Stage de traduction · matin",
        "【Le groupe du matin doit déposer le glossaire avant le 6 octobre à 16 h, heure de Lisbonne】. Aucun délai postal.",
      ],
      [
        "2026-08-15",
        "chat",
        "Secrétariat",
        "Les binômes de l'après-midi peuvent utiliser la boîte bleue pour les exercices.",
      ],
      [
        "2026-08-23",
        "event",
        "Lisbonne · atelier du matin",
        "Rendez-vous à la salle des cartes pour revoir le glossaire. Apporter des crayons.",
      ],
      [
        "2026-09-26",
        "note",
        "Glossaires du stage",
        "Une version papier et une version électronique. 〖Le voisin garde mes plantes jusqu'au vingt-et-un〗.",
      ],
    ],
    views: [
      [
        "fr",
        "Quelle est la date limite avec l'heure et le fuseau pour le glossaire du groupe du matin ?",
      ],
      [
        "fr",
        "À quel moment précis faut-il rendre le lexique de notre stage de traduction matinal ?",
      ],
      [
        "pt",
        "Qual é o prazo exato e a hora local para entregar o glossário do curso de tradução da manhã?",
      ],
    ],
  },
  {
    key: "contactsheet",
    kind: "detail",
    entries: [
      [
        "2026-01-02",
        "scan",
        "Folio 83",
        "The contact sheets for the Glass Orchard portraits have pencil marks down the left side.",
      ],
      [
        "2026-01-05",
        "form",
        "Glass Orchard reproduction licence",
        "【For the class catalogue use the square crop of frame 16 and credit the portrait club】. 〖The models' expenses came from a family loan〗.",
      ],
      [
        "2026-01-07",
        "chat",
        "Can I crop it?",
        "〔The widescreen crop of frame 61 is for the foyer monitor〕. Check the licence before printing.",
      ],
      [
        "2026-01-12",
        "letter",
        "Portrait club",
        "One wall print per person, no charge if collected before the open day.",
      ],
      [
        "2026-03-18",
        "event",
        "Glass Orchard tour",
        "The exhibition guide is still at the printer.",
      ],
    ],
    views: [
      [
        "en",
        "Which frame, crop and credit does the Glass Orchard licence allow for the class catalogue?",
      ],
      ["en", "What are the print permissions for the school booklet photo from Glass Orchard?"],
      [
        "es",
        "¿Qué fotograma, formato y crédito permite la licencia de Glass Orchard para el catálogo de clase?",
      ],
    ],
  },
  {
    key: "carriage",
    kind: "revision",
    entries: [
      [
        "2025-11-04",
        "scan",
        "Depósito 328 · sillas plegables",
        "〔La fianza de 36 euros se pierde por devolución tardía〕.",
      ],
      [
        "2025-11-09",
        "chat",
        "Devolución de sillas",
        "La sede cerró antes de las cuatro aunque el cartel decía que abría hasta las seis.",
      ],
      [
        "2025-11-11",
        "letter",
        "Informe de caja",
        "Las sillas del depósito 382 siguen fuera. No se libera el pago.",
      ],
      [
        "2025-11-26",
        "letter",
        "Alegación aceptada",
        "【Expediente 328, se anula la penalización porque el local cerró antes de la hora anunciada】.",
        ["succeeds", 0],
      ],
      [
        "2025-12-01",
        "form",
        "Movimiento de saldo",
        "【Se abonan 36 euros como crédito para el próximo alquiler del expediente 328】. No es un ingreso bancario.",
        ["accompanies", 3],
      ],
      ["2026-01-03", "note", "Sillas", "Pedir una silla de muestra para elegir el color."],
    ],
    views: [
      [
        "es",
        "¿Por qué aceptaron mi reclamación por las sillas del expediente 328 y cómo me devolvieron la fianza?",
      ],
      ["es", "Al final, ¿qué pasó con los 36 euros del alquiler 328 y qué razón me dieron?"],
      [
        "fr",
        "Pourquoi le recours pour les chaises du dossier 328 a-t-il abouti et comment le dépôt a-t-il été rendu ?",
      ],
    ],
  },

  {
    key: "icebox",
    kind: "chain",
    entries: [
      [
        "2026-09-11",
        "letter",
        "River cinema fundraiser",
        "【The silent film volunteers are entered on the food rota as Night Frogs】. Keep the stall clear for the projector.",
      ],
      [
        "2026-09-12",
        "form",
        "Cool storage allocations",
        "【Night Frogs have the small icebox tagged Delta】. The large one belongs to the catering team.",
      ],
      [
        "2026-09-13",
        "chat",
        "Delta collection",
        "Can we fetch the Delta cooler from the market on the way home?",
        ["part-of-thread", 1],
      ],
      [
        "2026-09-14",
        "chat",
        "Pickup",
        "【Saturday at five from the grocer's loading bay, with a deposit of three tokens】.",
        ["replies-to", 2],
      ],
      [
        "2026-09-15",
        "event",
        "Night film picnic",
        "〔Large coolers leave the market on Friday at noon〕.",
      ],
      [
        "2026-09-20",
        "note",
        "River delta",
        "Frogs still calling at night by the old cinema. Record again after heavy rain.",
      ],
    ],
    views: [
      [
        "en",
        "What are the silent film volunteers called on the rota, which cooler is ours and what are the pickup terms?",
      ],
      [
        "en",
        "I'm doing food for the river cinema. Can you trace our crew name through to the cold box, deposit, place and time?",
      ],
      [
        "de",
        "Unter welchem Namen stehen die Stummfilmhelfer im Plan, welche Kühlbox ist es und wann, wo und gegen welches Pfand holen wir sie ab?",
      ],
    ],
  },
  {
    key: "indigo",
    kind: "date",
    entries: [
      [
        "2026-05-06",
        "event",
        "藍染め体験・初回",
        "初めての人は白い手ぬぐいを持ってきてください。〔初回は五月二十日の午後二時から〕。",
      ],
      [
        "2026-05-09",
        "letter",
        "草木染め教室のお知らせ",
        "【藍染めの補講は六月三日午前十時から、川辺の工房の二階です】。階段は建物の裏側にあります。",
      ],
      ["2026-05-12", "note", "工房の見学", "二階の展示室では織機を見られる。見学の予約は不要。"],
      ["2026-05-16", "chat", "染め物", "草木染めの講座は何色の布を使いますか。"],
      ["2026-06-01", "form", "参加費", "藍染めの補講には追加料金がかかりません。"],
    ],
    views: [
      ["ja", "藍染めの補講は何月何日の何時から、どこで受けられますか？"],
      ["ja", "欠席した染色体験の振替の日程と会場を教えて。"],
      ["en", "When and where is the make-up session for the indigo dyeing workshop?"],
    ],
  },
  {
    key: "wardrobe",
    kind: "identity",
    entries: [
      [
        "2026-03-09",
        "form",
        "Abholung von Sperrmüll",
        "Das Bücherregal kommt an die Straße. Keine Zusage für Möbel mit Spiegelglas.",
      ],
      [
        "2026-03-10",
        "chat",
        "Nilo und die Schränke",
        "〔Nilo aus dem Dachgeschoss nimmt den kleinen Schuhschrank〕.",
      ],
      [
        "2026-03-11",
        "note",
        "Kleiderkammer",
        "【Nilo vom Sozialladen holt den Spiegelschrank mit einem blauen Lastenrad am Hintertor ab】. Bitte die Türen mit Schnur sichern.",
      ],
      [
        "2026-03-13",
        "letter",
        "Lastenradverleih",
        "Wir haben auch ein rotes Rad mit zwei Kindersitzen im Bestand.",
      ],
      [
        "2026-03-15",
        "event",
        "Möbeltransport",
        "Am Dienstag kommen die Helfer für die Regale. Der Schrank bleibt bis zur Abholung drinnen.",
      ],
    ],
    views: [
      ["de", "Welcher Nilo holt den Spiegelschrank ab und woran erkenne ich ihn am Treffpunkt?"],
      [
        "de",
        "An welchem Tor und mit welchem Fahrzeug soll der Mann vom Sozialladen den großen Schrank übernehmen?",
      ],
      ["fr", "Quel Nilo vient chercher l'armoire à miroir, à quel endroit et avec quel véhicule ?"],
    ],
  },
  {
    key: "atlas",
    kind: "join",
    entries: [
      [
        "2026-02-07",
        "letter",
        "Curso de cartografia naval",
        "【O exame oral decorre no gabinete 3C do edifício do Farol】. Não é preciso levar o atlas.",
      ],
      [
        "2026-02-08",
        "event",
        "Cartografia · prova escrita",
        "〔A prova escrita é na sala 2B do edifício do Parque〕.",
      ],
      [
        "2026-02-15",
        "note",
        "Material de consulta",
        "Biblioteca fechada para inventário na última semana de fevereiro.",
      ],
      [
        "2026-02-16",
        "form",
        "Serviços académicos",
        "【Candidatos ao exame oral de cartografia apresentam o passe de estudante e a declaração de embarque】. Aceitamos cópia digital da declaração.",
      ],
      [
        "2026-02-19",
        "chat",
        "Exames",
        "Perdi o cartão de leitor do ano passado. Será que faz falta?",
      ],
      [
        "2026-03-09",
        "scan",
        "Cartografia urbana",
        "O seminário do edifício do Farol mudou de professor.",
      ],
    ],
    views: [
      ["pt", "Onde é a prova oral de cartografia naval e que documentos tenho de apresentar?"],
      [
        "pt",
        "Vou fazer o oral sobre cartas de navegação. Qual é o gabinete e que comprovativos devo levar?",
      ],
      ["es", "¿Dónde es el oral de cartografía naval y qué documentos debo presentar?"],
    ],
  },
  {
    key: "fable",
    kind: "detail",
    entries: [
      [
        "2026-06-15",
        "letter",
        "Konkurs opowiadań · Piórko",
        "【Anonimowe opowiadanie trzeba wysłać w pliku ODT z godłem zamiast nazwiska】. Dane autora trafiają na osobny formularz.",
      ],
      [
        "2026-06-16",
        "form",
        "Piórko · przekład",
        "〔Tłumaczenie wysyłamy w pliku PDF z pełnym imieniem i nazwiskiem〕.",
      ],
      ["2026-06-17", "chat", "Godło", "Czy możemy użyć tego samego znaku w obu kategoriach?"],
      [
        "2026-06-19",
        "note",
        "Teksty do poprawy",
        "Sprawdzić zakończenie bajki przed zgłoszeniem do konkursu.",
      ],
      [
        "2026-06-21",
        "scan",
        "Regulamin festiwalu",
        "Wręczenie nagród odbędzie się po spotkaniu z ilustratorem.",
      ],
    ],
    views: [
      ["pl", "W jakim formacie i pod jakim podpisem wysłać opowiadanie na konkurs Piórko?"],
      ["pl", "Jak zachować anonimowość w kategorii prozy i jaki typ pliku przyjmują?"],
      ["en", "For the Piórko short story competition, what file type and signature do I need?"],
    ],
  },
  {
    key: "arcade",
    kind: "revision",
    entries: [
      [
        "2026-04-02",
        "form",
        "Percorso dei mosaici · prenotazione",
        "〔L'ingresso al chiostro richiede il biglietto completo anche per i residenti〕.",
      ],
      [
        "2026-04-08",
        "letter",
        "Accordo con il quartiere",
        "【Per il percorso dei mosaici ora basta la tessera di residente, ma solo per la prima visita del mese】.",
        ["succeeds", 0],
      ],
      [
        "2026-04-09",
        "chat",
        "Accesso al chiostro",
        "Posso accompagnare il gruppo se porto il cane al guinzaglio?",
      ],
      [
        "2026-04-11",
        "scan",
        "Museo dei vetri",
        "Ingresso gratuito ogni mercoledì per chi abita nel centro storico.",
      ],
      [
        "2026-04-19",
        "event",
        "Visita ai mosaici",
        "L'itinerario con la guida va prenotato separatamente.",
      ],
    ],
    views: [
      [
        "it",
        "Con il nuovo accordo, a quale condizione basta la tessera di residente per il percorso dei mosaici?",
      ],
      [
        "it",
        "Abito nel quartiere. Come funziona l'agevolazione mensile per entrare al chiostro dei mosaici?",
      ],
      ["de", "Wann reicht laut neuer Vereinbarung der Anwohnerausweis für den Mosaikrundgang?"],
    ],
  },
  {
    key: "anise",
    kind: "identity",
    entries: [
      [
        "2026-11-07",
        "letter",
        "طلبات المقهى",
        "〔طلب المدرسة أربع صوان من كعك التمر〕. التوصيل إلى الباب الرئيسي.",
      ],
      [
        "2026-11-08",
        "chat",
        "فطور فريق التجديف",
        "【اتفقنا مع المخبز على ست صوان من فطائر الزعتر لفريق التجديف، والتسليم عند باب المرسى】.",
      ],
      ["2026-11-09", "note", "رحلة المرسى", "إحضار الماء قبل وصول فريق المدرسة."],
      ["2026-11-11", "form", "تأكيد الحجز", "لا تشمل أجرة القارب وجبة الفطور."],
      ["2026-11-14", "event", "نشاط المدرسة", "يبدأ سباق التجديف بعد الفطور مباشرة."],
    ],
    views: [
      ["ar", "كم صينية طلبنا لفطور فريق التجديف، وماذا فيها وأين نستلمها؟"],
      ["ar", "ما تفاصيل اتفاق المخبز لوجبة لاعبي القوارب الصباحية؟"],
      [
        "en",
        "How many trays, which pastries and where do we take delivery for the rowing team's breakfast?",
      ],
    ],
  },
  {
    key: "route",
    kind: "date",
    entries: [
      [
        "2026-09-03",
        "event",
        "Bakfiets naar de boekbinder",
        "Het boek moet op dinsdagochtend bij de binder zijn. De kaft is al ingepakt.",
      ],
      [
        "2026-09-04",
        "form",
        "Bakfiets · proefrit",
        "〔De proefrit begint vrijdag om half tien aan de kade〕.",
      ],
      [
        "2026-09-08",
        "letter",
        "Definitieve reservering 44",
        "【De huurbakfiets voor de boekbinder staat op 15 september vanaf 08.15 uur klaar bij de oostpoort】. Toon de bevestiging.",
      ],
      [
        "2026-09-13",
        "note",
        "Inbinden",
        "Liever linnen dan papier voor het omslag. 〖De naam van de schenker staat op de binnenkant〗.",
      ],
      ["2026-09-14", "chat", "Ophalen vrijdag", "Bij de kade vind je de verhuurder."],
    ],
    views: [
      ["nl", "Wanneer en waar kan ik de huurbakfiets voor de boekbinder ophalen?"],
      ["nl", "Wat staat er in reservering 44 over de afhaaldag, het tijdstip en de poort?"],
      [
        "es",
        "¿En qué fecha, a qué hora y dónde recojo la bicicleta de carga para ir al encuadernador?",
      ],
    ],
  },

  {
    key: "loft",
    kind: "join",
    entries: [
      [
        "2026-03-12",
        "form",
        "Casa del Brezo · contrato de dos semanas",
        "【La estancia en Casa del Brezo admite un gato si depositamos 45 euros para limpieza】. La salida es antes de las once.",
      ],
      [
        "2026-03-13",
        "scan",
        "Apartamentos del Hinojo",
        "〔No se admiten animales salvo perros de asistencia〕.",
      ],
      [
        "2026-03-15",
        "letter",
        "Guía de la Casa del Brezo",
        `Gracias por elegir la casa durante la restauración de vuestro piso. La parada del tranvía queda al lado del puesto de revistas. Si llegáis con mucho equipaje, la rampa de la calle lateral conduce al ascensor sin pasar por las escaleras de la entrada.

Al entrar, empujad la hoja de madera hacia dentro hasta que el pestillo quede a la altura de la marca. Las llaves pequeñas abren la puerta de la azotea y el cuarto de las bicicletas. La llave plana abre el buzón. El timbre del rellano está desconectado durante las obras y el mensajero puede dejar los paquetes en la tienda.

La despensa contiene aceite, sal y arroz. Cada tarro lleva una fecha escrita debajo de la tapa. El café está en la caja roja. Las ollas de hierro funcionan en la placa de inducción, pero las de barro son solo para el horno. El interruptor de la campana está dentro del armario estrecho.

Las persianas del dormitorio dan al jardín común. Los sábados hay una clase de gimnasia en el patio y a veces empieza temprano. Si preferís trabajar en silencio, el escritorio del fondo mira a la biblioteca y recibe sol por la tarde. La lámpara de pie necesita unos segundos para encenderse.

La lavandería se comparte con otros dos pisos. Cada vecino apunta su turno en la hoja de la pared y deja la puerta entornada al salir. No se permite tender prendas sobre la barandilla exterior. En el cajón hay pinzas y una malla para la ropa pequeña. El detergente va en el compartimento izquierdo.

Los residuos de vidrio se llevan al contenedor de la plaza al final de la calle. El cubo marrón queda junto al patio de las bicicletas. La comunidad pide que el cartón se pliegue antes de dejarlo en el contenedor azul para que no se atasque la tapa.

La farmacia de guardia está en la manzana del mercado. Para comprar fruta es mejor esperar al miércoles, cuando vienen los productores del valle. El puesto de flores entrega a domicilio. Cerrad la ventana de la cocina antes de salir si hay previsión de viento.

Sobre la llegada con animales al alojamiento temporal, la persona que os espera tiene la carpeta de admisión. 【La cartilla de vacunación del gato se entrega a la conserje del patio antes de subir al piso】. El documento se devuelve en el momento. 〖La propietaria está vendiendo su colección de grabados para pagar las obras〗.`,
      ],
      [
        "2026-03-17",
        "chat",
        "La conserje",
        "¿Podría recibir el paquete de los libros hasta que lleguemos?",
      ],
      [
        "2026-03-18",
        "note",
        "Dos semanas fuera",
        "Comprar arena para el gato y llevar su cepillo.",
      ],
    ],
    views: [
      [
        "es",
        "¿Qué depósito hace falta para llevar al gato a Casa del Brezo y a quién le enseño la cartilla al llegar?",
      ],
      [
        "es",
        "En el piso temporal, ¿cuánto cobran por el animal y qué trámite hago antes de subir?",
      ],
      [
        "fr",
        "Pour notre chat à Casa del Brezo, quel dépôt faut-il payer et à qui remettre le carnet avant de monter ?",
      ],
    ],
  },
  {
    key: "drift",
    kind: "chain",
    entries: [
      [
        "2025-03-17",
        "scan",
        "Carnet de route",
        "【Le train de nuit vers l'observatoire des Forges correspond au dossier NK-97】.",
      ],
      [
        "2025-03-19",
        "letter",
        "NK-97 amendments",
        "【Your connecting shuttle is run by the lantern association under reference LI-508】. Rail tickets are separate.",
        ["accompanies", 0],
      ],
      [
        "2025-03-22",
        "chat",
        "LI-508",
        "¿En qué reloj nos fijamos para coger la lanzadera después del tren?",
      ],
      [
        "2025-03-23",
        "chat",
        "Horario de recogida",
        "【A las 06:20 según la hora local de la estación de llegada, junto a la torre del reloj】.",
        ["replies-to", 2],
      ],
      [
        "2025-03-24",
        "event",
        "Concert des Forges",
        "〔Départ de la navette à 06:40 pour le concert〕.",
      ],
      [
        "2025-04-01",
        "note",
        "Lantern making",
        "Borrow the observatory's photographs for a paper lamp workshop.",
      ],
    ],
    views: [
      [
        "fr",
        "Quels dossiers suivre du train de nuit des Forges à la navette, et à quelle heure locale et où est le rendez-vous ?",
      ],
      [
        "en",
        "Trace my night train to the Forges observatory through to the shuttle. Which two references, meeting point and clock apply?",
      ],
      [
        "es",
        "Para el tren nocturno al observatorio de Forges, ¿qué dos referencias tengo y dónde y a qué hora local recojo la lanzadera?",
      ],
    ],
  },
  {
    key: "detour",
    kind: "withdrawn",
    entries: [
      [
        "2026-09-08",
        "form",
        "Guide induction",
        "The temporary access arrangement is in a separate letter. Please discard earlier versions.",
      ],
      [
        "2026-09-09",
        "letter",
        "Sunken court guide key safe",
        "The courtyard is open during tours. 〔The retired code was poplar eleven〕.",
      ],
      [
        "2026-09-16",
        "scan",
        "Key rotation for the underground court",
        "〖The new access phrase is strawflower fifteen〗.",
        "removed",
      ],
      [
        "2026-09-17",
        "note",
        "Tours",
        "The guide must request access separately. No code has been posted in the foyer.",
      ],
      ["2026-09-19", "event", "Courtyard meeting", "A talk about the history of the key safe."],
    ],
    views: [
      ["en", "What is the new key safe phrase for the guides in the sunken courtyard?"],
      ["en", "After the rotation, which words let me retrieve the underground court key?"],
      ["de", "Wie lautet das neue Kennwort für den Schlüsseltresor der Führungen im tiefen Hof?"],
    ],
  },
  {
    key: "film",
    kind: "withdrawn",
    entries: [
      [
        "2026-04-11",
        "note",
        "Animação em película",
        "A experiência do laboratório foi filmada sem som.",
      ],
      [
        "2026-04-15",
        "chat",
        "Revelação das bobinas",
        "Em que armário está o negativo original da experiência sem som?",
      ],
      [
        "2026-04-16",
        "chat",
        "Identificação do negativo",
        "〖No armário catorze, gaveta das marés〗.",
        "deleted",
      ],
      [
        "2026-04-22",
        "form",
        "Cópia de visionamento",
        "〔A cópia digital da animação fica na sala de projetos〕.",
      ],
      [
        "2026-05-11",
        "scan",
        "Prateleiras do laboratório",
        "O inventário de abril ainda não foi entregue.",
      ],
    ],
    views: [
      ["pt", "Onde foi guardado o negativo original da animação sem som?"],
      ["pt", "Sabes o número do armário e qual a gaveta para a película do laboratório?"],
      [
        "en",
        "Which cabinet and drawer contain the original negative of the silent animation experiment?",
      ],
    ],
  },
  {
    key: "rain",
    kind: "absent",
    entries: [
      [
        "2026-04-03",
        "note",
        "Yağış ölçümü",
        "〔Kuzey bahçesinde mart toplamı 38 milimetre〕. Güneydeki cihazın kapakları kırılmış.",
      ],
      [
        "2026-04-04",
        "letter",
        "Güney bahçesi",
        "Mart ayına ait kayıtlar kayıp. Ölçer nisan başında değiştirildi.",
      ],
      ["2026-05-03", "form", "Güneyde nisan verisi", "〔Nisan yağış toplamı 42 milimetre〕."],
      ["2026-05-09", "chat", "Bahçe toplantısı", "Yağmur suyunu hangi depoda biriktireceğiz?"],
    ],
    views: [
      ["tr", "Güney bahçesindeki mart ayı toplam yağış miktarı kaç milimetreydi?"],
      ["tr", "Martta güneydeki ölçer tam olarak ne kadar yağmur kaydetti?"],
      ["en", "What was the March rainfall total in millimetres for the south garden?"],
    ],
  },
  {
    key: "canopy",
    kind: "absent",
    entries: [
      [
        "2026-08-01",
        "letter",
        "Skogtaket · nattevakt",
        "〔Inga har sagt ja til vakten på fredag〕. Det mangler fortsatt noen på lørdag.",
      ],
      [
        "2026-08-02",
        "event",
        "Vaktliste",
        "Skogtaket trenger en nattevakt på lørdag etter konserten.",
      ],
      [
        "2026-08-03",
        "chat",
        "Jeg kan kanskje",
        "〔Ola vurderer lørdagsvakten hvis toget kommer tidsnok〕. Vi må vente på bekreftelse.",
      ],
      ["2026-08-04", "note", "Skogtaket", "Ingen bekreftelse på lørdagen ennå."],
    ],
    views: [
      ["no", "Hvem bekreftet nattevakten på Skogtaket lørdag etter konserten?"],
      ["no", "Har vi et sikkert navn på den som skal passe på natt til søndag?"],
      ["es", "¿Quién confirmó el turno de noche del sábado después del concierto de Skogtaket?"],
    ],
  },
  {
    key: "mural",
    kind: "absent",
    entries: [
      [
        "2026-05-22",
        "form",
        "Marsh wall application",
        "〔The requested grant is 850 credits for lime plaster〕.",
      ],
      [
        "2026-06-02",
        "letter",
        "Funding panel",
        "The regional panel will decide on the mural after the inspection.",
      ],
      [
        "2026-06-17",
        "chat",
        "A good sign",
        "〔The artist thinks we will get the entire amount〕. This is a guess.",
      ],
      [
        "2026-06-22",
        "scan",
        "Mural appeal",
        "The application cleared the eligibility review. The panel has yet to assign funds.",
      ],
      [
        "2026-07-03",
        "note",
        "Mural finances",
        "The community appeal raised 260 credits separately.",
      ],
    ],
    views: [
      ["en", "How many credits did the regional panel actually award for the Marsh wall mural?"],
      ["en", "Can you find the final grant amount for the lime plaster project?"],
      [
        "it",
        "Quanti crediti ha davvero assegnato la commissione regionale al murale di Marsh wall?",
      ],
    ],
  },
  {
    key: "podcast",
    kind: "withdrawn",
    entries: [
      ["2026-08-18", "chat", "등대 방송", "녹음 파일을 편집자에게 전달해 주세요."],
      [
        "2026-08-19",
        "letter",
        "등대 방송 편집자 변경",
        "〔이전 편집자는 수민입니다〕. 새 담당자는 내일 알려 드립니다.",
      ],
      ["2026-08-20", "form", "등대 방송 후임 편집자", "〖새 편집자는 다온입니다〗.", "removed"],
      ["2026-08-21", "note", "방송 제작", "이번 달에는 등대 이야기를 두 편 만들기로 했다."],
    ],
    views: [
      ["ko", "등대 방송의 새 편집자는 누구인가요?"],
      ["ko", "수민 다음으로 녹음 파일 편집을 맡은 사람 이름을 알려 줘."],
      ["en", "Who replaced Sumin as editor of the lighthouse podcast?"],
    ],
  },
];
