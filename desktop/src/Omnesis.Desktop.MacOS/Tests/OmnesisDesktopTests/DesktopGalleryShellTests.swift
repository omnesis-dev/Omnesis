// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window for what stands around a page: the sidebar, the strips above and the sheets over it.
@MainActor
final class DesktopGalleryShellTests: XCTestCase {
    private typealias Library = DesktopGalleryLibrary

    private func photograph(
        _ name: String, _ answers: Library.Answers = [:], at place: DesktopStore.Destination = .ask, storage: String = "ready",
        prepare: @MainActor (DesktopGalleryPage, Library) async throws -> Void
    ) async throws {
        var library: Library?
        try await DesktopGallery.photograph("gallery-shell-" + name) {
            let open = try await Library(answers, storage: storage)
            library = open
            return open.at(place)
        } prepare: { try await prepare($0, XCTUnwrap(library)) }
    }

    // MARK: Above a page

    func testNothingAsked() async throws {
        try await photograph("start") { page, _ in
            try await page.shows(id: "chat-input")
            try await page.shows("Trip to the coast")
        }
    }

    func testWhatNeedsTheOwner() async throws {
        try await photograph("source", ["GET /admin/sync/status": .json(Library.health(["mail:maya": "needs-auth"]))]) { page, _ in
            try await page.shows("A source needs you")
        }
        let both = Library.health(["mail:maya": "needs-auth", "notes:local": "permission-degraded"])
        try await photograph("sources", ["GET /admin/sync/status": .json(both)]) { page, _ in
            try await page.shows("2 sources need you")
        }
        try await photograph("warning", at: .search, storage: "blocked") { page, _ in
            try await page.shows(id: "required-setup")
        }
    }

    // MARK: Approvals

    private static func waiting(devices: Bool) -> Library.Answers {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let device = #"""
        {"requestId":"6f1c2b8e-1d4a-4c55-9a2e-0b7c1d2e3f40","kind":"ios","name":"Maya’s phone","status":"pending",
         "verificationCode":"0417 92","expiresAt":\#(now + 600_000)}
        """#
        return [
            "GET /admin/privacy/approvals": .json(#"{"approvals":[],"totalCount":0}"#),
            "GET /admin/access": .json(#"""
            {"principals":[],"sources":[],"policyFamilies":[],
             "pendingRequests":[{"id":"r1","clientName":"Example Assistant","createdAt":\#(now),"expiresAt":\#(now + 600_000)}]}
            """#),
            "GET /admin/cloud-pairing/requests": .json(#"{"items":[\#(devices ? device : "")]}"#),
        ]
    }

    func testApprovals() async throws {
        for several in [false, true] {
            try await photograph(several ? "approvals" : "approval", Self.waiting(devices: several)) { page, library in
                library.store.approvals.notifier = RecordingApprovalNotifier()
                try await library.store.approvals.refresh(context: XCTUnwrap(library.store.apiContext))
                try await page.waits(for: "the whole row in the sidebar") {
                    let content = try XCTUnwrap(page.window.contentView)
                    let row = try DesktopAccessibilityDriver.element("sidebar-approvals", in: content).accessibilityFrame()
                    let list = try DesktopAccessibilityDriver.element("library-sidebar", in: content).accessibilityFrame()
                    return row.height > 30 && row.height < 45 && row.maxY <= list.maxY + 1
                }
                guard several else { return }
                library.store.destination = .approvals
                try await page.shows("Example Assistant wants to connect")
                try await page.shows("Maya’s phone wants to use your library")
            }
        }
    }

    // MARK: Conversations

    private static func conversations(_ titles: [(String, String)]) -> PortalFixture.Reply {
        let rows = titles.enumerated().map { index, row in
            let (title, more) = row
            return #"{"id":"conversation-\#(index)","title":"\#(title)","model":"fictional-chat","backend":"home","messageCount":4\#(more),"# +
                #""createdAt":"\#(SourceRenderFixtures.stamp(TimeInterval(index + 1) * 90000))","# +
                #""updatedAt":"\#(SourceRenderFixtures.stamp(TimeInterval(index + 1) * 80000))"}"#
        }
        return .json(#"{"conversations":[\#(rows.joined(separator: ","))],"nextCursor":null}"#)
    }

    private static let recent = [
        ("Garden plans", #","pinned":true"#), ("Spring concert", #","unread":true"#), (
            "Morning brief",
            #","origin":{"kind":"daily_brief"}"#
        ),
    ]
    private static let list = "GET /agent/conversations"

    func testConversations() async throws {
        try await photograph("conversations", [Self.list: Self.conversations(Self.recent)]) { page, _ in
            try await page.shows("Garden plans")
            try await page.shows("Unread")
        }
        let older = ["Trail plans", "Studio offers", "Q4 budget review", "Marathon entry form"].map { ($0, "") }
        try await photograph("conversations-older", [Self.list: Self.conversations(Self.recent + older)]) { page, _ in
            try await page.shows("Marathon entry form")
        }
        try await photograph("conversations-unavailable", [Self.list: .status(500)]) { page, _ in
            try await page.shows("History unavailable")
        }
    }

    func testSearchingConversations() async throws {
        for (name, words, found, text) in [
            ("conversations-search", "garden", [Self.recent[0]], "Garden plans"), ("conversations-no-match", "nothing", [], "No matches"),
        ] {
            try await photograph(name, [Self.list: Self.conversations(Self.recent)]) { page, library in
                try await page.shows("Morning brief")
                library.answer(Self.list, Self.conversations(found))
                try await page.type(words, into: "sidebar-conversations-search")
                try await page.shows(text)
                try await page.hides("Morning brief")
            }
        }
    }

    func testAnAnswerThatGoesOnAfterItsConversationIsLeft() async throws {
        typealias Ask = DesktopGalleryAskAnswers
        try await photograph("conversation-answering", [
            Self.list: Self.conversations(Self.recent),
            Ask.open: Ask.conversation(
                "conversation-0", "Garden plans", messages: [Ask.question("What should I plant in March?")], busy: true,
                events: [Ask.event("message.start")]
            ),
            "GET /agent/sessions/conversation-0/controls": .json(#"{"busy":true,"queuedMessages":[]}"#),
        ]) { page, _ in
            try await page.open(conversation: "conversation-0")
            try await page.shows("What should I plant in March?")
            DesktopActionRouter.shared.enqueue(question: nil)
            try await page.hides("What should I plant in March?")
            try await page.shows("Answering")
        }
    }

    func testAConversationThatWasNotPinned() async throws {
        try await photograph("conversation-not-pinned", [
            Self.list: Self.conversations(Self.recent), "PATCH /agent/conversations/conversation-1": .status(500),
        ]) { page, library in
            try await page.shows("Spring concert")
            await library.store.askChat(for: library.store.apiContext).engine.togglePin(id: "conversation-1", pinned: true)
            try await page.shows(id: "sidebar-conversations-failure")
        }
    }

    // MARK: Developer notes

    func testANoteAboutADocument() async throws {
        try await DesktopGalleryDocumentTests.photograph("document-note", titled: "Weekend plans", in: "notes:local", [
            "GET /documents/doc-7": DesktopGalleryDocumentTests.document(
                source: "notes:local", title: "Weekend plans", content: #"Walk the coast path on Saturday.\n\nBring the map and lunch."#,
                type: "note"
            ),
            "GET /status": .json(#"{"lab":{},"developer":true}"#),
        ]) { page in
            try await page.choose("Flag for the Developer…", from: "document-more")
            try await page.shows("Flag for the developer")
            try await page.write("Wrong author")
            try await page.waits(for: "a note to save") { try page.enabled("developer-note-save") }
        }
    }

    func testANoteAboutAPerson() async throws {
        let maya = #""id":"p1","canonicalName":"Maya Reeves","source":"auto","isSelf":false"#
        try await photograph("person-note", [
            "GET /people": .json(#"{"items":[{\#(maya),"aliasCount":1,"documentCount":3}],"pageInfo":{"hasMore":false,"limit":60}}"#),
            "GET /people/p1": .json(#"{\#(maya),"aliases":[{"id":"a1","aliasType":"email","alias":"maya.reeves@example.com"}]}"#),
            "GET /people/p1/merge-rules": .json(#"{"rules":[]}"#),
            "GET /people/p1/documents": .json(#"{"items":[],"pageInfo":{"hasMore":false,"limit":30}}"#),
            "GET /people/p1/annotations": .json(#"{"annotations":[],"pageInfo":{"hasMore":false,"limit":20}}"#),
            "GET /status": .json(#"{"lab":{},"developer":true}"#),
        ], at: .people) { page, _ in
            try await page.press("person-p1")
            try await page.choose("Flag for the Developer…", from: "person-more")
            try await page.shows("Describe what looks wrong about “Maya Reeves”.")
        }
    }
}
