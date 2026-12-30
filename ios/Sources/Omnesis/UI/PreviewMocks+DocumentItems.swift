// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation

/// Builds a document body together with the items that describe it, counting
/// offsets in UTF-16 code units the way the gateway serves them, then decodes
/// the result through the same decoder a real response goes through.
struct ItemizedDocumentMock {
    private var content = ""
    private var items: [[String: Any]] = []

    private var offset: Int {
        content.utf16.count
    }

    mutating func append(_ text: String) {
        content += text
    }

    /// Writes one item: `lead`, then the author's `words`, then `trail`.
    mutating func item(
        _ id: String,
        at: String,
        lead: String = "",
        words: String? = nil,
        trail: String = "",
        transcribed: Bool = false,
        flags: [String] = [],
        author: [String: Any]? = nil,
        parent: [String: Any]? = nil
    ) {
        var item: [String: Any] = ["id": id, "at": at, "start": offset, "flags": flags]
        content += lead
        if let words {
            item["textStart"] = offset
            content += words
            item["textEnd"] = offset
        }
        content += trail
        item["end"] = offset
        if transcribed { item["transcribed"] = true }
        if let author { item["author"] = author }
        if let parent { item["parent"] = parent }
        items.append(item)
    }

    func document(
        id: String,
        sourceId: String,
        title: String,
        documentType: String,
        internalSource: Bool = false,
        itemNoun: String? = "message",
        continuation: [String: Any]? = nil
    )
        -> DocumentDetail {
        var fields: [String: Any] = [
            "id": id,
            "provider_id": "preview",
            "source_id": sourceId,
            "external_id": id,
            "title": title,
            "content": content,
            "content_hash": "sha256:preview-items",
            "metadata": "{\"documentType\":\"\(documentType)\"}",
            "source_created_at": "2026-03-14T08:00:00Z",
            "internal": internalSource,
            "items": items,
        ]
        if let itemNoun { fields["itemNoun"] = itemNoun }
        if let continuation { fields["continuation"] = continuation }
        guard let data = try? JSONSerialization.data(withJSONObject: fields),
              let document = try? JSONDecoder().decode(DocumentDetail.self, from: data) else {
            preconditionFailure("the itemized preview document \(id) does not decode")
        }
        return document
    }
}

/// Invented documents that declare items: a chat day, a notes day, a call
/// log, an agent conversation, a reply into another document, one part of a
/// split day, and a declaration that does not fit its body.
@available(iOS 17.0, *)
extension PreviewMocks {
    private static var maya: [String: Any] {
        ["name": "Maya", "personId": "person-maya", "personName": "Maya Reeves"]
    }

    private static var david: [String: Any] {
        ["name": "David Lin", "personId": "person-david", "personName": "David Lin"]
    }

    private static var sarah: [String: Any] {
        ["name": "Sarah Mendez"]
    }

    private static var owner: [String: Any] {
        ["name": "You", "isSelf": true, "personId": "person-self", "personName": "Jamie Lopez"]
    }

    /// The zone the previews read item times in, so a rendering does not
    /// depend on where it was made.
    static let itemsTimeZone = TimeZone(identifier: "UTC") ?? .gmt

    /// The message the "opened at an item" preview highlights.
    static let itemsChatFocusId = "chat-4"

    /// A one-to-one chat day where two messages were voice notes.
    static let itemsVoiceNotes: DocumentDetail = {
        var mock = ItemizedDocumentMock()
        mock.append("# Maya Reeves — 2026-03-14\n\n")
        mock.item(
            "voice-1",
            at: "2026-03-14T17:40:00Z",
            lead: "**17:40** Maya: ",
            words: "The marathon entry form is open until Friday.",
            author: maya
        )
        mock.append("\n")
        mock.item(
            "voice-2",
            at: "2026-03-14T17:46:00Z",
            lead: "**17:46** Maya: [Voice note, 0:21]: ",
            words: "I read the rules twice. We each need a photo, a start time and the club name, "
                + "so could you pick a start time for both of us?",
            transcribed: true,
            author: maya
        )
        mock.append("\n")
        mock.item(
            "voice-3",
            at: "2026-03-14T17:51:00Z",
            lead: "**17:51** You: [Voice note, 0:04]: ",
            words: "Let us take the second wave, it starts at nine.",
            transcribed: true,
            flags: ["fromSelf"],
            author: owner
        )
        return mock.document(id: "items-voice", sourceId: "chat:demo", title: "Maya Reeves — 2026-03-14", documentType: "conversation")
    }()

    /// A group chat day: a system line, replies in the same document, an
    /// edit, a mention of the owner, a bot, a media-only message, scripts
    /// that are not Latin, and a reply whose original is gone.
    static let itemsChatDay: DocumentDetail = {
        var mock = ItemizedDocumentMock()
        mock.append("# Studio Northstar crew — 2026-03-14\n")
        mock.append("\n")
        mock.item(
            "chat-1",
            at: "2026-03-14T08:02:00Z",
            lead: "**08:02** _David Lin joined the group_",
            flags: ["system"]
        )
        mock.append("\n")
        mock.item(
            "chat-2",
            at: "2026-03-14T08:16:00Z",
            lead: "**08:16** Maya: ",
            words: "Morning! Is the *Riverside Estate* walkthrough still on for 10?",
            author: maya
        )
        mock.append("\n")
        mock.item(
            "chat-3",
            at: "2026-03-14T08:19:00Z",
            lead: "**08:19** You: ",
            words: "Yes — I'll bring the floor plan and the lighting list.",
            flags: ["fromSelf"],
            author: owner,
            parent: ["id": "chat-2", "authorName": "Maya"]
        )
        mock.append("\n")
        mock.item(
            "chat-4",
            at: "2026-03-14T08:21:00Z",
            lead: "> Yes — I'll bring the floor plan and the lighting list.\n**08:21** David Lin: ",
            words: "@Jamie can you also bring the spare keys? 🔑",
            flags: ["mentionsSelf", "repliesToSelf"],
            author: david,
            parent: ["id": "chat-3", "authorName": "You"]
        )
        mock.append("\n")
        mock.item(
            "chat-5",
            at: "2026-03-14T08:24:00Z",
            lead: "**08:24** Maya: ",
            words: "Perfect, see you both at the gate",
            trail: " _(edited)_ [👍 2]",
            flags: ["edited"],
            author: maya,
            parent: ["id": "chat-4", "authorName": "David Lin"]
        )
        mock.append("\n")
        mock.item(
            "chat-6",
            at: "2026-03-14T08:30:00Z",
            lead: "**08:30** Stellar Sound Bot: ",
            words: "Reminder: load-in starts at 16:00.",
            flags: ["automated"],
            author: ["name": "Stellar Sound Bot", "kind": "agent"]
        )
        mock.append("\n")
        mock.item("chat-7", at: "2026-03-14T08:41:00Z", lead: "**08:41** Sarah Mendez: [Image: stage-plot.jpg]", author: sarah)
        mock.append("\n")
        mock.item(
            "chat-8",
            at: "2026-03-14T09:12:00Z",
            lead: "**09:12** Maya: ",
            words: "ありがとう 🙏🏽 — شكرا جزيلا",
            author: maya
        )
        mock.append("\n")
        mock.item(
            "chat-9",
            at: "2026-03-14T09:20:00Z",
            lead: "**09:20** Sarah Mendez: ",
            words: "Same here, count me in.",
            author: sarah,
            parent: ["id": "chat-removed"]
        )
        mock.append("\n")
        return mock.document(
            id: "items-chat-day",
            sourceId: sourceWhatsApp.id,
            title: "Studio Northstar crew — 2026-03-14",
            documentType: "conversation"
        )
    }()

    /// A day of notes, each under a heading its source wrote for it.
    static let itemsNotesDay: DocumentDetail = {
        var mock = ItemizedDocumentMock()
        mock.item(
            "note-1",
            at: "2026-03-14T08:16:00Z",
            lead: "## 08:16 · iPhone · Riverside Estate\n\n",
            words: "Tell the team the studio booking moved to Friday.",
            flags: ["fromSelf"],
            author: owner
        )
        mock.append("\n\n")
        mock.item(
            "note-2",
            at: "2026-03-14T12:40:00Z",
            lead: "## 12:40 · Watch\n\n",
            words: "Things to bring to the walkthrough:\n\n- the **spare keys**\n- the floor plan\n- a tape measure",
            flags: ["fromSelf", "edited"],
            author: owner
        )
        mock.append("\n\n")
        mock.item(
            "note-3",
            at: "2026-03-14T18:05:00Z",
            lead: "## 18:05 · Studio laptop\n\n",
            words: "Walkthrough went well. Follow up with Stellar Sound about the second stage.",
            flags: ["automated"],
            author: ["name": "Studio laptop", "kind": "agent"]
        )
        return mock.document(
            id: "items-notes-day",
            sourceId: notesSourceId,
            title: "Notes — 2026-03-14",
            documentType: "note",
            internalSource: true,
            itemNoun: "note"
        )
    }()

    /// A call log: every call is a whole line with no words of its own.
    static let itemsCallLog: DocumentDetail = {
        var mock = ItemizedDocumentMock()
        mock.append("# Calls — 2026-03-14\n\n**Total:** 3 calls, 14m 05s\n")
        mock.append("\n")
        mock.item("call-1", at: "2026-03-14T09:12:00Z", lead: "- 09:12 Incoming phone ← Maya Reeves (3m 20s)", author: maya)
        mock.append("\n")
        mock.item(
            "call-2",
            at: "2026-03-14T11:47:00Z",
            lead: "- 11:47 Outgoing phone → +1 (555) 010-0142 (10m 45s)",
            flags: ["fromSelf"],
            author: owner
        )
        mock.append("\n")
        mock.item("call-3", at: "2026-03-14T17:30:00Z", lead: "- 17:30 Incoming phone ← David Lin (missed)", author: david)
        mock.append("\n")
        return mock.document(
            id: "items-call-log",
            sourceId: "apple-call-log:local",
            title: "Calls — 2026-03-14",
            documentType: "activity",
            itemNoun: "call"
        )
    }()

    /// Turns of an agent conversation that runs past midnight, each inside
    /// the code fence its source wraps a turn in.
    static let itemsAgentConversation: DocumentDetail = {
        var mock = ItemizedDocumentMock()
        mock.append("# Planning the load-in")
        mock.append("\n\n")
        mock.item(
            "turn-1",
            at: "2026-03-14T23:58:00Z",
            lead: "**23:58 · You**\n\n```text\n",
            words: "Draft a load-in checklist for Riverside Estate.\nKeep it under ten lines and use `- [ ]` boxes.",
            trail: "\n```",
            flags: ["fromSelf"],
            author: owner
        )
        mock.append("\n\n")
        mock.item(
            "turn-2",
            at: "2026-03-15T00:01:00Z",
            lead: "**00:01 · Agent (Studio assistant)**\n\n```text\n",
            words: "- [ ] Confirm gate code with the venue\n- [ ] Stage plot printed ×3\n- [ ] Power: two 32A feeds, **not** shared",
            trail: "\n```",
            flags: ["automated"],
            author: ["name": "Studio assistant", "kind": "agent"],
            parent: ["id": "turn-1", "authorName": "You"]
        )
        return mock.document(
            id: "items-agent-conversation",
            sourceId: "claude-code:studio-laptop",
            title: "Planning the load-in",
            documentType: "conversation",
            itemNoun: "turn"
        )
    }()

    /// A day whose first message answers one written the day before, in
    /// another document.
    static let itemsCrossDocumentReply: DocumentDetail = {
        var mock = ItemizedDocumentMock()
        mock.append("# Studio Northstar crew — 2026-03-15\n")
        mock.append("\n")
        mock.item(
            "next-1",
            at: "2026-03-15T07:58:00Z",
            lead: "**07:58** David Lin: ",
            words: "Found them — the keys were in the van all along.",
            author: david,
            parent: [
                "id": "chat-4",
                "documentId": "items-chat-day",
                "title": "Studio Northstar crew — 2026-03-14",
                "at": "2026-03-14T08:21:00Z",
                "authorName": "David Lin",
            ]
        )
        mock.append("\n")
        mock.item(
            "next-2",
            at: "2026-03-15T08:03:00Z",
            lead: "**08:03** You: ",
            words: "Great, one less thing to chase.",
            flags: ["fromSelf"],
            author: owner,
            parent: ["id": "next-1", "authorName": "David Lin"]
        )
        mock.append("\n")
        return mock.document(
            id: "items-cross-document",
            sourceId: sourceWhatsApp.id,
            title: "Studio Northstar crew — 2026-03-15",
            documentType: "conversation"
        )
    }()

    /// The middle part of a day its source split into three documents.
    static let itemsSplitDocument: DocumentDetail = {
        var mock = ItemizedDocumentMock()
        mock.append("# Studio Northstar crew — 2026-03-16 (part 2 of 3)\n")
        mock.append("\n")
        mock.item(
            "split-1",
            at: "2026-03-16T13:02:00Z",
            lead: "**13:02** Maya: ",
            words: "Second half of the day: sound check moved to 15:30.",
            author: maya
        )
        mock.append("\n")
        mock.item(
            "split-2",
            at: "2026-03-16T13:05:00Z",
            lead: "**13:05** Sarah Mendez: ",
            words: "Noted. I'll tell the caterers.",
            author: sarah,
            parent: ["id": "split-1", "authorName": "Maya"]
        )
        mock.append("\n")
        return mock.document(
            id: "items-split-2",
            sourceId: sourceWhatsApp.id,
            title: "Studio Northstar crew — 2026-03-16",
            documentType: "conversation",
            continuation: [
                "part": 2,
                "parts": 3,
                "documents": (1 ... 3).map { ["id": "items-split-\($0)", "part": $0] as [String: Any] },
            ]
        )
    }()

    /// A declaration whose range ends inside an emoji: the body renders whole.
    static let itemsInvalidRanges: DocumentDetail = {
        let content = "# Studio Northstar crew — 2026-03-17\n\n**08:16** Maya: On my way 🚐\n"
        let fields: [String: Any] = [
            "id": "items-invalid", "provider_id": "preview", "source_id": sourceWhatsApp.id,
            "external_id": "items-invalid", "title": "Studio Northstar crew — 2026-03-17",
            "content": content, "content_hash": "sha256:preview-items",
            "metadata": "{\"documentType\":\"conversation\"}", "source_created_at": "2026-03-17T08:16:00Z",
            "items": [[
                "id": "bad-1", "at": "2026-03-17T08:16:00Z",
                "start": 38, "end": content.utf16.count - 2, "flags": [String](),
            ] as [String: Any]],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: fields),
              let document = try? JSONDecoder().decode(DocumentDetail.self, from: data) else {
            preconditionFailure("the invalid-ranges preview document does not decode")
        }
        return document
    }()
}
#endif
