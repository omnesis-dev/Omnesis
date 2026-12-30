// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { ui, type Children } from "../runtime/element.js";

/** What a model wrote about the picture of a document. */
export const pictureCaption = z.looseObject({ text: z.string(), model: z.string() });
export type PictureCaption = z.infer<typeof pictureCaption>;

const TITLE = "Image description";
const author = ({ model }: PictureCaption): string => `Written by AI (${model}). It can be wrong.`;

/** A description in a section of its own, so it never reads as text of the document. */
export const captionNote = (caption: PictureCaption | null | undefined): Children =>
  caption?.text.trim()
    ? ui.group(
        { key: "caption", name: "document-image-description", title: TITLE },
        ui.text({ key: "text", text: caption.text, selectable: true }),
        ui.text({ key: "author", style: "caption", tone: "secondary", text: author(caption) }),
      )
    : undefined;

/** The same below a picture in a list, as small as the words around it. */
export const smallCaptionNote = (caption: PictureCaption | null | undefined): Children =>
  caption?.text.trim()
    ? ui.stack(
        { key: "caption", name: "document-image-description", gap: "none" },
        ui.text({ key: "title", style: "caption", tone: "secondary", text: TITLE }),
        ui.text({ key: "text", style: "caption", text: caption.text, selectable: true }),
        ui.text({ key: "author", style: "caption", tone: "secondary", text: author(caption) }),
      )
    : undefined;
