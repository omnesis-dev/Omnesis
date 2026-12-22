// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readGuide, type SourceDescriptor } from "../../library/descriptors.js";
import { ui, type Children } from "../../runtime/element.js";
import { codeCard } from "../devices/code-card.js";
import { DevicePairing } from "../devices/pairing.js";
import type { App } from "../../app/app.js";

/** How to set up a source that an app or an extension of its own collects. */
export function companionGuide(
  app: App,
  descriptor: SourceDescriptor,
  pairing: DevicePairing | undefined,
  pair: (pairing: DevicePairing) => void,
): Children {
  const guide = readGuide(descriptor);
  const open = (url: string): void => app.run(app.call("openUrl", { url }));
  if (!guide) {
    return ui.statusCard({
      name: "source-guide-unavailable",
      kind: "info",
      title: "Set this up from your browser",
      message: "This source is connected from its own app. Your library’s page shows the steps.",
      actions: ui.button({
        name: "source-guide-portal",
        title: "Open in browser",
        symbol: "external",
        style: "suggested",
        onActivate: () =>
          open(
            new URL(
              `/portal/sources/add/${encodeURIComponent(descriptor.id)}`,
              app.library.api.connection.url,
            ).href,
          ),
      }),
    });
  }
  const companion = guide.pairing;
  return [
    ui.stack(
      { gap: "normal" },
      ui.text({ name: "source-guide-title", text: guide.title, style: "heading" }),
      guide.paragraphs.map((text, index) => ui.text({ key: index, text })),
      guide.note && ui.text({ text: guide.note, tone: "secondary" }),
    ),
    ui.stack(
      { direction: "horizontal", gap: "normal", wrap: true },
      (guide.links ?? []).map((link, index) =>
        ui.button({
          name: `source-guide-link-${index}`,
          title: link.label,
          symbol: "external",
          ...(index === 0 ? { style: "suggested" as const } : {}),
          onActivate: () => open(link.url),
        }),
      ),
    ),
    companion && [
      ui.stack(
        { gap: "tight" },
        ui.text({ name: "source-guide-pairing", text: companion.label, style: "heading" }),
        ui.text({
          tone: "secondary",
          text: "Open its settings and enter your library’s address and the code shown here.",
        }),
      ),
      pairing
        ? codeCard(app, pairing)
        : ui.button({
            name: "inline-pairing-create",
            title: "Show a pairing code",
            symbol: "key",
            onActivate: () => pair(new DevicePairing(app, { kind: companion.deviceKind })),
          }),
    ],
  ];
}
