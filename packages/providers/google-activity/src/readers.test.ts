// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test } from "vitest";
import { readArchiveFile } from "./archive.js";
import { readerFor } from "./readers.js";
import { ACCOUNT, FakeGoogle, removeTempDirs, tempDir, zipOf } from "./testing/fakes.js";
import type { StagedRecord } from "./families.js";
import type { Resource } from "./resources.js";
import type { SavedItem } from "./saved-items.js";

afterEach(removeTempDirs);

const URL = "https://storage.example.com/export.zip";

/** Read an export of the given files the way a sync does. */
async function read(resource: Resource, files: Record<string, string | Buffer>) {
  const google = new FakeGoogle();
  google.downloads.set(URL, zipOf(files));
  const records: StagedRecord[] = [];
  let unreadable = 0;
  const reader = readerFor(resource, ACCOUNT, {
    add: (record) => records.push(record),
    unreadable: () => unreadable++,
  });
  const result = await readArchiveFile({
    url: URL,
    stateDir: tempDir(),
    fetch: google.fetch,
    route: (fileName) => reader.open(fileName),
  });
  reader.finish?.();
  return { records, unreadable, result };
}

test("Chrome history is the visits list, each a page visited at a time", async () => {
  const { records, unreadable, result } = await read("chrome", {
    "Portability/Chrome/History.json": JSON.stringify({
      "Browser History": [
        {
          title: "trail maps of the northern ridge",
          url: "https://maps.example.org/ridge",
          time_usec: 1_767_261_600_000_000,
          client_id: "abc",
        },
        { title: "", url: "https://example.com/untitled", time_usec: 1_767_265_200_000_000 },
        { title: "Settings", url: "chrome://settings/", time_usec: 1_767_265_300_000_000 },
        { title: "No address" },
      ],
      "typed url": [{ url: "https://example.com/typed", visits: [1] }],
      Session: [{ tab: 1 }],
    }),
  });
  expect(records).toMatchObject([
    {
      product: "chrome",
      time: "2026-01-01T10:00:00.000Z",
      header: "Chrome",
      title: "Visited trail maps of the northern ridge",
      titleUrl: "https://maps.example.org/ridge",
    },
    { title: "Visited https://example.com/untitled", time: "2026-01-01T11:00:00.000Z" },
  ]);
  // The browser's own page is passed over; only the entry with no address is unreadable.
  expect(unreadable).toBe(1);
  expect(result.readFiles).toBe(1);
});

test("bookmarks keep their folder path, address and date, with entities decoded", async () => {
  const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
  <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>
  <DL><p>
    <DT><A HREF="https://example.com/bread?a=1&amp;b=2" ADD_DATE="1767261600">Bread &amp; butter</A>
    <DT><H3>Recipes</H3>
    <DL><p>
      <DT><A HREF="https://example.org/soup">Soup</A>
    </DL><p>
    <DT><A HREF="javascript:void(0)">A script, not a page</A>
  </DL><p>
  <DT><A HREF="https://example.io/loose">Loose</A>
</DL><p>`;
  const { records } = await read("chrome_bookmarks", { "Chrome/Bookmarks.html": html });
  expect(records).toMatchObject([
    {
      kind: "chrome_bookmarks",
      collection: "Bookmarks bar",
      title: "Bread & butter",
      url: "https://example.com/bread?a=1&b=2",
      addedAt: "2026-01-01T10:00:00.000Z",
    },
    { collection: "Bookmarks bar / Recipes", title: "Soup", addedAt: null },
    { collection: "", title: "Loose", url: "https://example.io/loose" },
  ]);
  expect(new Set(records.map((record) => record.id)).size).toBe(3);
});

const place = (properties: Record<string, unknown>, coordinates: unknown = [-0.1, 51.5]) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates },
  properties,
});

test("starred places are read from either spelling Google has used", async () => {
  const { records, unreadable } = await read("maps_starred", {
    "Maps (your places)/Saved Places.json": JSON.stringify({
      type: "FeatureCollection",
      features: [
        place({
          date: "2025-06-01T09:00:00Z",
          google_maps_url: "https://maps.google.com/?cid=1",
          location: { name: "stellar sound", address: "42 Example Street", country_code: "GB" },
        }),
        place(
          {
            Title: "riverside estate",
            Published: "2024-02-03T00:00:00Z",
            "Google Maps URL": "https://maps.google.com/?cid=2",
            Location: {
              Address: "7 Example Lane",
              "Geo Coordinates": { Latitude: "48.1", Longitude: "11.5" },
            },
          },
          [0, 0],
        ),
        place({}, [0, 0]),
      ],
    }),
  });
  expect(records).toMatchObject([
    {
      kind: "maps_starred",
      collection: "",
      title: "stellar sound",
      address: "42 Example Street",
      url: "https://maps.google.com/?cid=1",
      addedAt: "2025-06-01T09:00:00.000Z",
      latitude: 51.5,
      longitude: -0.1,
    },
    { title: "riverside estate", address: "7 Example Lane", latitude: null, longitude: null },
  ]);
  expect(unreadable).toBe(1);
});

test("a labeled place keeps its record when it moves to another address", async () => {
  const labeled = (home: string) => ({
    "Maps/My labeled places/Labeled places.json": JSON.stringify({
      type: "FeatureCollection",
      features: [
        place({ name: "Home", address: home }),
        place({ name: "Work", address: "1 Example Road" }, [0, 0]),
      ],
    }),
  });
  const before = await read("maps_labeled", labeled("42 Example Street"));
  expect(before.records).toMatchObject([
    {
      kind: "maps_labeled",
      collection: "",
      title: "Home",
      address: "42 Example Street",
      latitude: 51.5,
      longitude: -0.1,
    },
    { title: "Work", address: "1 Example Road", latitude: null, longitude: null },
  ]);
  const after = await read("maps_labeled", labeled("7 Example Lane"));
  expect(after.records).toMatchObject([{ title: "Home", address: "7 Example Lane" }, {}]);
  expect(after.records.map((record) => record.id)).toEqual(
    before.records.map((record) => record.id),
  );
});

const MAP_KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Coast &amp; hills</name>
    <description>Ideas for spring</description>
    <Style id="icon-1"><IconStyle><Icon><href>images/icon-1.png</href></Icon></IconStyle></Style>
    <Folder>
      <name>Day 1</name>
      <Placemark>
        <name>harbour cafe</name>
        <description><![CDATA[<img src="https://example.com/a.jpg" /><br>Ask for the <b>window</b> table<br>shut on mondays]]></description>
        <styleUrl>#icon-1</styleUrl>
        <ExtendedData><Data name="gx_media_links"><value>https://example.com/a.jpg</value></Data></ExtendedData>
        <Point><coordinates>
          -0.1,51.5,0
        </coordinates></Point>
      </Placemark>
      <Placemark>
        <name>ridge walk</name>
        <LineString><coordinates>1.5,45.25,0 1.6,45.3,0</coordinates></LineString>
      </Placemark>
    </Folder>
    <Placemark>
      <name>lighthouse</name>
      <address>42 Example Street</address>
      <ExtendedData>
        <Data name="Opening"><value>10:00</value></Data>
        <Data name="Price"><value/></Data>
      </ExtendedData>
    </Placemark>
    <Placemark><Point><coordinates>2.5,46,0</coordinates></Point></Placemark>
    <Placemark><description>nowhere</description></Placemark>
  </Document>
</kml>`;

test("a map's places are read from its KMZ, each layer a list", async () => {
  const { records, unreadable, result } = await read("mymaps", {
    "My Maps/Coast.kmz": zipOf({ "doc.kml": MAP_KML, "images/icon-1.png": "png" }),
  });
  expect(records).toMatchObject([
    {
      kind: "mymaps",
      collection: "Coast & hills",
      title: "Coast & hills",
      note: "Ideas for spring",
    },
    {
      collection: "Coast & hills / Day 1",
      title: "harbour cafe",
      note: "Ask for the **window** table shut on mondays",
      latitude: 51.5,
      longitude: -0.1,
    },
    { title: "ridge walk", note: null, latitude: 45.25, longitude: 1.5 },
    {
      collection: "Coast & hills",
      title: "lighthouse",
      note: "Opening: 10:00",
      address: "42 Example Street",
      latitude: null,
    },
    { title: "46, 2.5" },
  ]);
  expect(new Set(records.map((record) => record.id)).size).toBe(5);
  expect(unreadable).toBe(1);
  expect(result).toMatchObject({ readFiles: 1, otherFiles: 1 });
});

test("a map is read when it is the whole export, and named by its file when it has no name", async () => {
  const unnamed = "<kml><Document><Placemark><name>lighthouse</name></Placemark></Document></kml>";
  const alone = await read("mymaps", { "doc.kml": unnamed });
  expect(alone.records).toMatchObject([{ collection: "Untitled map", title: "lighthouse" }]);
  const nested = await read("mymaps", { "Islands.kmz": zipOf({ "doc.kml": unnamed }) });
  expect(nested.records).toMatchObject([{ collection: "Islands", title: "lighthouse" }]);
});

test("a map file that is not one is counted, and the rest are still read", async () => {
  const good = "<kml><Document><Placemark><name>lighthouse</name></Placemark></Document></kml>";
  const { records, unreadable, result } = await read("mymaps", {
    "broken.kmz": "not an archive",
    "deep.kmz": zipOf({ "inner.kmz": zipOf({ "doc.kml": good }) }),
    "cut short.kml": "<kml><Document><Placemark><name>lost",
    "page.kml": "<html><body>Not found</body></html>",
    "good.kml": good,
  });
  expect(records).toHaveLength(1);
  expect(unreadable).toBe(2);
  expect(result).toMatchObject({ readFiles: 3, otherFiles: 2 });
});

test("a review keeps its stars and text; stars alone are still a review", async () => {
  const { records } = await read("maps_reviews", {
    "Maps (your places)/Reviews.json": JSON.stringify({
      type: "FeatureCollection",
      features: [
        place({
          date: "2025-08-10T18:30:00Z",
          five_star_rating_published: 4,
          review_text_published: "Good coffee, slow service.",
          google_maps_url: "https://maps.google.com/?cid=3",
          location: { name: "northstar studio", address: "1 Example Road" },
        }),
        place({
          date: "2025-08-11T08:00:00Z",
          five_star_rating_published: 5,
          location: { name: "corner bakery" },
        }),
      ],
    }),
  });
  expect(records).toMatchObject([
    {
      place: "northstar studio",
      time: "2025-08-10T18:30:00.000Z",
      rating: 4,
      text: "Good coffee, slow service.",
      url: "https://maps.google.com/?cid=3",
    },
    { place: "corner bakery", rating: 5, text: null },
  ]);
});

test("a review is kept when Google no longer names the place", async () => {
  const { records, unreadable } = await read("maps_reviews", {
    "Maps (your places)/Reviews.json": JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: [0, 0] },
          properties: {
            date: "2025-08-12T09:00:00Z",
            five_star_rating_published: 3,
            review_text_published: "Friendly staff, cold soup.",
            google_maps_url: "https://maps.google.com/?cid=9",
          },
        },
        { type: "Feature", properties: { date: "2025-08-13T09:00:00Z" } },
      ],
    }),
  });
  expect(records).toMatchObject([
    {
      place: "a place Google no longer names",
      rating: 3,
      text: "Friendly staff, cold soup.",
      url: "https://maps.google.com/?cid=9",
      latitude: null,
    },
  ]);
  // Nothing was written in the other, so there is nothing to keep.
  expect(unreadable).toBe(1);
});

test("the index Google adds to an export is not counted as an unreadable record", async () => {
  const index = JSON.stringify({
    creationTime: "2026-01-01T10:00:00Z",
    totalSize: "1 KB",
    serviceStatus: [{ service: { name: "MY_ACTIVITY" }, extractedFile: [{ name: "a.json" }] }],
  });
  for (const resource of ["search", "youtube", "play", "shopping", "play_purchases"] as const) {
    const { records, unreadable } = await read(resource, { "archive_browser.json": index });
    expect(records).toEqual([]);
    expect(unreadable).toBe(0);
  }
  // Any other shape is still reported rather than lost in silence.
  const other = await read("search", { "New shape.json": JSON.stringify({ items: [{ a: 1 }] }) });
  expect(other.unreadable).toBe(1);
});

test("each saved list is a file named for the list", async () => {
  const { records, unreadable } = await read("saved_collections", {
    "Saved/Want to go.csv":
      "Title,Note,URL,Tags,Comment\n" +
      'harbour cafe,"Try the ""special"", they say",https://maps.google.com/?cid=4,,\n' +
      ",,https://example.com/only-a-link,,second look\n" +
      ",,,,\n",
    "Saved/Reading.csv": "Title,Note,URL\nLong read,,https://example.org/long\n",
    "Saved/notes.csv": "Something,Else\n1,2\n",
  });
  expect(records).toMatchObject([
    {
      kind: "saved_collections",
      collection: "Want to go",
      title: "harbour cafe",
      note: 'Try the "special", they say',
      url: "https://maps.google.com/?cid=4",
    },
    { collection: "Want to go", title: "https://example.com/only-a-link", note: "second look" },
    { collection: "Reading", title: "Long read" },
  ]);
  expect(unreadable).toBe(1);
});

test("subscriptions are channels, whatever the case of the column names", async () => {
  const { records } = await read("youtube_subscriptions", {
    "YouTube/subscriptions/subscriptions.csv":
      "Channel Id,Channel Url,Channel Title\n" +
      "UCexample000000000000001,http://www.youtube.com/channel/UCexample000000000000001,Example Bakes\n" +
      "UCexample000000000000002,,\n",
  });
  expect(records).toMatchObject([
    {
      kind: "youtube_subscriptions",
      title: "Example Bakes",
      url: "http://www.youtube.com/channel/UCexample000000000000001",
    },
    {
      title: "UCexample000000000000002",
      url: "https://www.youtube.com/channel/UCexample000000000000002",
    },
  ]);
});

test("a playlist's videos are tied to its title by the file's name, whichever is read first", async () => {
  const { records } = await read("youtube_playlists", {
    "YouTube/playlists/Watch later-videos.csv":
      "Video ID,Playlist Video Creation Timestamp\nvid00000001,2025-03-04T05:06:07+00:00\n",
    "YouTube/playlists/PLexample01 videos.csv":
      "Video ID,Playlist Video Creation Timestamp\nvid00000002,2025-04-01T00:00:00+00:00\n",
    "YouTube/playlists/playlists.csv":
      "Playlist ID,Playlist Title (Original),Playlist Visibility\nPLexample01,Bread videos,Private\n",
  });
  expect(records).toMatchObject([
    {
      kind: "youtube_playlists",
      collection: "Watch later",
      title: "Video vid00000001",
      url: "https://www.youtube.com/watch?v=vid00000001",
      addedAt: "2025-03-04T05:06:07.000Z",
    },
    { collection: "Bread videos", url: "https://www.youtube.com/watch?v=vid00000002" },
  ]);
});

test("a purchase is read bare or inside Google's wrapper", async () => {
  const { records, unreadable } = await read("play_purchases", {
    "play/purchases.json": JSON.stringify([
      {
        purchaseHistory: {
          invoicePrice: "€3.49",
          paymentMethodTitle: "Visa-0000",
          purchaseTime: "2025-11-02T14:00:00.000Z",
          purchaseState: "Charged",
          doc: { documentType: "Android Apps", title: "trail maps pro" },
        },
      },
      { purchaseTime: "2025-12-24T08:00:00Z", doc: { title: "a winter reader" } },
      { purchaseHistory: { invoicePrice: "€1.00" } },
    ]),
  });
  expect(records).toMatchObject([
    {
      time: "2025-11-02T14:00:00.000Z",
      title: "trail maps pro",
      itemType: "Android Apps",
      price: "€3.49",
      paymentMethod: "Visa-0000",
      state: "Charged",
    },
    { title: "a winter reader", price: null },
  ]);
  expect(unreadable).toBe(1);
});

test("a file of another kind is passed over and named", async () => {
  const { records, result } = await read("chrome_bookmarks", {
    "Chrome/Bookmarks.json": "[]",
    "Chrome/readme.txt": "hello",
  });
  expect(records).toEqual([]);
  expect(result).toMatchObject({
    readFiles: 0,
    otherFiles: 2,
    otherNames: ["Chrome/Bookmarks.json", "Chrome/readme.txt"],
  });
});

test("a bookmark's date is read in seconds, milliseconds or microseconds, and dropped when it is none", async () => {
  const at = 1_700_000_000;
  const links = [at, at * 1e3, at * 1e6, -5, "soon", "1".padEnd(40, "0")].map(
    (date, i) => `<DT><A HREF="https://example.com/${i}" ADD_DATE="${date}">Page</A>`,
  );
  const { records } = await read("chrome_bookmarks", {
    "Bookmarks.html": `<DL><p>${links.join("")}</DL><p>`,
  });
  expect(records.slice(0, 5).map((item) => (item as SavedItem).addedAt)).toEqual([
    "2023-11-14T22:13:20.000Z",
    "2023-11-14T22:13:20.000Z",
    "2023-11-14T22:13:20.000Z",
    null,
    null,
  ]);
  expect(records).toHaveLength(6);
});

test("a visit with an impossible time is counted, and the rest are kept", async () => {
  const visit = (time_usec: number) => ({ title: "t", url: "https://example.com/", time_usec });
  const { records, unreadable } = await read("chrome", {
    "History.json": JSON.stringify({
      "Browser History": [visit(1_700_000_000_000_000), visit(1e24), visit(0)],
    }),
  });
  expect(records).toHaveLength(1);
  expect(unreadable).toBe(2);
});

test("a map archive that breaks off is counted, and the other maps are kept", async () => {
  const kml = `<kml><Document><Placemark><name>lighthouse</name></Placemark></Document></kml>`;
  const whole = zipOf({ "doc.kml": kml });
  // The directory at the end is intact; the compressed map before it is not.
  const broken = Buffer.from(whole);
  broken.fill(0xff, 38, 60);
  const { records, result } = await read("mymaps", {
    "Broken.kmz": broken,
    "Islands.kmz": whole,
  });
  expect(records).toMatchObject([{ collection: "Islands", title: "lighthouse" }]);
  expect(result).toMatchObject({ damaged: 1, readFiles: 1 });
});

test("a saved list that opens with a description is still read", async () => {
  const { records, unreadable } = await read("saved_collections", {
    "Saved/Day trips.csv":
      "Places for a rainy weekend\n\nTitle,Note,URL\nold mill,,https://example.com/mill\n",
  });
  expect(records).toMatchObject([{ collection: "Day trips", title: "old mill" }]);
  expect(unreadable).toBe(0);
});

test("two reviews with nothing but their words are two reviews", async () => {
  const review = (text: string) => ({
    type: "Feature",
    properties: { review_text_published: text, five_star_rating_published: 4 },
  });
  const { records } = await read("maps_reviews", {
    "Reviews.json": JSON.stringify({ features: [review("Lovely view."), review("Too loud.")] }),
  });
  expect(new Set(records.map((each) => each.id)).size).toBe(2);
});
