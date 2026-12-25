// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { htmlToMarkdown } from "@omnesis/core";
import { decodeEntities, text } from "./values.js";

/** One thing drawn on a map: a pin, a line or a shape. */
export interface KmlPlace {
  /** The layers it sits in, outermost first. */
  layers: string[];
  name: string | null;
  note: string | null;
  address: string | null;
  /** Its position, or where a line or shape starts. */
  latitude: number | null;
  longitude: number | null;
}

export interface KmlMap {
  name: string | null;
  note: string | null;
  places: KmlPlace[];
}

/** An open element, with the text of the children that describe it. */
interface Element {
  tag: string;
  text: string;
  fields: Map<string, string>;
  /** A placemark's own columns, for a map made from a spreadsheet. */
  data: Array<{ name: string; value: string }>;
  /** The `name` a `Data` element carries as an attribute. */
  label: string | null;
}

/** CDATA, a comment, a tag, or the text between them. */
const TOKENS = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<(\/?)([\w:.-]+)([^<>]*)>|([^<]+)/gu;
const DESCRIBED = new Set(["document", "folder", "placemark"]);
const DESCRIPTIVE = new Set(["name", "description", "address"]);
/** Where My Maps lists the addresses of a pin's photos. */
const MEDIA_COLUMN = "gx_media_links";

/** A description as one line of text. My Maps writes them as HTML. */
function noteText(html: string | undefined): string | null {
  if (!html) return null;
  const words = /<[a-z]/iu.test(html) ? htmlToMarkdown(html.replace(/<img\b[^>]*>/giu, "")) : html;
  return text(words.replace(/\s+/gu, " "));
}

/** The first `longitude,latitude[,altitude]` of a coordinate list. */
function firstPoint(coordinates: string | undefined): [number, number] | null {
  const [longitude, latitude] = (coordinates?.trim().split(/\s+/u)[0] ?? "").split(",").map(Number);
  return longitude !== undefined &&
    latitude !== undefined &&
    Number.isFinite(longitude) &&
    Number.isFinite(latitude)
    ? [longitude, latitude]
    : null;
}

function readPlacemark(placemark: Element, layers: string[]): KmlPlace {
  const point = firstPoint(placemark.fields.get("coordinates"));
  const columns = placemark.data
    .filter((column) => column.name !== MEDIA_COLUMN && column.value)
    .map((column) => `${column.name}: ${column.value}`)
    .join(", ");
  return {
    layers,
    name: text(placemark.fields.get("name")),
    note: noteText(placemark.fields.get("description")) ?? text(columns),
    address: text(placemark.fields.get("address")),
    latitude: point?.[1] ?? null,
    longitude: point?.[0] ?? null,
  };
}

/** Read a KML file, or `null` when the text is not one. */
export function readKml(kml: string): KmlMap | null {
  const map: KmlMap = { name: null, note: null, places: [] };
  const open: Element[] = [];
  let isKml = false;

  const close = (element: Element): void => {
    const parent = open.at(-1);
    const placemark = open.findLast((each) => each.tag === "placemark");
    const { tag } = element;
    if (DESCRIPTIVE.has(tag) && parent && DESCRIBED.has(parent.tag)) {
      parent.fields.set(tag, element.text);
    } else if (tag === "coordinates" && placemark && !placemark.fields.has(tag)) {
      placemark.fields.set(tag, element.text);
    } else if (tag === "value" && parent?.tag === "data" && placemark) {
      placemark.data.push({ name: parent.label ?? "", value: element.text.trim() });
    } else if (tag === "placemark") {
      const layers = open
        .filter((each) => each.tag === "folder")
        .map((each) => text(each.fields.get("name")))
        .filter((name) => name !== null);
      map.places.push(readPlacemark(element, layers));
    } else if (tag === "document") {
      map.name ??= text(element.fields.get("name"));
      map.note ??= noteText(element.fields.get("description"));
    }
  };

  for (const [, cdata, closing, name, attributes, between] of kml.matchAll(TOKENS)) {
    const current = open.at(-1);
    if (cdata !== undefined) {
      if (current) current.text += cdata;
    } else if (between !== undefined) {
      if (current) current.text += decodeEntities(between);
    } else if (name !== undefined) {
      const tag = name.toLowerCase();
      if (closing) {
        const element = open.pop();
        if (element?.tag !== tag) return null;
        close(element);
      } else if (!attributes?.endsWith("/")) {
        isKml ||= tag === "kml";
        const label = /\bname\s*=\s*"([^"]*)"/iu.exec(attributes ?? "")?.[1];
        open.push({
          tag,
          text: "",
          fields: new Map(),
          data: [],
          label: label === undefined ? null : decodeEntities(label),
        });
      }
    }
  }
  return isKml && open.length === 0 ? map : null;
}
