// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { places } from "../../src/app/navigator.js";
import type { Journey } from "../journey.js";

export const shellJourneys: readonly Journey[] = [
  {
    id: "shell-places",
    title: "Visit every place in the sidebar",
    areas: ["shell"],
    starts: "library",
    async run(stage) {
      for (const place of places) {
        await stage.click(`sidebar-place-${place}`);
        await stage.see(`sidebar-place-${place}`);
        const { nodes } = await stage.look();
        const selected = nodes.filter(
          (node) => node.kind === "navItem" && node.props?.["selected"],
        );
        if (selected.length !== 1 || selected[0]?.name !== `sidebar-place-${place}`)
          throw new Error(`The sidebar does not show ${place} as open.`);
        if (nodes.some((node) => node.name === "runtime-error"))
          throw new Error(`Opening ${place} failed.`);
        await stage.picture(place);
      }
    },
  },
];
