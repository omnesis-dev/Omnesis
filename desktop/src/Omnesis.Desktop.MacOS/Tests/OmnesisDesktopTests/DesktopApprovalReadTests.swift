// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// An invented library that answers the approval centre's reads from a table, and records them.
private final class ApprovalLibraryProtocol: URLProtocol, @unchecked Sendable {
    static let token = "invented-approval-token"
    private static let lock = NSLock()
    nonisolated(unsafe) private static var routes: [String: String] = [:]
    nonisolated(unsafe) private static var paths: [String] = []

    static func serve(_ table: [String: String]) {
        lock.withLock {
            routes = table
            paths = []
        }
    }

    static var requested: [String] {
        lock.withLock { paths }
    }

    override class func canInit(with _: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let url = request.url, url.host == "library.example.test" || url.host == "127.0.0.1",
              request.value(forHTTPHeaderField: "Authorization") == "Bearer \(Self.token)" else {
            client?.urlProtocol(self, didFailWithError: URLError(.userAuthenticationRequired))
            return
        }
        let body = Self.lock.withLock {
            Self.paths.append(url.path)
            return Self.routes[url.path]
        }
        let response = HTTPURLResponse(url: url, statusCode: body == nil ? 404 : 200, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((body ?? #"{"error":"not found"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@MainActor
final class DesktopApprovalReadTests: XCTestCase {
    private func context(url: String = "https://library.example.test") throws -> DesktopAPIContext {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ApprovalLibraryProtocol.self]
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"\#(url)","token":"invented-approval-token"}"#.utf8)
        )
        return try DesktopAPIContext(api: DesktopAPI(connection: connection, sessionOverride: URLSession(configuration: configuration)), id: 1)
    }

    private func library(watches: Bool, tailscale: Bool) -> [String: String] {
        let expires = Int64(Date().timeIntervalSince1970 * 1000) + 600_000
        let isoExpiry = ISO8601DateFormatter().string(from: Date().addingTimeInterval(600))
        return [
            "/status": #"{"tailscaleEmbed":\#(tailscale),"lab":{"watches":\#(watches)}}"#,
            "/admin/privacy/approvals": #"{"approvals":[],"totalCount":0}"#,
            "/admin/access": #"{"principals":[],"sources":[],"policyFamilies":[],"pendingRequests":[{"id":"r1","clientName":"Invented assistant","createdAt":1,"expiresAt":\#(expires)}]}"#,
            "/admin/cloud-pairing/requests": #"{"items":[]}"#,
            "/admin/tailscale/join-requests": #"{"requests":[{"id":"j1","name":"studio-mac","kind":"collector","machine":"studio-mac","login":"maya@example.com","requestedAt":"2026-01-01T00:00:00Z","expiresAt":"\#(isoExpiry)"}]}"#,
            "/admin/privacy/subscription-approvals": #"{"approvals":[{"id":"w1","subscriptionId":"s1","workflowHandle":"invented","integration":{"displayName":"Invented assistant","source":"token"},"status":"pending","interpretedCondition":{"summary":"A new invoice arrives","pushDetail":"existence"},"revisionId":"r","revision":1,"createdAt":1,"expiresAt":\#(expires)}],"totalCount":1}"#,
            "/admin/watch/pending-decisions": #"{"total":2,"newWatches":1,"instructionChanges":1,"watchIds":["watch-2","watch-new"]}"#,
            "/admin/watch/watches": #"{"watches":[{"id":"watch-1","name":"Quiet watch","status":"active","firings":0},{"id":"watch-2","name":"Invoices","status":"active","firings":3,"instructionsChange":{"id":"c7","requestedAt":"2026-01-01T00:00:00Z"}}]}"#,
        ]
    }

    func testAListThatCouldNotBeReadIsSaidUntilItsNextRead() async throws {
        var answers = library(watches: false, tailscale: false)
        answers["/admin/privacy/approvals"] = nil
        ApprovalLibraryProtocol.serve(answers)
        let center = DesktopApprovalCenter()
        center.notifier = RecordingApprovalNotifier()
        let scope = try context()
        await center.refresh(context: scope)
        XCTAssertTrue(center.unchecked, "An answer may wait that no list shows")
        ApprovalLibraryProtocol.serve(library(watches: false, tailscale: false))
        await center.refresh(context: scope, topics: [.access], readsFeatures: false)
        XCTAssertTrue(center.unchecked, "Reading the assistants says nothing about the answers")
        await center.refresh(context: scope, topics: [.answers], readsFeatures: false)
        XCTAssertFalse(center.unchecked)
    }

    func testDevicesAndWatchesThatCouldNotBeReadAreSaidToo() async throws {
        let whole = library(watches: true, tailscale: true)
        for path in ["/admin/tailscale/join-requests", "/admin/privacy/subscription-approvals", "/admin/watch/watches", "/status"] {
            var answers = whole
            answers[path] = "not an answer"
            ApprovalLibraryProtocol.serve(answers)
            let center = DesktopApprovalCenter()
            center.notifier = RecordingApprovalNotifier()
            let scope = try context()
            await center.refresh(context: scope)
            XCTAssertTrue(center.unchecked, path)
            ApprovalLibraryProtocol.serve(whole)
            await center.refresh(context: scope, forceFeatures: true)
            XCTAssertFalse(center.unchecked, path)
        }
    }

    func testDeviceRequestsThatCouldNotBeReadAreSaidAndALibraryWithoutThemIsNot() async throws {
        for (answer, unchecked) in [("not an answer", true), (nil, false)] as [(String?, Bool)] {
            var answers = library(watches: false, tailscale: false)
            answers["/admin/cloud-pairing/requests"] = answer
            ApprovalLibraryProtocol.serve(answers)
            let center = DesktopApprovalCenter()
            center.notifier = RecordingApprovalNotifier()
            await center.refresh(context: try context())
            XCTAssertEqual(center.unchecked, unchecked, answer ?? "404")
        }
    }

    func testWatchesAreNeitherReadNorShownWhileTheLabKeepsThemOff() async throws {
        ApprovalLibraryProtocol.serve(library(watches: false, tailscale: false))
        let center = DesktopApprovalCenter()
        center.notifier = RecordingApprovalNotifier()
        await center.refresh(context: try context())
        XCTAssertEqual(center.connections.map(\.id), ["r1"])
        XCTAssertEqual(center.watchRequests, [])
        XCTAssertEqual(center.watchChanges, [])
        XCTAssertEqual(center.joinRequests, [], "No Tailscale device, no join requests")
        let requested = ApprovalLibraryProtocol.requested
        XCTAssertFalse(requested.contains { $0.hasPrefix("/admin/watch") || $0.hasPrefix("/admin/privacy/subscription") }, "\(requested)")
        XCTAssertFalse(requested.contains("/admin/tailscale/join-requests"))
    }

    func testWatchRequestsChangesAndTailscaleJoinsAreReadWhereTheLibraryRunsThem() async throws {
        ApprovalLibraryProtocol.serve(library(watches: true, tailscale: true))
        let center = DesktopApprovalCenter()
        center.notifier = RecordingApprovalNotifier()
        await center.refresh(context: try context())
        XCTAssertEqual(center.features, DesktopApprovalFeatures(tailscale: true, watches: true))
        XCTAssertEqual(center.watchRequests.map(\.id), ["w1"])
        XCTAssertEqual(center.watchChanges, [DesktopWatchChange(watchId: "watch-2", changeId: "c7", name: "Invoices")],
                       "Only a watch with a decidable change waits")
        XCTAssertEqual(center.joinRequests.map(\.id), ["j1"])
        XCTAssertEqual(center.count, 4)
    }

    func testImageUnderstandingIsOnOnlyWhereTheLabSaysSo() async throws {
        for (lab, expected) in [(#"{"imageUnderstanding":true}"#, true), (#"{"imageUnderstanding":false}"#, false), ("{}", false)] {
            var routes = library(watches: false, tailscale: false)
            routes["/status"] = "{\"lab\":\(lab)}"
            ApprovalLibraryProtocol.serve(routes)
            let center = DesktopApprovalCenter()
            center.notifier = RecordingApprovalNotifier()
            XCTAssertFalse(center.features.imageUnderstanding, "Off until the library says so")
            await center.refresh(context: try context())
            XCTAssertEqual(center.features.imageUnderstanding, expected, lab)
        }
    }

    func testRowsShowPicturesOnceASourceSavesPreviewsOfItsAttachments() throws {
        let store = DesktopStore.preview()
        for (status, expected) in [
            ("{}", false), (#"{"lab":{"imageUnderstanding":true}}"#, true),
            (#"{"capabilities":{"attachmentPreviews":{"min":1,"max":1}}}"#, true),
            (#"{"capabilities":{"attachmentPreviews":{"min":2,"max":2}}}"#, false),
        ] {
            store.approvals.features = try DesktopApprovalFeatures(
                JSONDecoder().decode(DesktopApprovalFeatures.Status.self, from: Data(status.utf8))
            )
            XCTAssertEqual(store.showsDocumentPictures, expected, status)
        }
    }

    func testASignalReadsOnlyItsTopic() async throws {
        ApprovalLibraryProtocol.serve(library(watches: true, tailscale: true))
        let center = DesktopApprovalCenter()
        center.notifier = RecordingApprovalNotifier()
        let scope = try context()
        await center.refresh(context: scope)
        ApprovalLibraryProtocol.serve(library(watches: true, tailscale: true))
        await center.receive(.changed(.access), context: scope)
        XCTAssertEqual(ApprovalLibraryProtocol.requested, ["/admin/access"])
        XCTAssertTrue(center.signalsHealthy(), "A signal proves the stream alive")
    }

    func testSlowPollCannotWithdrawANewerHeldAnswerOrLoseOtherKinds() {
        var reads = DesktopApprovalReads()
        let poll = reads.begin()
        let signal = reads.begin()
        XCTAssertEqual(reads.accept(["review"], for: .answer, read: signal), ["review"])
        XCTAssertNil(reads.accept([String](), for: .answer, read: poll))
        XCTAssertNil(reads.accept(nil as [String]?, for: .device, read: signal))
        XCTAssertEqual(reads.accept(["device"], for: .device, read: poll), ["device"])
        let decision = reads.begin()
        XCTAssertEqual(reads.accept([String](), for: .answer, read: decision), [])
    }

    func testAnAnsweredItemLeavesAtOnceAndAReadThatBeganBeforeCannotBringItBack() async throws {
        var reads = DesktopApprovalReads()
        let slow = reads.begin()
        reads.supersede(.connection)
        XCTAssertNil(reads.accept(["request"], for: .connection, read: slow), "It was read before the answer")
        XCTAssertEqual(reads.accept(["request"], for: .answer, read: slow), ["request"], "Other kinds are untouched")
        let next = reads.begin()
        XCTAssertEqual(reads.accept(["another"], for: .connection, read: next), ["another"])

        ApprovalLibraryProtocol.serve(library(watches: true, tailscale: true))
        let center = DesktopApprovalCenter()
        let notifier = RecordingApprovalNotifier()
        center.notifier = notifier
        await center.refresh(context: try context())
        XCTAssertEqual(center.count, 4)
        for target in center.waiting {
            let before = center.count
            center.answered(target)
            XCTAssertEqual(center.count, before - 1, "\(target.kind)")
            XCTAssertFalse(center.waiting.contains(target))
            XCTAssertEqual(notifier.withdrawals.last?.kinds, [target.kind])
        }
        XCTAssertEqual(center.count, 0)
    }

    func testTheAuditSaysWhenPrivacyChecksCouldNotFinishAndAnOlderLibrarySaysNothing() async throws {
        let path = "/admin/privacy/reviewer-health"
        for (body, expected) in [
            (#"{"status":"attention","recentOperationalFailureCount":2,"lastFailureAt":1}"#, true),
            (#"{"status":"ok","recentOperationalFailureCount":0,"lastFailureAt":null}"#, false),
            (#"{"status":"invented"}"#, nil),
            (nil, nil),
        ] as [(String?, Bool?)] {
            ApprovalLibraryProtocol.serve(body.map { [path: $0] } ?? [:])
            let trouble = await DesktopAuditFeed.reviewerTrouble(context: try context())
            XCTAssertEqual(trouble, expected, body ?? "404")
        }
    }

    func testHeldAnswerSignalUpdatesTheAppAndNotifiesOnceOnLocalAndRemoteConnections() async throws {
        for url in ["https://127.0.0.1:18123", "https://library.example.test"] {
            let scope = try context(url: url)
            let center = DesktopApprovalCenter()
            let notifier = RecordingApprovalNotifier()
            center.notifier = notifier
            center.follow(scope)
            let path = "/admin/privacy/approvals"
            let empty = #"{"approvals":[],"totalCount":0}"#
            ApprovalLibraryProtocol.serve([path: empty])
            await center.refresh(context: scope, topics: [.answers], readsFeatures: false)
            let expiry = Int64(Date().timeIntervalSince1970 * 1000) + 600_000
            ApprovalLibraryProtocol.serve([path: """
            {"approvals":[{"id":"review","taskId":"task","workflowId":"flow","conversationId":"chat",
            "workflowName":"Answer","status":"pending","createdAt":1,"expiresAt":\(expiry)}],"totalCount":1}
            """])
            await center.receive(.changed(.answers), context: scope)
            await center.receive(.changed(.answers), context: scope)
            let target = DesktopApprovalTarget(kind: .answer, id: "review")
            XCTAssertEqual(center.waiting, [target])
            XCTAssertEqual(center.assistantCount, 1)
            XCTAssertEqual(notifier.posted, [target])
            ApprovalLibraryProtocol.serve([path: empty])
            await center.receive(.changed(.answers), context: scope)
            XCTAssertTrue(center.waiting.isEmpty)
            XCTAssertTrue(notifier.delivered.isEmpty)
        }
    }

    func testLabTurnedOffWithdrawsWatchNotifications() async throws {
        ApprovalLibraryProtocol.serve(library(watches: true, tailscale: false))
        let center = DesktopApprovalCenter()
        let notifier = RecordingApprovalNotifier()
        center.notifier = notifier
        let scope = try context()
        await center.refresh(context: scope)
        ApprovalLibraryProtocol.serve(library(watches: false, tailscale: false))
        await center.refresh(context: scope, forceFeatures: true)
        XCTAssertEqual(center.watchRequests, [])
        XCTAssertEqual(notifier.withdrawals.last?.keeping.filter { $0.kind == .watchRequest || $0.kind == .watchChange }, [])
        XCTAssertTrue(notifier.withdrawals.last?.kinds.isSuperset(of: [.watchRequest, .watchChange]) == true)
    }

    // MARK: Signals and notifications

    func testTheSignalParserReadsReadyChangedAndBeatAndSkipsUnknownTopics() {
        var parser = DesktopApprovalSignalParser()
        func frame(_ lines: [String]) -> [DesktopApprovalSignal] {
            lines.compactMap { parser.consume(line: $0) }
        }
        XCTAssertEqual(frame(["event: ready", "data: {}", ""]), [.ready])
        XCTAssertEqual(frame(["event: changed", #"data: {"topic":"watches"}"#, "\r"]), [.changed(.watches)])
        XCTAssertEqual(frame(["event: changed", #"data: {"topic":"invented-topic"}"#, ""]), [])
        XCTAssertEqual(frame(["event: beat", "data: {}", ""]), [.beat])
        XCTAssertEqual(frame([": comment", ""]), [])
    }

    func testANotificationIdentifierNamesItsItemAndRoundTrips() {
        for kind in DesktopApprovalKind.allCases {
            let target = DesktopApprovalTarget(kind: kind, id: "id.with.dots-\(kind.rawValue)")
            XCTAssertEqual(DesktopApprovalTarget(notificationIdentifier: target.notificationIdentifier), target)
        }
        XCTAssertNil(DesktopApprovalTarget(notificationIdentifier: "omnesis.other.answer.a1"))
        XCTAssertNil(DesktopApprovalTarget(notificationIdentifier: "omnesis.approval.unknown.a1"))
        XCTAssertNil(DesktopApprovalTarget(notificationIdentifier: "omnesis.approval.answer."))
    }
}
