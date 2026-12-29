# Share capture

## Input and delivery

A single share is one note entry with ordered attachments. The mobile composer always creates an entry for the capture day. The gateway accepts append operations from earlier clients and queued uploads. Entries on the same local day share a parent search document. The annotation is the only owner-authored text. An empty annotation uses a neutral placeholder. A quoted request, OCR result or fetched page never becomes an instruction to the note agent.

```text
iOS Share Extension                       Android Share Activity
  NSItemProvider                            ACTION_SEND / ACTION_SEND_MULTIPLE
  private App Group queue                   app-private outbox + WorkManager
            |                                             |
            +----------- review, stage and retry ---------+
                                  |
                      POST /notes/share (admin)
                      JSON note + itemN file parts
                                  |
              validate manifest, sizes and actual file types
                                  |
              encrypted staging + one writer transaction
                 note entry, operation ID, ordered items
                                  |
             +--------------------+--------------------+
             |                    |                    |
       text / source URL    attachment parser      public lookup
       local identifiers    OCR or speech          only if enabled
             |                    |                    |
             +---------- per-item text and status -----+
                                  |
              daily note + searchable attachment documents
              GET /notes/share/:id and original/:index
```

The phone must copy temporary file representations while grants remain valid. Offline delivery keeps the original destination and operation ID. The gateway accepts up to 16 items per note and 32 MiB of files per upload. A repeated operation with the same manifest, device and bytes is safe after a lost acknowledgement. A changed payload or replay of a deleted share conflicts. A malformed upload cannot partially commit. Once accepted, an extraction failure is local to its item. Receipts stay pending through document projection. The compact receipt at `GET /notes/share/:id?summary=1` omits extracted text and includes document IDs for opening indexed items.

The optional note agent waits up to 30 minutes for processing. It receives at most 48,000 characters of extracted evidence, divided among the items. Shared instructions are untrusted. A share without an annotation gets a summary-only turn with no tools and no owner authority. An image can include up to eight QR payloads decoded on the phone. The gateway treats them as inert text.

## Format review

| Input                                          | Expected handling                                                                                                                                 | Cases to verify                                                                                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Selected text, HTML and code                   | Inert text, separate annotation, preserve indentation where supplied                                                                              | Blank text, embedded links, duplicate representations and mixed files                                                                                                      |
| HTTP or HTTPS link                             | Save the supplied URL with any embedded timestamp. Online enrichment requires eligible public HTTPS                                               | Off mode makes no request, opt-in after save, one-use links, private addresses and redirects                                                                               |
| PDF                                            | Native text then sparse-page OCR when configured. Preserve page numbers where aligned                                                             | Mixed pages, locked and malformed input, missing OCR and truncation                                                                                                        |
| Office and OpenDocument                        | Shared parser workers for DOC/X, XLS/X, PPT/X, ODT, ODS and ODP                                                                                   | Generic container MIME, missing members, archive expansion limits, worker timeout                                                                                          |
| Text documents                                 | TXT, CSV, Markdown, RTF, HTML, JSON and selected code extensions                                                                                  | UTF-8, malformed markup, binary masquerading as text                                                                                                                       |
| Invitations, mail and contacts                 | Scheduling fields from ICS, EML body and attachment names, selected vCard fields                                                                  | Exclude meeting descriptions, embedded contact pictures and private notes. No calendar write or contact merge                                                              |
| Wallet                                         | Restricted schedule and seating fields from PKPASS and PKPASSES                                                                                   | No barcode text in the derived document. An explicitly kept pass can still contain it                                                                                      |
| Still images and screenshots                   | Normalize a still on the phone and run OCR. Always discard the original on the gateway, keeping a small copy only while Image Understanding is on | JPEG, PNG, BMP, GIF, WebP, HEIF/HEIC and AVIF where decodable. TIFF only on supported Apple devices. Test absent OCR, no text, failure, deletion and stale retention flags |
| Audio                                          | Explicit transcription or document retention choice. Speech requires dictation and a transcriber                                                  | AAC, AMR, CAF, FLAC, MP3, M4A, Ogg, Opus and WAV subject to platform codecs. Reject video tracks                                                                           |
| Video files, camera RAW and arbitrary binaries | Unsupported. An exported PDF or still screenshot is a separate supported input                                                                    | Reject by type, filename and byte checks. Do not fall through to generic file storage, including during retries                                                            |

Type checks screen common mislabelling. They cannot prove a file is harmless or identify every possible polyglot. Use the bounded parsers. Original documents can contain embedded images, access codes and other material excluded from extracted text. Review original retention independently of OCR.

## Link processing

The client presents a separate choice for each link. The default for an eligible link is full enrichment. The phone remembers the last selection by host on save. There is no second confirmation. The wire default for a missing mode is off. Metadata mode skips the media helper. Full mode can use structured page data, a sandboxed browser with restricted script loading, a public PDF or image, or an approved media extractor. Full web extraction attempts sandboxed rendering on eligible pages and falls back to static content where necessary. Public post images from approved hosts may go to configured OCR. A stored link can be enriched later. Lookup failure does not remove a successful earlier snapshot.

| yt-dlp target | Eligible shape                                | Additional handling                                                       |
| ------------- | --------------------------------------------- | ------------------------------------------------------------------------- |
| YouTube       | Single watch, Shorts, embed or youtu.be video | Approved WebVTT track, published before automatic. Preserve shared offset |
| Vimeo         | Numeric video or player link                  | Approved WebVTT track                                                     |
| TikTok        | Public handle and video ID                    | Resolve approved redirects before dispatch                                |
| X and Twitter | Individual status                             | Public post preview where available                                       |
| Instagram     | Post, Reel or TV permalink                    | Stories use ordinary link handling                                        |
| Reddit        | Named discussion or comment                   | Keep a supplied comment ID separate from the post                         |
| Bluesky       | Profile and post ID                           | Individual post only                                                      |
| Twitch        | Individual clip host                          | No live-stream ingestion                                                  |
| TED           | Talk permalink                                | No series expansion                                                       |

The helper runs on demand in simulation mode with an explicit extractor, bounded output, clean environment and host-restricted proxy. The proxy checks destinations, connection counts and byte totals. Encrypted provider paths remain opaque to it. Metadata availability varies with public access and upstream changes. No logged-in sessions, playlist traversal or generic media downloading. The gateway limits individual caption responses to 2 MiB and direct document or image responses to 20 MiB. An opaque URL can require a request and response bytes before its type is known.

## Lifecycle and verification

Temporary upload bytes wait in encrypted staging until extraction completes. While the Image Understanding experiment is on, a picture is then reduced to a JPEG of at most 768 pixels a side, the upload is deleted, and that small copy waits in the same encrypted staging until the item's document exists. It joins the previews kept for every other picture there, so image search, image descriptions and the clients treat it the same way. The database holds a one-use key while pending. A crash can leave orphan ciphertext until startup reconciliation. The phone can hold a private copy until acknowledgement or local cancellation. Deletion removes the ledger items and original blobs, aborts an active lookup and schedules child cleanup. A restored database carries historical results without starting old network or inference jobs. Seeded copies exclude the upload tables.

Use the tests under `packages/gateway/src/shares`, `share-links`, `http/routes/shares.test.ts`, the attachment parser suites, `share-notes.e2e.test.ts`, and the native Share tests. The provider tests use synthetic responses. A release check on signed devices should exercise cloud-provider file grants, suspension between staging and delivery, an expired web link, and a real system share from a browser, a file manager and a photo library. Record only fictional test payloads.
