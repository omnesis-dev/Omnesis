// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { ui, type Children } from "../runtime/element.js";

/** What a model wrote about the picture of a document. */
export const pictureCaption = z.looseObject({ text: z.string(), model: z.string() });
export type PictureCaption = z.infer<typeof pictureCaption>;

/** A description in a section of its own, so it never reads as text of the document. */
export const captionNote = (caption: PictureCaption | null | undefined): Children =>
  caption?.text.trim()
    ? ui.group(
        { key: "caption", name: "document-image-description", title: "Image description" },
        ui.text({ key: "text", text: caption.text, selectable: true }),
        ui.text({
          key: "author",
          style: "caption",
          tone: "secondary",
          text: `Written by AI (${caption.model}). It can be wrong.`,
        }),
      )
    : undefined;
