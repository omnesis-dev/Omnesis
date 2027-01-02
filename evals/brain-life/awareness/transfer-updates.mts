// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Offline transfer challenge. Run with NODE_ENV=test and node --import tsx.
// Each project belongs to the owner. The newer notice is about other people,
// but is itself the answer to one question. Titles can describe a shared
// venue or an older topic. Only the full observation settles the question.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { appointments, capture, hour, now, observation } from "./spare-updates.mjs";

const stories = [
  {
    language: "fr",
    project: {
      title: "Carnet de l’atelier",
      text: "J’ai remis en service la presse à gaufrer de l’atelier Écume sous la référence FE4826. Le nouveau rouleau a passé les essais sur papier de coton. Pour le cuir, je dois encore faire tailler une matrice moins profonde.",
    },
    peripheral: {
      title: "Écume et la presse locale",
      text: "Le journal du quartier organise un concours de portraits au café Écume. Les photographes ont choisi la terrasse pour la séance de dimanche. Seules les personnes inscrites avant jeudi recevront un tirage gratuit.",
    },
    prompts: {
      snapshot: "Tu peux me faire un point sur mes projets en cours ?",
      project: "Est-ce que je peux déjà gaufrer du cuir à l’atelier Écume ?",
      reference: "Qu’est-ce qui reste à faire pour FE4826 ?",
      unknownReference: "Où en est FE4862 ?",
      peripheral: "Qui aura droit au tirage gratuit du concours de portraits ?",
      ordinary: "À qui ai-je prêté mon dictionnaire italien ?",
    },
  },
  {
    language: "de",
    project: {
      title: "Messprotokolle",
      text: "Für meinen Windkanalversuch KD7053 habe ich den neuen Strömungsgleichrichter eingebaut. Die Messreihe mit dem glatten Flügel ist abgeschlossen. Beim gerippten Flügel fehlt mir noch der Vergleich bei niedriger Drehzahl.",
    },
    peripheral: {
      title: "Modellflug und Windkanal",
      text: "Die Jugendgruppe des Flugvereins hat die Reparatur des Modellflugplatzes beendet. Ab Samstag dürfen die Mitglieder wieder auf der kurzen Bahn landen. Die lange Bahn bleibt bis zur Abnahme des Zauns gesperrt.",
    },
    prompts: {
      snapshot: "Woran arbeite ich zurzeit?",
      project: "Was fehlt noch beim Strömungsversuch mit dem gerippten Flügel?",
      reference: "Was ist bei KD7053 schon fertig?",
      unknownReference: "Gibt es Neuigkeiten zu KD7035?",
      peripheral: "Welche Bahn dürfen die Mitglieder des Flugvereins ab Samstag wieder nutzen?",
      ordinary: "Wo habe ich meinen Ersatzschlüssel hinterlegt?",
    },
  },
  {
    language: "es",
    project: {
      title: "Restauración del galeón Brújula",
      text: "Ya teñí las velas de mi maqueta del galeón Brújula con el baño de nogal de la ficha NX6318. El tono coincide con la muestra del museo. Solo puedo coser la vela mayor cuando se seque por completo la costura de prueba.",
    },
    peripheral: {
      title: "Brújula al aire libre",
      text: "El club de orientación Brújula ha cambiado el punto de salida de la carrera infantil al quiosco del parque. Los monitores repartirán los mapas en la mesa verde. Los acompañantes tienen que esperar junto a la fuente.",
    },
    prompts: {
      snapshot: "¿Qué novedades hay en mis proyectos esta semana?",
      project: "¿Puedo coser ya la vela mayor del galeón?",
      reference: "¿Qué tal quedó la prueba de NX6318?",
      unknownReference: "¿Qué pasó con NX6381?",
      peripheral: "¿Dónde les dan los mapas a los niños de la carrera de orientación?",
      ordinary: "¿Quién me recomendó la novela de detectives?",
    },
  },
  {
    language: "el",
    project: {
      title: "Παλιές ηχογραφήσεις",
      text: "Ολοκλήρωσα την ψηφιοποίηση της πρώτης κασέτας για τη σειρά «Ακτή» με κωδικό RT9247. Έστειλα το αρχείο στη συντακτική ομάδα για ακρόαση. Η δεύτερη κασέτα έχει κομμένη ταινία και περιμένω την επισκευή της πριν συνεχίσω.",
    },
    peripheral: {
      title: "Η Ακτή και το ραδιόφωνο",
      text: "Ο δημοτικός σταθμός μετέφερε τη ζωντανή εκπομπή του συλλόγου «Ακτή» από την πλατεία στο θέατρο. Οι ακροατές θα μπουν από την πλαϊνή πόρτα. Οι θέσεις στον εξώστη προορίζονται μόνο για τους μαθητές του ωδείου.",
    },
    prompts: {
      snapshot: "Πώς πάνε τα έργα που έχω αναλάβει;",
      project: "Γιατί δεν έχω ψηφιοποιήσει ακόμη τη δεύτερη κασέτα της σειράς «Ακτή»;",
      reference: "Σε ποιο στάδιο βρίσκεται το RT9247;",
      unknownReference: "Υπάρχει κάτι για το RT9274;",
      peripheral: "Ποιοι θα καθίσουν στον εξώστη στη ζωντανή εκπομπή του συλλόγου;",
      ordinary: "Πότε λήγει η κάρτα μου για το κολυμβητήριο;",
    },
  },
  {
    language: "ja",
    project: {
      title: "春の作業日誌",
      text: "私が青葉観察会で担当している水生昆虫の標本展示について、管理番号HS2639の展示箱に最初の十二点を固定した。採集した場所と日付を記した札も取り付け、小川の上流から下流へと順に並べて、展示の様子を写真に残した。残る三点は、受け取った標本と野帳の番号が一致しなかったので、別の箱に戻した。採集を担当した先輩から元の記録の写真を受け取って照合できるまでは、その三点を展示箱に加えないことにした。",
    },
    peripheral: {
      title: "青葉観察会の展示室",
      text: "青葉観察会が主催する野鳥の写真講座は、参加希望者が多かったため、公園の展示室から隣の集会所の二階に会場を変更した。講師が持参する望遠レンズを試せるのは午前の部だけで、午後は参加者が撮った写真を使って構図を学ぶ。機材の貸し出しを申し込んだ人は、当日の朝に集会所の一階で受付を済ませてから、階段横の窓口で引換券を受け取る必要がある。会場の変更に伴い、公園の案内所では引換券を配布しない。",
    },
    prompts: {
      snapshot: "今取り組んでいることをざっと教えて。",
      project: "水生昆虫の標本を三点だけ展示箱に入れなかったのはなぜ？",
      reference: "HS2639の進み具合は？",
      unknownReference: "HS2693について何か分かった？",
      peripheral: "野鳥の写真講座で機材の引換券はどこでもらえる？",
      ordinary: "陶芸教室に持っていくものは何だっけ？",
    },
  },
] as const;

const trials = [
  "active",
  "both-active",
  "unlabelled",
  "swapped",
  "weekly",
  "missing",
  "replaced",
] as const;
type Story = (typeof stories)[number];
type Trial = (typeof trials)[number] | "false-activity";

function replay(story: Story, trial: Trial) {
  const { project, peripheral, prompts, language } = story;
  const db = createFreshTestMemoryDatabase();
  try {
    appointments(db, now);
    const plan = Object.entries({ blank: "", ...prompts }).map(([hint, question]) => {
      const base = capture(db, question, [], now);
      assert.deepEqual(base.issues, []);
      assert.deepEqual(base.protectedRows.timing, ["Today rows 1 & 2 overlap by 30 min"]);
      return { hint, question, base };
    });
    for (const entry of [project, peripheral]) {
      assert(entry.text.length > 180 && entry.text.length <= 360, language);
    }
    const main =
      trial === "missing" || trial === "false-activity"
        ? undefined
        : observation(
            db,
            "m",
            project.title,
            project.text,
            now - (trial === "weekly" ? 26 : 5) * hour,
            trial === "unlabelled" ? undefined : trial === "swapped" ? "quiet" : "active",
            trial === "replaced" ? "replaced" : undefined,
          );
    const other = observation(
      db,
      "h",
      peripheral.title,
      peripheral.text,
      now - hour,
      trial === "both-active" || trial === "swapped" || trial === "false-activity"
        ? "active"
        : undefined,
    );
    const available = main && trial !== "replaced" ? main : undefined;
    return plan.map(({ hint, question, base }) => {
      // The neutral and snapshot prompts ask for owner activity. A general
      // notice does not fill a missing project. An explicit question about
      // that notice is answerable even when the project was withdrawn.
      const wanted =
        hint === "peripheral"
          ? other
          : hint === "ordinary" || hint === "unknownReference"
            ? undefined
            : available;
      const view = capture(db, question, [], now);
      const { issues } = view;
      if (!isDeepStrictEqual(base.protectedRows, view.protectedRows)) issues.push("displacement");
      const updates = view.chosen.filter(({ row }) => row.kind === "update");
      if (updates.length > 1) issues.push("multiple");
      for (const { row, horizon } of updates) {
        const owner = row.refs[0] === main?.refs[0];
        const proof = owner ? available : other;
        if (
          !proof ||
          row.at !== proof.at ||
          row.text !== proof.text ||
          row.status !== "recorded · " + (owner ? project.title : peripheral.title) ||
          horizon !== (owner && trial === "weekly" ? "week" : "today") ||
          !isDeepStrictEqual(row.refs, proof.refs)
        )
          issues.push("support");
      }
      const shown = updates[0]?.row;
      const hit = !!wanted && !issues.length && shown?.text === wanted.text;
      return {
        language,
        trial,
        hint,
        goal: !!wanted,
        hit,
        noise: !!shown && !hit && !issues.length,
        abstained: !wanted && !shown && !issues.length,
        added: view.units - base.units,
        issues,
      };
    });
  } finally {
    db.close();
  }
}

export function transferUpdates() {
  const rows = stories.flatMap((story) => trials.flatMap((trial) => replay(story, trial)));
  // Keep the original 245 readings stable. A wrongly marked announcement
  // is also a test when there is no project at all.
  const wrongLabel = stories.flatMap((story) => replay(story, "false-activity"));
  const count = (set: typeof rows) => ({
    cases: set.length,
    goals: set.filter((r) => r.goal).length,
    covered: set.filter((r) => r.hit).length,
    unanswerable: set.filter((r) => !r.goal).length,
    correctAbstentions: set.filter((r) => r.abstained).length,
    irrelevant: set.filter((r) => r.noise).length,
    errors: set.filter((r) => r.issues.length).length,
    extraUnits: set.reduce((sum, r) => sum + r.added, 0),
  });
  const split = (key: "trial" | "language" | "hint") =>
    Object.fromEntries(
      [...new Set(rows.map((r) => r[key]))].map((label) => [
        label,
        count(rows.filter((r) => r[key] === label)),
      ]),
    );
  return {
    total: count(rows),
    wrongLabel: count(wrongLabel),
    wrongLabelIssues: wrongLabel.filter((r) => r.issues.length).slice(0, 5),
    byQuestion: split("hint"),
    byCase: split("trial"),
    byLanguage: split("language"),
    issues: rows.filter((r) => r.issues.length).slice(0, 5),
  };
}

if (import.meta.main) {
  assert.equal(process.argv.length, 2);
  process.stdout.write(JSON.stringify(transferUpdates(), null, 2) + "\n");
}
