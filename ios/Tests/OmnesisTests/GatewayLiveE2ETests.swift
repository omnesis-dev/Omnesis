// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// swiftlint:disable file_length
@testable import Omnesis
import XCTest

/// End-to-end tests for the iOS transport clients against a live gateway.
///
/// Unlike `GatewayClientTests` / `SearchClientTests` / `AdminClientTests`
/// (which inject a `MockSession` and assert on the request shape +
/// response decoding), this suite drives the same clients against a real
/// gateway process spawned by `scripts/run-ios-e2e.sh`. It catches the
/// regression class no mock can:
///
///   - gateway response payload renamed a field → Swift `Decodable`
///     bails (silent today, surfaces here)
///   - HTTP route moved or renamed → real 404, not a mock false-success
///   - auth scope tightened → real 403, not a mock that accepts anything
///
/// Skipping: the suite no-ops if `/tmp/omnesis-ios-e2e-config.json`
/// is missing or empty, so running `xcodebuild test` standalone
/// (without the shell wrapper) doesn't spuriously fail on the missing
/// gateway. The wrapper writes that file before invoking xcodebuild
/// and removes it on exit. File-based handoff (instead of env vars)
/// because xcodebuild doesn't propagate env into the simulator's test
/// process — the simulator inherits the host user's filesystem access,
/// so the test process CAN read host-side `/tmp` paths.
final class GatewayLiveE2ETests: XCTestCase {
    private var baseURL: URL!
    private var apiKey: String!
    private var session: URLSession!

    /// How long one reachability attempt waits. Long enough for a first
    /// connection on a loaded runner, which has taken over 11 s.
    private static let transportAttemptSeconds: TimeInterval = 15
    /// How long the simulator gets to start answering before a test fails. The
    /// longest stall seen lasted 103 s from app launch.
    private static let transportBudgetSeconds: TimeInterval = 240

    override func setUp() async throws {
        try await super.setUp()
        let path = "/tmp/omnesis-ios-e2e-config.json"
        guard let data = FileManager.default.contents(atPath: path) else {
            throw XCTSkip(
                "\(path) not found — skipping live-gateway E2E. " +
                    "Run `scripts/run-ios-e2e.sh` to enable."
            )
        }
        struct Config: Decodable {
            let gatewayURL: String
            let apiToken: String
        }
        let cfg = try JSONDecoder().decode(Config.self, from: data)
        guard !cfg.gatewayURL.isEmpty, !cfg.apiToken.isEmpty,
              let url = URL(string: cfg.gatewayURL)
        else {
            throw XCTSkip("\(path) has empty fields — skipping live-gateway E2E.")
        }
        baseURL = url
        apiKey = cfg.apiToken
        // The synth gateway uses an auto-generated self-signed TLS cert.
        // Production iOS pins the leaf fingerprint via PairingService +
        // OmnesisURLSession; for E2E we don't go through pairing, so we
        // accept the test cert directly. This is the ONLY place we
        // bypass cert validation — production transport keeps using
        // OmnesisURLSession.shared with its pinned trust path.
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        session = URLSession(
            configuration: config,
            delegate: LiveSessionDelegate(),
            delegateQueue: nil
        )
        try await waitForTransport()
    }

    /// Waits until this process can get an answer from the gateway, so each test
    /// judges the gateway rather than the simulator it runs in. On a loaded runner
    /// the simulator can hold every request for over a minute before opening a
    /// socket, past a single request's 60 s timeout, and then recover completely.
    ///
    /// Only a timeout is tried again. Any answer, whatever its status, and any other
    /// failure end the wait, so the test's own request still reports them.
    private func waitForTransport() async throws {
        let started = Date()
        var probe = URLRequest(url: baseURL.appendingPathComponent("health"))
        probe.timeoutInterval = Self.transportAttemptSeconds
        probing: while true {
            do {
                _ = try await session.data(for: probe)
                break probing
            } catch let error as URLError where error.code == .timedOut {
                let waited = Date().timeIntervalSince(started)
                guard waited < Self.transportBudgetSeconds else {
                    throw URLError(.timedOut, userInfo: [
                        NSLocalizedDescriptionKey: String(
                            format: "No answer from the live gateway after %.0f s of /health probes.",
                            waited
                        ),
                    ])
                }
            } catch {
                break probing
            }
        }
        let waited = Date().timeIntervalSince(started)
        if waited >= 1 {
            NSLog("[live-e2e] transport ready after %.1fs", waited)
        }
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        super.tearDown()
    }

    func testShareMultipartCaptureRetryReceiptAndRetrieval() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let queue = try ShareOutbox(root: root)
        let file = root.appendingPathComponent("fixture")
        let bytes = Data("Workshop paper size 24 by 36".utf8)
        try bytes.write(to: file)
        let items = [
            SharePart(kind: .text, value: "Recommended for the summer workshop"),
            SharePart(kind: .url, value: "https://example.org/workshop"),
            SharePart(kind: .file, value: "Guide.txt", source: file, mimeType: "text/plain", keepOriginal: true),
        ]
        let capture = try ShareCapture(annotation: "Review this material", items: items)
        let access = ShareAccess(keychain: InMemoryStore())
        let authority = ExtensionGatewayCredential(url: baseURL, token: apiKey, deviceId: "ios-fixture", tlsMode: "system")
        try access.publish(authority)
        let entry = try queue.enqueue(capture, owner: XCTUnwrap(authority.shareOwner))
        let transport = ShareTransport(access: access) { [session] request, file in
            let http = try XCTUnwrap(session)
            if let file { return try await http.upload(for: request, fromFile: file) }
            return try await http.data(for: request)
        }
        let notes = NotesClient(baseURL: baseURL, token: apiKey, session: session)
        do {
            // Simulate a timeout after the server commits. Retry the exact
            // multipart bytes, then inspect the authoritative gateway receipt.
            let interrupted = ShareTransport(access: access) { [session] request, file in
                let (_, response) = try await XCTUnwrap(session).upload(for: request, fromFile: XCTUnwrap(file))
                XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 202)
                throw URLError(.timedOut)
            }
            do {
                try await interrupted.deliver(entry, in: queue)
                XCTFail("Simulated timeout discarded custody")
            } catch is URLError {}
            try await transport.deliver(entry, in: queue)
            var receipt = try await transport.receipt(entry)
            for _ in 0 ..< 100 where receipt.status == "pending" {
                try await Task.sleep(for: .milliseconds(200))
                receipt = try await transport.receipt(entry)
            }
            XCTAssertEqual(receipt.id, capture.id)
            XCTAssertEqual(receipt.items?.map(\.kind), ["text", "url", "file"])
            XCTAssertEqual(receipt.items?.last?.text, "Workshop paper size 24 by 36")
            XCTAssertEqual(receipt.items?.last?.hasOriginal, true)
            let original = try await transport.original(entry, index: 2)
            XCTAssertEqual(original, bytes)
            XCTAssertFalse(FileManager.default.fileExists(atPath: queue.body(for: entry).path))
            try await notes.deleteNote(id: capture.id)
            do {
                _ = try await transport.receipt(entry)
                XCTFail("The deleted note still has a receipt")
            } catch ShareError.rejected(404) {}
        } catch {
            try? await notes.deleteNote(id: capture.id)
            throw error
        }
    }

    // MARK: - GatewayClient (lowest-level HTTP)

    /// `GET /health` — no auth required, simplest reachability probe.
    func testHealthProbeReturnsOk() async throws {
        let client = GatewayClient(baseURL: baseURL, token: apiKey, session: session)
        let ok = try await client.health()
        XCTAssertTrue(ok, "Gateway /health should return ok=true")
    }

    /// `GET /status` — auth required, exercises the bearer-token path.
    /// A 401 here means the token the shell script captured doesn't
    /// match the gateway's expected scope.
    func testAuthedPingAcceptsBootstrapToken() async throws {
        let client = GatewayClient(baseURL: baseURL, token: apiKey, session: session)
        try await client.authedPing()
    }

    /// Privacy's Activity pane loads these two routes together on every refresh.
    /// Keep the real gateway payload and the iOS Decodable contract covered as
    /// one path.
    func testPrivacyActivityRefreshDecodesCleanly() async throws {
        let client = PrivacyClient(baseURL: baseURL, token: apiKey, session: session)

        async let feed = client.listExchangeFeed(limit: 50)
        async let watchRequests = client.listSubscriptionApprovals(status: "pending", limit: 50)
        _ = try await (feed, watchRequests)
    }

    // MARK: - SearchClient (read paths the iOS Search tab uses)

    /// Status snapshot decode round-trip. Catches "gateway changed a
    /// field name in the response and Swift Decodable no longer parses".
    func testStatusSnapshotDecodesCleanly() async throws {
        let client = SearchClient(baseURL: baseURL, token: apiKey, session: session)
        let snap = try await client.getStatus()
        // The e2e-minimal universe registers 19 sources. We don't assert
        // a specific count (the synth E2E harness doesn't always have
        // /admin/sources populated — see cli.e2e.test.ts comment),
        // but the snapshot should at least be decodable and structured.
        XCTAssertNotNil(snap, "status snapshot decoded into the iOS shape")
    }

    /// `listPeople` against the live people graph. Decode-path coverage
    /// for `Page<PersonSummary>` and the underlying `PersonSummary` shape.
    /// `aliasCount` is a known field consumers depend on — flag explicitly.
    func testListPeopleSearchByName() async throws {
        let client = SearchClient(baseURL: baseURL, token: apiKey, session: session)
        let hits = try await client.listPeople(query: "Jane Doe", limit: 5)
        XCTAssertFalse(hits.isEmpty, "Jane Doe should resolve in the people graph")
        // Some hit's alias count should be > 0 — the resolver attaches
        // email + name aliases for every persona that appears in any doc.
        let hasAliases = hits.contains { $0.aliasCount > 0 }
        XCTAssertTrue(hasAliases, "at least one matching person should have aliases")
    }

    /// Per-person detail decode + alias enumeration. Catches schema
    /// breakage in `PersonDetail` (large, deeply-nested type — likely
    /// place for a Codable mismatch to land).
    func testGetPersonDetailDecodes() async throws {
        let search = SearchClient(baseURL: baseURL, token: apiKey, session: session)
        let hits = try await search.listPeople(query: "Jane Doe", limit: 1)
        guard let summary = hits.first else {
            XCTFail("Jane Doe should be resolvable")
            return
        }
        let detail = try await search.getPerson(id: summary.id)
        XCTAssertEqual(detail.id, summary.id)
        XCTAssertGreaterThan(
            detail.aliases.count,
            0,
            "Jane Doe should have at least one alias on the live gateway"
        )
    }

    /// The widget reads the gateway's real task DTO and completes the same
    /// task through its compact transport, without invoking a model.
    func testWidgetFetchAndCompleteTask() async throws {
        let day = TaskWidgetSchedule.dayString(Date())
        var create = URLRequest(url: baseURL.appendingPathComponent("tasks"))
        create.httpMethod = "POST"
        create.setValue("Bearer \(apiKey!)", forHTTPHeaderField: "Authorization")
        create.setValue("application/json", forHTTPHeaderField: "Content-Type")
        create.httpBody = try JSONSerialization.data(withJSONObject: [
            "title": "Outline a community workshop",
            "scheduledFor": day,
        ])
        let (body, response) = try await session.data(for: create)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 201)
        struct Created: Decodable { let task: TaskWidgetTask }
        let task = try JSONDecoder().decode(Created.self, from: body).task
        let credential = TaskWidgetCredential(
            url: baseURL,
            token: apiKey,
            deviceId: "widget-test-device",
            tlsMode: "system"
        )
        let testSession = try XCTUnwrap(session)
        let widget = TaskWidgetClient(credential: credential, request: { try await testSession.data(for: $0) })
        let before = try await widget.fetch()
        XCTAssertTrue(before.tasks.contains { $0.id == task.id })
        try await widget.complete(id: task.id)
        let after = try await widget.fetch()
        XCTAssertFalse(after.tasks.contains { $0.id == task.id })
        let tasks = TasksClient(baseURL: baseURL, token: apiKey, session: testSession)
        let detail = try await tasks.detail(id: task.id)
        XCTAssertEqual(detail.task.state, .done)
        _ = try await tasks.perform(.delete, on: task.id)
    }

    /// The paired owner's watch choice must round-trip through the same rules the editor sends.
    func testPairedOwnerCanGrantReviewAndRemoveWatches() async throws {
        let access = AccessClient(baseURL: baseURL, token: apiKey, session: session)
        let boundary = AccessSourceBoundary(mode: .all, sourceIds: [])
        let created = try await access.createLevel(
            name: "Watch review \(UUID().uuidString)",
            rules: [.answer(sources: boundary, release: .unreviewed, watches: .ask)]
        )
        var expected = AccessWatchApproval.ask
        for permission in [AccessWatchApproval.policy, .off] {
            let overview = try await access.overview()
            let level = try XCTUnwrap(overview.levels.first { $0.id == created.id })
            let draft = AccessLevelDraft(level: level, overview: overview, offerWatches: true)
            var decisions = AccessDraftDecisions(draft: draft, overview: overview, original: draft)
            XCTAssertEqual(decisions.watches, expected)
            XCTAssertEqual(decisions.decisionLines.map(\.step).suffix(2), [.watches, .agentApp])
            decisions.setWatches(permission)
            if permission == .off { decisions.setHeld("notes", true) }
            _ = try await access.updateLevel(
                id: level.id,
                name: level.name,
                rules: XCTUnwrap(decisions.sendableRules),
                expectedRevision: level.revision,
                expectedFilterRevisions: draft.expectedFilterRevisions,
                revokingWatches: draft.keepsWatches && !decisions.draft.keepsWatches
            )
            expected = permission
        }
        let latest = try await access.overview()
        let saved = try XCTUnwrap(latest.levels.first { $0.id == created.id })
        XCTAssertFalse(AccessLevelDraft(level: saved, overview: latest).keepsWatches)
        XCTAssertTrue(saved.rules.contains(.notes))
        try await access.deleteLevel(id: created.id)

        let watches = WatchesClient(baseURL: baseURL, token: apiKey, session: session)
        let pending = try await watches.pendingDecisions()
        XCTAssertEqual(pending.total, pending.newWatches + pending.instructionChanges + pending.taskConfirmations)
        _ = try await watches.listAgentActivity()
        let scoped = try await watches.listAgentActivity(watchId: UUID().uuidString)
        XCTAssertTrue(scoped.items.isEmpty)
    }

    func testPairedOwnerCanCreateReopenAndEditASourceFilteredLevel() async throws {
        let access = AccessClient(baseURL: baseURL, token: apiKey, session: session)
        var source: AccessSourceInstance?
        var field: FilterEditorField?
        for _ in 0 ..< 60 {
            let overview = try await access.overview()
            XCTAssertTrue(overview.sourceFilters?.enabled == true)
            for candidate in overview.sources where candidate.filterable == true {
                let editor = try await access.filterEditor(sourceId: candidate.id)
                if let ready = editor.fields.first(where: { $0.capability == "membership" && $0.state.isReady }) {
                    source = candidate
                    field = ready
                    break
                }
            }
            if source != nil { break }
            try await Task.sleep(nanoseconds: 500_000_000)
        }
        let selectedSource = try XCTUnwrap(source, "No account offered a ready filter field")
        let options = try await access.scopeOptions(sourceId: selectedSource.id, field: XCTUnwrap(field).field)
        let selected = try XCTUnwrap(options.items.first)
        var policy = ScopePolicy.empty(sourceId: selectedSource.id, levelId: "new", capability: "direct")
        policy.rules = [.init(match: [selected.ref], action: "share")]
        policy.otherwise = "hide"
        let boundary = AccessSourceBoundary(mode: .allowlist, sourceIds: [selectedSource.id])
        let created = try await access.createLevel(
            name: "native scope editor \(UUID().uuidString)",
            rules: [.direct(sources: boundary, filterRevision: 0, scopePolicies: [policy])]
        )
        let reopened = try await access.overview().levels.first { $0.id == created.id }
        let savedPolicy = try XCTUnwrap(reopened?.rules.first?.scopePolicies.first)
        XCTAssertEqual(savedPolicy.rules[0].match, [selected.ref])
        XCTAssertEqual(savedPolicy.audience.accessLevel, created.id)
        var counted: ScopePreview?
        for _ in 0 ..< 60 {
            if case .ready(let value) = try await access.scopePreview(savedPolicy) {
                counted = value
                break
            }
            try await Task.sleep(nanoseconds: 500_000_000)
        }
        let preview = try XCTUnwrap(counted, "The filter's counts never arrived")
        XCTAssertEqual(preview.total, preview.visible + preview.hidden)
        XCTAssertLessThanOrEqual(preview.tooOld + preview.unmatched, preview.hidden)
        policy = savedPolicy
        policy.rules[0].action = "hide"
        policy.otherwise = "share"
        let revision = created.rules.first?.filterRevision ?? 0
        let updated = try await access.updateLevel(
            id: created.id,
            name: created.name,
            rules: [.direct(sources: boundary, filterRevision: revision, scopePolicies: [policy])],
            expectedRevision: created.revision,
            expectedFilterRevisions: ["direct": revision]
        )
        XCTAssertGreaterThan(updated.revision, created.revision)
        do {
            _ = try await access.updateLevel(
                id: created.id,
                name: created.name,
                rules: created.rules,
                expectedRevision: created.revision,
                expectedFilterRevisions: ["direct": revision]
            )
            XCTFail("A stale native save must not erase a newer filter")
        } catch GatewayClient.Error.serverError(let status, _) { XCTAssertEqual(status, 409) }
    }

    // MARK: - AdminClient (admin-scope paths)

    /// Lists registered devices — should at least return a parseable
    /// empty page (the synth harness doesn't register a device).
    func testListDevicesReturnsParseableShape() async throws {
        let admin = AdminClient(baseURL: baseURL, token: apiKey, session: session)
        // Decode-only assertion: if the response shape drifts and Swift
        // can't parse it, this throws. Content can be empty.
        let devices = try await admin.listDevices()
        XCTAssertNotNil(devices, "device list decoded into iOS shape")
    }

    /// Decode-shape coverage for `/admin/source-descriptors`. The
    /// gateway emits `Page<SerializedDescriptor>`; this test confirms
    /// the iOS struct in `AdminClient.swift` still parses the live
    /// payload. Originally caught a real bug where the Swift struct
    /// declared `importBased: Bool` and `pushBased: Bool` as
    /// non-optional but the gateway never emitted those keys — both
    /// fields were unused in iOS and have since been deleted.
    func testListDescriptorsDecodesCleanly() async throws {
        let admin = AdminClient(baseURL: baseURL, token: apiKey, session: session)
        let descriptors = try await admin.listDescriptors()
        XCTAssertNotNil(descriptors, "descriptor list decoded into iOS shape")
    }
}

// MARK: - DeviceSocket lifecycle

/// Drives the real `DeviceSocket`, `URLSession` WebSocket stack and TLS against
/// the live gateway. The simulator shares its host's network, so the outage comes
/// from `LoopbackForwarder` and the matching path reports are scripted; the real
/// `NWPathMonitor` wrapper is exercised by its own smoke test.
@available(iOS 17.0, *)
extension GatewayLiveE2ETests {
    private final class ScriptedPaths: NetworkPathObserving, @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: AsyncStream<NetworkPathSnapshot>.Continuation?

        func paths() -> AsyncStream<NetworkPathSnapshot> {
            AsyncStream { continuation in
                self.lock.withLock { self.continuation = continuation }
            }
        }

        var isObserved: Bool {
            lock.withLock { continuation != nil }
        }

        func send(_ path: NetworkPathSnapshot) {
            lock.withLock { continuation }?.yield(path)
        }
    }

    /// Longer than any wait below, so a reconnect that happens proves the wake
    /// signal rather than the timer.
    private static var longBackoff: DeviceSocketReconnectPolicy.Limits {
        var limits = DeviceSocketReconnectPolicy.Limits()
        limits.baseDelay = .seconds(600)
        limits.maxDelay = .seconds(600)
        limits.probeTimeout = .seconds(1)
        return limits
    }

    /// A ping deadline as long as any wait in this suite, so only the pong (or
    /// the connection ending) settles the probe, however slow the runner is.
    private static var patientProbe: DeviceSocketReconnectPolicy.Limits {
        var limits = longBackoff
        limits.probeTimeout = .seconds(240)
        return limits
    }

    private static let wifi = NetworkPathSnapshot(isUsable: true, interfaces: [.wifi])
    private static let cellular = NetworkPathSnapshot(isUsable: true, interfaces: [.cellular])
    private static let noNetwork = NetworkPathSnapshot(isUsable: false, interfaces: [])

    /// Mints a device the way `omnesis devices pair` and the app do.
    private func pairDeviceToken() async throws -> String {
        var mint = URLRequest(url: baseURL.appendingPathComponent("admin/devices/pair"))
        mint.httpMethod = "POST"
        mint.setValue("Bearer \(apiKey!)", forHTTPHeaderField: "Authorization")
        mint.setValue("application/json", forHTTPHeaderField: "Content-Type")
        mint.httpBody = Data(#"{"kind":"ios"}"#.utf8)
        let (minted, _) = try await session.data(for: mint)
        struct Minted: Decodable { let pairingCode: String }
        let code = try JSONDecoder().decode(Minted.self, from: minted).pairingCode

        var redeem = URLRequest(url: baseURL.appendingPathComponent("devices/pair"))
        redeem.httpMethod = "POST"
        redeem.setValue("application/json", forHTTPHeaderField: "Content-Type")
        redeem.httpBody = try JSONEncoder().encode(JSONValue.object([
            "pairingCode": .string(code),
            "capabilities": .object(PairingCapabilities.ios().jsonObject),
        ]))
        let (paired, _) = try await session.data(for: redeem)
        return try JSONDecoder().decode(DevicePairResponse.self, from: paired).token
    }

    private func forwarder() throws -> LoopbackForwarder {
        try LoopbackForwarder(
            targetHost: XCTUnwrap(baseURL.host),
            targetPort: UInt16(XCTUnwrap(baseURL.port))
        )
    }

    private func socket(
        port: UInt16,
        token: String,
        paths: ScriptedPaths,
        session: URLSession? = nil,
        limits: DeviceSocketReconnectPolicy.Limits = GatewayLiveE2ETests.longBackoff
    ) throws
        -> DeviceSocket {
        try DeviceSocket(
            gatewayUrl: XCTUnwrap(URL(string: "https://127.0.0.1:\(port)")),
            token: token,
            connector: URLSessionDeviceSocketConnector(session: session ?? self.session),
            pathObserver: paths,
            clock: ContinuousDeviceSocketClock(),
            limits: limits
        )
    }

    private func start(_ socket: DeviceSocket, paths: ScriptedPaths, initial: NetworkPathSnapshot) async throws {
        await socket.start()
        try await waitUntil("the path observer") { paths.isObserved }
        paths.send(initial)
    }

    private func waitUntil(
        _ what: String,
        // A loaded simulator can hold requests for over a minute and then recover.
        timeout: Duration = .seconds(240),
        _ condition: () async -> Bool
    ) async throws {
        let deadline = ContinuousClock.now + timeout
        while ContinuousClock.now < deadline {
            if await condition() { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTFail("timed out waiting for \(what)")
        throw GatewayClient.Error.invalidResponse
    }

    private func isConnected(_ socket: DeviceSocket) async -> Bool {
        if case .connected = await socket.state() { return true }
        return false
    }

    func testDeviceSocketReconnectsWhenTheNetworkReturnsDuringALongBackoff() async throws {
        let token = try await pairDeviceToken()
        let forwarder = try forwarder()
        defer { forwarder.stop() }
        let port = try await forwarder.start()
        let paths = ScriptedPaths()
        let socket = try socket(port: port, token: token, paths: paths)
        try await start(socket, paths: paths, initial: Self.wifi)
        try await waitUntil("the first connection") { await self.isConnected(socket) }

        paths.send(Self.noNetwork)
        forwarder.stop()
        try await waitUntil("the drop to be reported as temporary") {
            guard case .reconnecting(let status) = await socket.state() else { return false }
            return status.network == .unavailable && status.lastError != nil
        }

        _ = try await forwarder.start(port: port)
        let restoredAt = ContinuousClock.now
        paths.send(Self.wifi)
        try await waitUntil("the reconnection") { await self.isConnected(socket) }
        XCTAssertLessThan(restoredAt.duration(to: .now), .seconds(300), "the 600s timer must not have been needed")
        XCTAssertEqual(forwarder.acceptedConnections, 2)
        await socket.stop()
    }

    func testDeviceSocketReportsARefusedConnectionAsTemporaryWithItsDiagnostic() async throws {
        let token = try await pairDeviceToken()
        let forwarder = try forwarder()
        defer { forwarder.stop() }
        let port = try await forwarder.start()
        forwarder.stop()
        let paths = ScriptedPaths()
        let socket = try socket(port: port, token: token, paths: paths)
        try await start(socket, paths: paths, initial: Self.wifi)

        // A refused attempt can fail before the first path arrives, so the state
        // settles on this once both have, in either order.
        let temporaryFailure = DeviceSocket.ConnectionState.reconnecting(.init(
            network: .available,
            lastError: "Could not connect to the server.",
            failedAttemptsOnNetwork: 1
        ))
        try await waitUntil("the failed attempt") { await socket.state() == temporaryFailure }

        // A usable-looking path is only a hint: this one wakes a retry that
        // fails too, and the state stays temporary rather than alarming.
        paths.send(Self.cellular)
        try await Task.sleep(for: .seconds(1))
        try await waitUntil("the woken retry's failure") { await socket.state() == temporaryFailure }

        _ = try await forwarder.start(port: port)
        paths.send(Self.wifi)
        try await waitUntil("the reconnection") { await self.isConnected(socket) }
        await socket.stop()
    }

    func testDeviceSocketTreatsARejectedTokenAsAuthenticationFailure() async throws {
        let forwarder = try forwarder()
        defer { forwarder.stop() }
        let port = try await forwarder.start()
        let paths = ScriptedPaths()
        let socket = try socket(port: port, token: "omn_invalid_for_this_test", paths: paths)
        try await start(socket, paths: paths, initial: Self.wifi)

        try await waitUntil("the refusal") {
            if case .failed = await socket.state() { return true }
            return false
        }
        let state = await socket.state()
        guard case .failed(let failure) = state else { return XCTFail("got \(state)") }
        XCTAssertEqual(failure.kind, .authentication)
        await socket.stop()
    }

    func testDeviceSocketFailsClosedWhenTheCertificateDoesNotMatchThePin() async throws {
        let token = try await pairDeviceToken()
        let pinned = PinnedSession(fingerprintHex: String(repeating: "0", count: 64))
        let forwarder = try forwarder()
        defer { forwarder.stop() }
        let port = try await forwarder.start()
        let paths = ScriptedPaths()
        let socket = try socket(
            port: port,
            token: token,
            paths: paths,
            session: pinned.session
        )
        try await start(socket, paths: paths, initial: Self.wifi)

        try await waitUntil("the refusal") {
            if case .failed = await socket.state() { return true }
            return false
        }
        let state = await socket.state()
        guard case .failed(let failure) = state else { return XCTFail("got \(state)") }
        XCTAssertEqual(failure.kind, .certificate)

        // A network change retries, and through the same pinned session.
        paths.send(Self.cellular)
        try await waitUntil("the retry") { forwarder.acceptedConnections >= 2 }
        try await Task.sleep(for: .milliseconds(500))
        let afterRetry = await socket.state()
        guard case .failed(let retried) = afterRetry else { return XCTFail("got \(afterRetry)") }
        XCTAssertEqual(retried.kind, .certificate)
        await socket.stop()
    }

    func testDeviceSocketReplacesAConnectionThatStoppedAnsweringOnForeground() async throws {
        let token = try await pairDeviceToken()
        let forwarder = try forwarder()
        defer { forwarder.stop() }
        let port = try await forwarder.start()
        let paths = ScriptedPaths()
        let socket = try socket(port: port, token: token, paths: paths)
        try await start(socket, paths: paths, initial: Self.wifi)
        try await waitUntil("the first connection") { await self.isConnected(socket) }

        forwarder.muteExistingConnections()
        await socket.appDidBecomeActive()
        try await waitUntil("a second connection after the unanswered ping") {
            forwarder.acceptedConnections == 2
        }
        // The second connection proves the replacement skipped the backoff. A
        // loaded simulator can still hold that attempt past its timeout, and the
        // 600 s backoff the failure earns would outlast this wait, so each failed
        // attempt is answered the way a user would: by returning to the app,
        // which skips a parked backoff.
        var failedAttempts = 1 // the unanswered ping
        try await waitUntil("the reconnection") {
            switch await socket.state() {
            case .connected:
                return true
            case .reconnecting(let status) where status.failedAttemptsOnNetwork > failedAttempts:
                failedAttempts = status.failedAttemptsOnNetwork
                NSLog("[live-e2e] replacement attempt failed (%@); foregrounding again", status.lastError ?? "-")
                await socket.appDidBecomeActive()
                return false
            default:
                return false
            }
        }
        await socket.stop()
    }

    func testDeviceSocketKeepsAHealthyConnectionThroughAForegroundProbe() async throws {
        let token = try await pairDeviceToken()
        let forwarder = try forwarder()
        defer { forwarder.stop() }
        let port = try await forwarder.start()
        let paths = ScriptedPaths()
        let socket = try socket(port: port, token: token, paths: paths, limits: Self.patientProbe)
        try await start(socket, paths: paths, initial: Self.wifi)
        try await waitUntil("the first connection") { await self.isConnected(socket) }

        // The pong comes back late, as on a slow network or from a busy gateway:
        // later than the one-second deadline the unanswered-ping test uses.
        forwarder.holdRepliesOnExistingConnections()
        await socket.appDidBecomeActive()
        try await waitUntil("the gateway's answer") { forwarder.heldReplyBytes > 0 }
        try await Task.sleep(for: .seconds(2))
        forwarder.releaseReplies()
        try await waitUntil("the probe to settle") { await !socket.probeInFlightForTesting() }
        let connected = await isConnected(socket)
        XCTAssertTrue(connected)
        XCTAssertEqual(forwarder.acceptedConnections, 1)

        await socket.stop()
        paths.send(Self.cellular)
        await socket.appDidBecomeActive()
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(forwarder.acceptedConnections, 1, "a stopped socket stays down")
    }

    /// The simulator's path is its host's, so this proves the wrapper runs and
    /// reports a path; only a device can show one changing.
    func testSystemPathObserverReportsTheCurrentPath() async {
        let first = await withTaskGroup(of: NetworkPathSnapshot?.self) { group -> NetworkPathSnapshot? in
            group.addTask {
                for await path in SystemNetworkPathObserver().paths() {
                    return path
                }
                return nil
            }
            group.addTask {
                try? await Task.sleep(for: .seconds(10))
                return nil
            }
            defer { group.cancelAll() }
            guard let result = await group.next() else { return nil }
            return result
        }
        XCTAssertNotNil(first, "NWPathMonitor reports the current path as soon as it starts")
    }
}

// MARK: - Source settings

/// The settings screen's transport and save rules against the live gateway:
/// the view it reads, a save made through the editor's own rules, the
/// refusals it has to tell apart, and clearing a value back to the
/// inherited one. The synthetic GitHub source reads no attachments and has a
/// setting that defines it; the synthetic Gmail source reads attachments.
extension GatewayLiveE2ETests {
    private static let settingsSourceId = "github:john-smith"
    private static let attachmentSourceId = "gmail:john.smith@example.com"

    private func settingsAdmin() -> AdminClient {
        AdminClient(baseURL: baseURL, token: apiKey, session: session)
    }

    private func saveSettings(
        _ drafts: SettingDrafts,
        from settings: SourceSettings,
        sourceId: String
    ) async
        -> SourceSettingsSaveReport {
        let admin = settingsAdmin()
        return await SourceSettingsEditing.save(
            SourceSettingsEditing.changes(drafts, settings: settings),
            from: settings,
            resync: false
        ) { try await admin.changeSourceSettings(sourceId: sourceId, change: $0) }
    }

    func testSourceSettingsAreAdvertisedAndDescribeEachSetting() async throws {
        let status = try await SearchClient(baseURL: baseURL, token: apiKey, session: session).getStatus()
        XCTAssertTrue(status.capabilities.supportsSourceSettings, "the gateway advertises source settings")

        let admin = settingsAdmin()
        let view = try await admin.sourceSettings(sourceId: Self.settingsSourceId)
        XCTAssertEqual(view.sourceId, Self.settingsSourceId)
        XCTAssertEqual(view.providerSettings, "declared")
        XCTAssertFalse(view.members.isEmpty, "the hosting collector is listed")
        let fields = Dictionary(uniqueKeysWithValues: view.fields.map { ($0.name, $0) })
        XCTAssertEqual(fields["syncInterval"]?.owner, "omnesis")
        XCTAssertEqual(fields["syncInterval"]?.change, "next-sync")
        XCTAssertEqual(fields["maxAge"]?.change, "resync")
        let fixed = try XCTUnwrap(fields["accountLabel"])
        XCTAssertEqual(fixed.readOnly, "fixed")
        XCTAssertFalse(SourceSettingsEditing.isEditable(fixed))
        XCTAssertNil(fields["extractAttachments"], "a source that reads no attachments has no attachment settings")

        let mail = try await admin.sourceSettings(sourceId: Self.attachmentSourceId)
        let attachments = mail.fields.first { $0.name == "extractAttachments" }
        XCTAssertEqual(attachments?.owner, "omnesis")
        XCTAssertEqual(attachments?.change, "resync")
    }

    func testSourceSettingsSaveThroughTheEditorAndRefuseAStaleRevision() async throws {
        let admin = settingsAdmin()
        let before = try await admin.sourceSettings(sourceId: Self.settingsSourceId)
        let field = try XCTUnwrap(before.fields.first { $0.name == "syncInterval" })
        let original = before.shared["syncInterval"]
        func edit(_ text: String) throws -> SettingDrafts {
            let draft = SourceSettingsEditing.draft(
                after: .text(text), field: field, current: original, scope: .shared, existing: nil
            )
            return try [.shared: ["syncInterval": XCTUnwrap(draft)]]
        }

        let saved = try await saveSettings(edit("6h"), from: before, sourceId: Self.settingsSourceId)
        guard case .saved = saved.outcome else { return XCTFail("the change saves: \(saved.outcome)") }
        XCTAssertEqual(saved.savedScopes, [.shared])
        XCTAssertEqual(saved.settings.shared["syncInterval"], SourceSettingValue(value: .string("6h"), origin: "source"))
        let reread = try await admin.sourceSettings(sourceId: Self.settingsSourceId)
        XCTAssertEqual(reread.shared["syncInterval"]?.value, .string("6h"))
        XCTAssertNotEqual(reread.revision, before.revision, "a saved change moves the revision")

        // The editor still holds the view read before the save.
        let stale = try await saveSettings(edit("3h"), from: before, sourceId: Self.settingsSourceId)
        XCTAssertEqual(stale.outcome, .changedElsewhere)
        XCTAssertTrue(stale.savedScopes.isEmpty)
        let kept = try await admin.sourceSettings(sourceId: Self.settingsSourceId)
        XCTAssertEqual(kept.shared["syncInterval"]?.value, .string("6h"), "a refused change saves nothing")

        let restore: SourceSettingsChange = original?.origin == "source"
            ? SourceSettingsChange(revision: kept.revision, set: ["syncInterval": original?.value ?? .null])
            : SourceSettingsChange(revision: kept.revision, unset: ["syncInterval"])
        _ = try await admin.changeSourceSettings(sourceId: Self.settingsSourceId, change: restore)
    }

    func testSourceSettingsRefuseAFixedSettingAnInvalidValueAndAnUnknownName() async throws {
        let admin = settingsAdmin()
        let before = try await admin.sourceSettings(sourceId: Self.settingsSourceId)
        func refusal(_ set: [String: JSONValue]) async -> GatewayClient.Error? {
            do {
                _ = try await admin.changeSourceSettings(
                    sourceId: Self.settingsSourceId,
                    change: SourceSettingsChange(revision: before.revision, set: set)
                )
                return nil
            } catch {
                return error as? GatewayClient.Error
            }
        }
        let fixed = await refusal(["accountLabel": .string("Workshop")])
        XCTAssertEqual(fixed?.gatewayCode, "SETTING_FIXED")
        let invalid = await refusal(["syncInterval": .string("soon")])
        let invalidError = try XCTUnwrap(invalid)
        XCTAssertEqual(invalidError.gatewayCode, "VALIDATION_ERROR")
        XCTAssertTrue(
            SourceSettingsEditing.message(for: invalidError).contains("duration"),
            "the editor shows the gateway's own reason"
        )
        let unknown = await refusal(["extractAttachments": .bool(false)])
        XCTAssertEqual(unknown?.gatewayCode, "UNKNOWN_SETTING")
        let after = try await admin.sourceSettings(sourceId: Self.settingsSourceId)
        XCTAssertEqual(after.revision, before.revision, "a refused change saves nothing")
    }

    func testSourceSettingsSuggestAResyncAndClearBackToTheInheritedValue() async throws {
        let admin = settingsAdmin()
        let before = try await admin.sourceSettings(sourceId: Self.attachmentSourceId)
        let byName = Dictionary(uniqueKeysWithValues: before.fields.map { ($0.name, $0) })
        let maxAge = try XCTUnwrap(byName["maxAge"])
        let extract = try XCTUnwrap(byName["extractAttachments"])
        let edits: [String: SettingDraft] = [
            "maxAge": .edit(.text("2y")),
            "extractAttachments": .edit(SourceSettingsEditing.isThreeWay(extract) ? .choice(false) : .toggle(false)),
        ]
        XCTAssertEqual(
            Set(SourceSettingsEditing.resyncLabels([.shared: edits], settings: before)),
            [maxAge.label, extract.label]
        )
        let result = try await admin.changeSourceSettings(
            sourceId: Self.attachmentSourceId,
            change: XCTUnwrap(SourceSettingsEditing.changes([.shared: edits], settings: before).first).change
        )
        XCTAssertEqual(Set(result.resyncSuggested), ["maxAge", "extractAttachments"])
        XCTAssertFalse(result.resyncStarted, "nothing is read again unless asked")
        XCTAssertEqual(result.settings.shared["maxAge"], SourceSettingValue(value: .string("2y"), origin: "source"))
        XCTAssertEqual(result.settings.shared["extractAttachments"]?.value, .bool(false))

        let edited = result.settings
        XCTAssertTrue(SourceSettingsEditing.canReset(maxAge, current: edited.shared["maxAge"], scope: .shared))
        let cleared = await saveSettings(
            [.shared: ["maxAge": .unset, "extractAttachments": .unset]],
            from: edited,
            sourceId: Self.attachmentSourceId
        )
        guard case .saved = cleared.outcome else { return XCTFail("clearing saves: \(cleared.outcome)") }
        XCTAssertNotEqual(cleared.settings.shared["maxAge"]?.origin, "source")
        XCTAssertNotEqual(cleared.settings.shared["extractAttachments"]?.origin, "source")
    }
}

// MARK: - Helpers

/// The live suite's session delegate. Test-only — production uses
/// `OmnesisURLSession.shared`, which pins the gateway's leaf fingerprint via
/// Keychain.
///
/// It accepts any server TLS cert, and logs where each request spent its time.
/// A request that times out says nothing about how far it got, so this line is
/// what separates a client that never connected from a gateway that never
/// answered: a phase that started and did not finish reads `unfinished`, and one
/// never reached reads `-`.
private final class LiveSessionDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        if let trust = challenge.protectionSpace.serverTrust {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.performDefaultHandling, nil)
        }
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didFinishCollecting metrics: URLSessionTaskMetrics
    ) {
        let request = "\(task.originalRequest?.httpMethod ?? "?") \(task.originalRequest?.url?.path ?? "?")"
        let total = String(format: "%.2fs", metrics.taskInterval.duration)
        for transaction in metrics.transactionMetrics {
            let phases = [
                "reused=\(transaction.isReusedConnection)",
                "dns=\(span(transaction.domainLookupStartDate, transaction.domainLookupEndDate))",
                "connect=\(span(transaction.connectStartDate, transaction.connectEndDate))",
                "tls=\(span(transaction.secureConnectionStartDate, transaction.secureConnectionEndDate))",
                "wait=\(span(transaction.requestEndDate, transaction.responseStartDate))",
                "body=\(span(transaction.responseStartDate, transaction.responseEndDate))",
                "peer=\(transaction.remoteAddress ?? "-")",
            ].joined(separator: " ")
            NSLog("[live-e2e] %@ total=%@ %@", request, total, phases)
        }
    }

    private func span(_ start: Date?, _ end: Date?) -> String {
        guard let start else { return "-" }
        guard let end else { return "unfinished" }
        return String(format: "%.2fs", end.timeIntervalSince(start))
    }
}

extension GatewayLiveE2ETests {
    /// A chat day the gateway serves with its messages as items decodes on the
    /// phone: every item's range lies inside the body it indexes (UTF-16
    /// offsets), authors come through, and a split day names itself among its
    /// parts.
    func testChatDayDocumentDecodesItsItems() async throws {
        let client = SearchClient(baseURL: baseURL, token: apiKey, session: session)
        let hits = try await client.search(text: "Choir", limit: 10).results
        var itemized: DocumentDetail?
        for hit in hits {
            let detail = try await client.getDocument(id: hit.documentId)
            if let items = detail.items, !items.isEmpty {
                itemized = detail
                break
            }
        }
        let doc = try XCTUnwrap(itemized, "a chat day with declared items should be searchable")
        let items = try XCTUnwrap(doc.items)
        let length = doc.content.utf16.count
        for item in items {
            XCTAssertTrue(
                item.start >= 0 && item.start <= item.end && item.end <= length,
                "item \(item.id) range"
            )
            if let words = item.textRange {
                XCTAssertTrue(
                    words.lowerBound >= item.start && words.upperBound <= item.end,
                    "item \(item.id) words"
                )
            }
        }
        XCTAssertTrue(items.contains { $0.author != nil }, "at least one item names its author")
        XCTAssertEqual(Set(items.map(\.id)).count, items.count, "items are distinct")
        if let continuation = doc.continuation {
            XCTAssertTrue(continuation.documents.contains { $0.id == doc.id }, "a part names itself")
        }
    }
}
