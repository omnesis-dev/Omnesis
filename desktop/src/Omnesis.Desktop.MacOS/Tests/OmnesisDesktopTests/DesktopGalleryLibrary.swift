// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop

/// An open library on this Mac with nothing left to set up, for `DesktopGallery`: Maya Reeves's, with her mail,
/// notes, calendar and files. Every request the app makes is answered from `answers`, keyed by method and path as in
/// `"GET /people/stats"`; an answer keyed with the query, or with the kind of source the request is about as in
/// `"POST /admin/sources/permissions notes"`, comes before one without. Requests with no answer get 404.
///
/// A test gives the answers its page needs beside the usual ones, and may change them while the window is open.
@MainActor
final class DesktopGalleryLibrary {
    typealias Answers = [String: PortalFixture.Reply]

    let store: DesktopStore
    let fixture: PortalFixture
    private let answers: Locked<Answers>
    /// What the library answers from the moment it is asked for something, keyed by that request.
    private let changes = Locked<[String: Answers]>([:])
    private var health: Task<Void, Never>?
    private var away: DesktopState?

    /// - Parameters:
    ///   - mode: "home" for the Mac that keeps the library, "joined" for one that connects to it.
    ///   - collecting: whether a joined Mac collects.
    ///   - power: what the check of this Mac's sleep settings sees.
    ///   - startup: whether Omnesis opens at sign-in.
    ///   - storage, route: the state of free space and of the way in from outside.
    ///   - bridge: what the background service would say through it.
    ///   - safari: how far Safari capture is; without it, this Mac's own Safari is not asked.
    init(
        _ extra: Answers = [:],
        mode: String = "home",
        collecting: Bool? = nil,
        power: DesktopMacServerPowerObservation = .init(status: .ready, restart: .automatic),
        startup: DesktopAutomaticStartup.Status = .enabled,
        storage: String = "ready",
        route: String = "ready",
        bridge: RuntimeBridge? = nil,
        safari: DesktopSafariCaptureProgress? = nil
    ) async throws {
        let answers = Locked(Self.usual.merging(extra) { $1 })
        self.answers = answers
        let changes = changes
        // The requests of a page may outlive its window, so the fixture is never taken down.
        fixture = try PortalFixture(collectorDeviceId: collecting == false ? nil : "local") { request in
            let key = "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"
            let asked = request.url?.query.map { key + "?" + $0 }
            let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            let about = (body?["descriptorId"] as? String).map { key + " " + $0 }
            if let next = changes.withLock({ $0[key] }) { answers.withLock { $0.merge(next) { $1 } } }
            return answers
                .withLock { answers in [asked, about].compactMap { $0.flatMap { answers[$0] } }.first ?? answers[key] } ?? .status(
                    404,
                    #"{"error":"not_found"}"#
                )
        }
        store = DesktopStore(
            startRuntime: false,
            runtimeBridge: bridge ?? RuntimeBridge(),
            automaticStartup: DesktopAutomaticStartup(read: { startup }, register: {}, unregister: {}),
            serverPower: DesktopMacServerPowerFlow(probe: { power }),
            nativeOwnerVerified: true,
            monitorPrerequisites: false,
            safariCapture: safari.map { DesktopSafariCapture(preview: $0) }
        )
        let deadline = Date().addingTimeInterval(3600).timeIntervalSince1970.rounded() * 1000
        store.state = DesktopState(
            phase: .ready,
            mode: mode,
            connection: fixture.api.connection,
            encrypted: true,
            installationId: "desktop-0000000000000001",
            storageAdmission: .init(state: storage, validUntil: deadline),
            remoteRoute: .init(state: route, validUntil: deadline),
            collecting: collecting
        )
        store.api = fixture.api
        store.automaticStartup.refresh()
        await store.serverPower.refresh()
        await store.refreshPrerequisiteMetadata()
        let (store, api) = (store, fixture.api)
        health = Task { await store.collectionHealth.observe(api: api, refreshInterval: .seconds(60)) }
        let limit = ContinuousClock.now + .seconds(2)
        while !store.collectionHealth.loaded, ContinuousClock.now < limit {
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    var scene: DesktopGallery.Scene {
        DesktopGallery.Scene(store: store) { [health] in health?.cancel() }
    }

    /// The scene with one of the sidebar's places in front.
    func at(_ place: DesktopStore.Destination) -> DesktopGallery.Scene {
        store.destination = place
        return scene
    }

    /// The library's computer goes away, and comes back.
    func leaves() {
        let open = store.state
        away = open
        store.state = DesktopState(phase: .waiting, mode: open.mode, installationId: open.installationId)
    }

    func returns() async {
        guard let open = away else { return }
        away = nil
        store.state = open
        store.api = fixture.api
        await store.refreshPrerequisiteMetadata()
    }

    /// Changes what the library answers from now on.
    func answer(_ request: String, _ reply: PortalFixture.Reply) {
        answers.withLock { $0[request] = reply }
    }

    /// Changes what the library answers once it is asked for something, as carrying that out would.
    func answer(_ next: Answers, onceAsked request: String) {
        changes.withLock { $0[request] = next }
    }

    /// Whether the app has asked for something, with the method and path as in `answers`.
    func wasAsked(_ request: String) -> Bool {
        fixture.requests.contains { request == "\($0.httpMethod ?? "GET") \($0.url?.path ?? "")" }
    }

    // MARK: What it holds

    static let sources = "[" + [
        SourceRenderFixtures.source("mail:maya", "mail", account: "maya.reeves@example.com"),
        SourceRenderFixtures.source("notes:local", "notes", account: "local"),
        SourceRenderFixtures.source("calendar:maya", "calendar", account: "maya.reeves@example.com"),
        #"""
        {"id":"files:projects","type":"files","accountId":"folder-0001","account":{"id":"folder-0001","label":"Project archive"},
         "enabled":true,"deviceId":"local","members":["local"],"resyncModes":["in-place","from-scratch"],"config":{"params":{}}}
        """#,
    ].joined(separator: ",") + "]"

    static func health(_ states: [String: String] = [:]) -> String {
        let rows = ["mail:maya", "notes:local", "calendar:maya", "files:projects"].map { id in
            #"{"sourceId":"\#(id)","deviceId":"local","state":"\#(states[id] ?? "synced")","lastSyncAt":"\#(SourceRenderFixtures.stamp(300))"}"#
        }
        return #"{"items":[\#(rows.joined(separator: ","))]}"#
    }

    static let conversations = #"{"conversations":["# + [
        ("Trip to the coast", 3600), ("Q4 budget review", 90000), ("Marathon training plan", 180_000), (
            "Studio Northstar invoice",
            400_000
        ),
    ].enumerated().map { index, item in
        #"{"id":"conversation-\#(index)","title":"\#(item.0)","model":"fictional-chat","backend":"home","messageCount":4,"#
            + #""createdAt":"\#(SourceRenderFixtures.stamp(item.1 + 60))","updatedAt":"\#(SourceRenderFixtures.stamp(item.1))"}"#
    }.joined(separator: ",") + #"],"nextCursor":null}"#

    private static let model =
        #"{"providerId":"home","providerLabel":"Home server","modelName":"fictional-chat","available":true,"configured":true}"#

    /// An overview of the AI models in which answers are set up.
    static let models = """
    {"assignmentDisplays":{"agent":\(model)},
     "capabilities":[{"role":"agent","title":"Agent","description":"Answers questions.","icon":"chat"}],
     "inference":{"backends":{"home":{"type":"http","status":"ok","url":"http://127.0.0.1:9001/v1","models":["fictional-chat"],
       "modelRoles":{"fictional-chat":["agent"]}}},
      "assignments":{"agent":{"kind":"http","available":true,"backendKey":"home","model":"fictional-chat"}}},
     "catalog":[],"installed":[]}
    """

    /// The colours of the sources, where a page draws with them.
    static let colours: Answers = ["GET /portal/source-meta.json": .json(##"""
    {"mail":{"accentColor":"#3B82F6"},"notes":{"accentColor":"#F59E0B"},"calendar":{"accentColor":"#EF4444"},
     "files":{"accentColor":"#10B981"},"messages":{"accentColor":"#A855F7"}}
    """##)]

    /// The answers of a library in which no AI model is chosen.
    static let withoutModel: Answers = [
        "GET /agent/model": .json(#"{"providerId":"","providerLabel":"","modelName":"","available":false,"configured":false}"#),
        "GET /admin/models": .json("""
        {"assignmentDisplays":{},
         "capabilities":[{"role":"agent","title":"Agent","description":"Answers questions.","icon":"chat"}],
         "inference":{"backends":{},"assignments":{}},"catalog":[],"installed":[]}
        """),
    ]

    /// The source types, of which those the library collects need no permission from macOS.
    private static let descriptors = ["Mail", "Notes", "Calendar", "Files"].reduce(SourceRenderFixtures.descriptorsJSON()) {
        $0.replacingOccurrences(of: #""name":"\#($1)""#, with: #""name":"\#($1)","permissionRequirements":[]"#)
    }

    /// An assistant's mark, from the portal files a library serves.
    private static func mark(_ file: String) -> PortalFixture.Reply {
        var repository = URL(fileURLWithPath: #filePath)
        for _ in 0 ..< 6 {
            repository.deleteLastPathComponent()
        }
        let data = try? Data(contentsOf: repository.appendingPathComponent("packages/gateway/portal/img/agents/" + file))
        return data.map { .picture($0) } ?? .status(404)
    }

    private static var usual: Answers {
        [
            "GET /admin/sources": .json(#"{"items":\#(sources),"pendingRemovals":[]}"#),
            "GET /admin/devices": .json(#"{"items":\#(SourceRenderFixtures.devicesJSON)}"#),
            "GET /admin/source-descriptors": .json(#"{"items":\#(descriptors)}"#),
            "GET /admin/sources/descriptors": .json(#"{"deviceId":"local","items":\#(descriptors)}"#),
            "GET /portal/source-meta.json": .json("{}"),
            "GET /admin/sync/status": .json(health()),
            "GET /admin/telemetry": .json(#"{"enabled":true,"acknowledged":true,"forcedDisabled":false,"runtimeAllowed":true}"#),
            "GET /admin/models": .json(models),
            "GET /agent/model": .json(model),
            "GET /agent/conversations": .json(conversations),
            "GET /agent/events": .held,
            "GET /portal/img/agents/claude.svg": mark("claude.svg"),
            "GET /status": .json(#"{"lab":{}}"#),
            "GET /people/stats": .json(
                #"{"totalPeople":214,"totalAliases":391,"totalLinks":8120,"selfDetected":true,"pendingMergeCandidates":0,"mergeRules":0}"#
            ),
        ]
    }
}
