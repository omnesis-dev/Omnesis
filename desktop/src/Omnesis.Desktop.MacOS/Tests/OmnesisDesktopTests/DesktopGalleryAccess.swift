// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// What Maya Reeves's library says about her assistants, for `DesktopGalleryLibrary`: "Desk helper" connected at the
/// level "Everyday", the level "Family" that nothing uses, and the policies "Balanced" and "Strict".
@MainActor
enum DesktopGalleryAccess {
    typealias Answers = DesktopGalleryLibrary.Answers

    static let address = "https://library.example.com"

    /// Milliseconds since 1970, as a library writes times.
    nonisolated static func millis(_ secondsFromNow: TimeInterval = 0) -> Int64 {
        Int64((Date().timeIntervalSince1970 + secondsFromNow) * 1000)
    }

    static func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    // MARK: Assistants and levels

    nonisolated static let all = #"{"mode":"all","sourceIds":[]}"#

    nonisolated static func rules(
        policy: String = "balanced", sources: String = all, approvals: String = #"{"cards":true,"terminal":false,"show":"answer"}"#,
        filters: String? = nil
    )
        -> String {
        let scopes = filters.map { #","filterRevision":1,"scopePolicies":[\#($0)]"# } ?? ""
        return #"[{"capability":"answer","sources":\#(sources),"release":{"mode":"reviewed","policyFamilyId":"\#(policy)"},"#
            + #""watches":"off","agentAppApprovals":\#(approvals)\#(scopes)}]"#
    }

    nonisolated static func level(_ id: String, _ name: String, connections: Int = 0, rules: String = rules()) -> String {
        #"{"id":"\#(id)","name":"\#(name)","revision":1,"rules":\#(rules),"connectionCount":\#(connections),"createdAt":1,"updatedAt":1}"#
    }

    enum SignIn { case active, pending, revoked, unknown }

    nonisolated static func assistant(
        _ signIn: SignIn = .active,
        id: String = "c1",
        client: String = "claude-code",
        clientId: String = "client-0",
        used: Int64? = nil
    )
        -> String {
        let revoked = signIn == .revoked ? "\(millis(-3600))" : "null"
        let state = signIn == .unknown ? "" : #""kind":"interactive","oauthClientId":"\#(clientId)","expiresAt":null,"#
            + #""status":"\#(signIn == .pending ? "pending" : "active")","#
        return #"""
        {"id":"\#(id)","name":"Desk helper","kind":"interactive","revokedAt":null,"grants":[{"id":"\#(id)","name":"Desk helper","revision":1,
          "rules":\#(rules()),"levelId":"everyday","expiresAt":null,"revokedAt":null,"credentials":[{"id":"s1","label":"\#(client)",
          \#(state)"revokedAt":\#(revoked),
          "lastUsedAt":\#(used.map(String.init) ?? "null"),"clientName":"\#(client)","createdAt":\#(millis(-86400))}]}]}
        """#
    }

    nonisolated static let everyday = level("everyday", "Everyday", connections: 1)
    nonisolated static let family = level("family", "Family")
    static let sources = [
        ("mail:maya", "Mail"),
        ("notes:local", "Notes"),
        ("calendar:maya", "Calendar"),
        ("files:projects", "Project archive"),
    ]
    .map { id, name in
        #"{"id":"\#(id)","name":"\#(name)","available":true,"filterable":true,"sourceType":"\#(id.split(separator: ":")[0])"}"#
    }.joined(separator: ",")

    static func overview(
        assistants: [String] = [assistant()], levels: [String] = [everyday, family], pending: String = "", filters: Bool = true
    )
        -> PortalFixture.Reply {
        .json(#"""
        {"principals":[\#(assistants.joined(separator: ","))],"sources":[\#(sources)],
         "policyFamilies":[{"id":"balanced","name":"Balanced","revision":"r1"},{"id":"strict","name":"Strict","revision":"r2"}],
         "defaultPolicyFamilyId":"balanced","levels":[\#(levels.joined(separator: ","))],"pendingRequests":[\#(pending)],
         "sourceFilters":{"enabled":\#(filters)},
         "oauth":{"resource":"\#(address)/mcp","resources":[{"resource":"\#(address)/mcp","publiclyTrusted":true}]}}
        """#)
    }

    // MARK: The way in from outside

    static let ready = PortalFixture.Reply.json(#"""
    {"enabled":true,"account":{"linked":true},"tunnel":{"state":"online"},"certificate":{"state":"valid"},
     "publicMcp":{"ready":true,"url":"\#(address)/mcp"}}
    """#)
    static let settingUp = PortalFixture.Reply.json(#"""
    {"enabled":true,"account":{"linked":true},"tunnel":{"state":"online"},"certificate":{"state":"bootstrap"},"publicMcp":{"ready":false}}
    """#)
    static let unreachable = PortalFixture.Reply.json(#"""
    {"enabled":true,"account":{"linked":true},"tunnel":{"state":"online"},"certificate":{"state":"valid"},
     "publicMcp":{"ready":false,"lastError":"public-endpoint-unreachable"}}
    """#)
    static let notConnected = PortalFixture.Reply.json(#"{"enabled":false}"#)

    static func held(foreignCertificate: Bool) -> PortalFixture.Reply {
        let print = (1 ... 32).map { String(format: "%02x", $0 * 7 % 256) }.joined()
        let incidents = foreignCertificate ? #"{"certificateFingerprint":"\#(print)"}"# : ""
        return .json(#"""
        {"enabled":true,"account":{"linked":true},"tunnel":{"state":"online"},"certificate":{"state":"valid"},
         "publicMcp":{"ready":true,"url":"\#(address)/mcp"},"incidentHold":{"certificates":["\#(print)"]},
         "certificateMonitor":{"incidents":[\#(incidents)]}}
        """#)
    }

    // MARK: A request to connect

    static let requestPath = "GET /admin/access/authorizations/approval-1"

    static func request(_ client: String = "claude-code", id: String = "approval-1") -> String {
        #"{"id":"\#(id)","clientName":"\#(client)","createdAt":\#(millis(-60)),"expiresAt":\#(millis(530))}"#
    }

    /// What a library that lets the owner choose suggests, about "Desk helper" at the level "Everyday" when it knows it.
    nonisolated static func proposal(_ recommended: String, matches: Bool = true) -> String {
        let grant = #"{"id":"c1","name":"Desk helper","revision":1,"rules":\#(rules()),"credentials":[],"expiresAt":null,"revokedAt":null}"#
        let match = #"{"connectionId":"c1","connectionName":"Desk helper","matchedBy":"client","levelId":"everyday","grant":\#(grant)}"#
        return #","connection":{"defaultName":"Claude Code","defaultLevelName":"Claude Code","recommended":"\#(recommended)","#
            + #""match":\#(matches ? match : "null")}"#
    }

    static func authorization(
        _ client: String = "claude-code", origin: String = "http://localhost:4100", requiresAnswer: Bool = false, proposal: String = ""
    )
        -> PortalFixture.Reply {
        .json(#"""
        {"request":{"id":"request-1","approvalId":"approval-1","status":"pending","clientId":"client-1","clientName":"\#(client)",
          "redirectOrigin":"\#(origin)","resource":"\#(address)/mcp","scope":"mcp:access","expiresAt":\#(millis(530)),
          "requiresAnswer":\#(requiresAnswer),"userCode":"KQ7M-0O1I"}\#(proposal)}
        """#)
    }

    // MARK: Codes for devices

    static func pairing(_ code: String = "0417-9253") -> Answers {
        [
            "GET /admin/cloud-relay": ready,
            "GET /admin/access": overview(),
            "POST /admin/devices/pair": .json(#"{"pairingCode":"\#(code)","expiresAt":\#(millis(570))}"#),
            "DELETE /admin/devices/pair": .json(#"{"revoked":true}"#),
            "POST /admin/devices/pair-addresses": .json(#"""
            {"platform":"ios","addresses":[{"gatewayUrl":"\#(address)","host":"library.example.com","label":"Omnesis","usable":true,
              "systemTrust":true,"kind":"relay"}]}
            """#),
            "POST /admin/devices/pair-qr": .json(#"{"qrPayload":"omnesis://pair?gateway=\#(address)&code=\#(code)"}"#),
        ]
    }

    // MARK: A library with all of it

    /// The usual answers of these pages, with the marks a library serves for assistants and phones.
    static func library(_ extra: Answers = [:], bridge: RuntimeBridge? = nil) async throws -> DesktopGalleryLibrary {
        try seedMarks()
        let library = try await DesktopGalleryLibrary(
            [
                "GET /admin/cloud-relay": ready, "GET /admin/access": overview(),
                "POST /portal/api/login": .login(cookie: "session", csrf: "csrf-0"),
            ].merging(extra) { $1 }, bridge: bridge
        )
        library.store.approvals.notifier = RecordingApprovalNotifier()
        return library
    }

    /// Photographs a page of such a library, which `prepare` may change while the window is open.
    static func photograph(
        _ name: String, _ answers: Answers = [:], at place: DesktopStore.Destination,
        setUp: @escaping (DesktopStore) throws -> Void = { _ in },
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        var library: DesktopGalleryLibrary?
        try await DesktopGallery.photograph("gallery-" + name) {
            let open = try await self.library(answers)
            library = open
            try setUp(open.store)
            return open.at(place)
        } prepare: { page in
            try await prepare(page, XCTUnwrap(library))
        }
    }

    /// Bundled marks are the repository's own files. A library's logos of model providers are other companies', so
    /// simple signs stand in for them.
    private static func seedMarks() throws {
        var repository = URL(fileURLWithPath: #filePath)
        for _ in 0 ..< 6 {
            repository.deleteLastPathComponent()
        }
        let images = repository.appendingPathComponent("packages/gateway/portal/img")
        for file in ["claude.svg", "antigravity.svg", "openclaw.svg", "hermes.png"] {
            try DesktopAssistantMarks.shared.store(.bundled(file), data: Data(contentsOf: images.appendingPathComponent("agents/" + file)))
        }
        let signs = [
            "anthropic": #"<path d="M12 4 20 12l-8 8-8-8z"/>"#, "openai": #"<path d="M12 5 20 19H4z"/>"#,
            "xai": #"<path d="M6 5v14M12 9v10M18 5v14"/>"#, "meta": #"<circle cx="12" cy="12" r="7"/>"#,
        ]
        for (provider, sign) in signs {
            let svg = #"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6">"#
            DesktopAssistantMarks.shared.store(.provider(provider), data: Data((svg + sign + "</svg>").utf8))
        }
        for mark in DesktopPlatformMark.allCases {
            try DesktopPlatformMarks.shared.store(mark, svg: Data(contentsOf: images.appendingPathComponent(mark.rawValue)))
        }
    }
}

extension DesktopGalleryPage {
    /// Everything on the page and on the sheets and popovers over it.
    private func everything() throws -> [DesktopAccessibilityDriver.Element] {
        var windows = [window]
        var index = 0
        while index < windows.count {
            windows += (windows[index].sheets + (windows[index].childWindows ?? [])).filter { !windows.contains($0) }
            index += 1
        }
        return try windows.compactMap(\.contentView).flatMap { try DesktopAccessibilityDriver.elements(in: $0) }
    }

    /// Writes over the text of the page's editor, as a person would.
    func rewrite(_ text: String) async throws {
        func editor(_ view: NSView) -> NSTextView? {
            if let text = view as? NSTextView, text.isEditable, !text.isFieldEditor { return text }
            return view.subviews.lazy.compactMap(editor).first
        }
        try await waits(for: "an editor") { self.window.contentView.flatMap(editor) != nil }
        let view = try XCTUnwrap(window.contentView.flatMap(editor))
        view.insertText(text, replacementRange: NSRange(location: 0, length: (view.string as NSString).length))
        try await settle()
    }

    /// Ticks the checkbox whose words begin with a title, as one that also says how much it matches does.
    func tick(_ title: String) async throws {
        func box() throws -> DesktopAccessibilityDriver.Element? {
            try everything().first { $0.accessibilityRole() == .checkBox && ($0.accessibilityLabel() ?? "").hasPrefix(title) }
        }
        try await waits(for: "“\(title)” to tick") { try box() != nil }
        XCTAssertTrue(try XCTUnwrap(box()).accessibilityPerformPress(), "“\(title)” could not be ticked")
        try await settle()
    }

    /// Opens a menu known by its accessible name and chooses an entry of it, from within the menu's own loop.
    func choose(_ title: String, fromMenu name: String) async throws {
        func menu() throws -> DesktopAccessibilityDriver.Element? {
            try everything().first {
                $0.hasAccessibleName(name) && ($0.accessibilityRole() == .menuButton || $0.accessibilityRole() == .popUpButton)
            }
        }
        try await waits(for: name) { try menu() != nil }
        let button = try XCTUnwrap(menu())
        let offered = Locked<[String]?>(nil)
        let opening = NotificationCenter.default.addObserver(
            forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil
        ) { notification in
            guard let menu = notification.object as? NSMenu else { return }
            RunLoop.main.perform(inModes: [.eventTracking, .common]) {
                MainActor.assumeIsolated {
                    offered.withLock { $0 = menu.items.map(\.title) }
                    let index = menu.items.firstIndex { $0.title == title }
                    menu.cancelTrackingWithoutAnimation()
                    if let index { menu.performActionForItem(at: index) }
                }
            }
        }
        defer { NotificationCenter.default.removeObserver(opening) }
        _ = button.accessibilityPerformPress()
        try await settle()
        let titles = offered.withLock { $0 }
        guard titles?.contains(title) == true else {
            throw DesktopAccessibilityDriver
                .Failure("\(name) did not offer “\(title)”: \(titles?.joined(separator: ", ") ?? "no menu opened")")
        }
    }
}
