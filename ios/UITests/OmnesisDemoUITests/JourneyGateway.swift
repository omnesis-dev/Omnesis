// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CryptoKit
import Foundation
import XCTest

/// The synthetic gateway a journey drives the app against.
///
/// `scripts/run-mobile-journeys.sh ios` boots it and hands its address, admin
/// token and TLS leaf fingerprint to the on-simulator test runner through
/// `TEST_RUNNER_OMNESIS_JOURNEY_CONFIG` (xcodebuild strips the prefix). The
/// token only ever belongs to that throwaway gateway. The helper talks to the
/// gateway directly to set a journey up — minting a pairing code, reading back
/// what the app did — and never stands in for the app itself.
struct JourneyGateway {
    let url: URL
    let token: String
    let fingerprint: String
    /// Set only on the gateway of the picture journeys.
    var pictures: PictureStage?
    /// The transport, which a test of this helper replaces with a stub.
    var configuration: URLSessionConfiguration = .ephemeral
    /// Where a slow or failed request's phases go: the test log, with the time of day.
    var log: (String) -> Void = { NSLog("[journey] %@", $0) }

    private struct Config: Decodable {
        let gatewayURL: String
        let token: String
        let fingerprint: String
        let pictures: PictureStage?
    }

    /// Reads the configuration the journey script supplies. A journey run
    /// without it fails rather than skipping: the journeys exist to be run
    /// against a gateway, and a silent skip would read as a pass.
    static func fromEnvironment() throws -> JourneyGateway {
        guard let raw = ProcessInfo.processInfo.environment["OMNESIS_JOURNEY_CONFIG"],
              let data = raw.data(using: .utf8)
        else {
            throw JourneyGatewayError.missingConfiguration
        }
        let config = try JSONDecoder().decode(Config.self, from: data)
        guard let url = URL(string: config.gatewayURL) else {
            throw JourneyGatewayError.invalidConfiguration(config.gatewayURL)
        }
        return JourneyGateway(url: url, token: config.token, fingerprint: config.fingerprint.lowercased(), pictures: config.pictures)
    }

    /// `host:port` as the pairing confirmation sheet shows it.
    var hostAndPort: String {
        "\(url.host ?? ""):\(url.port ?? 443)"
    }

    /// The launch-environment pairing the DEBUG app seeds into its Keychain
    /// (`DEMO_PAIRING_JSON`), for journeys that start from a paired app. The
    /// credential is a real iPhone device's: the journey mints a pairing code
    /// and redeems it the way the app's pairing exchange does, so the app runs
    /// as a paired phone rather than with the gateway's admin token. A journey
    /// that needs to control the network between app and gateway passes the
    /// address to pair with in `pairedUrl`.
    func automationPairingJSON(deviceName: String, pairedUrl: URL? = nil) throws -> String {
        let pending = try post("/admin/devices/pair", body: ["kind": "ios", "name": deviceName])
        guard let code = pending["pairingCode"] as? String else {
            throw JourneyGatewayError.unexpectedResponse("/admin/devices/pair")
        }
        let paired = try request("POST", "/devices/pair", body: ["pairingCode": code], authorized: false)
        guard let deviceToken = paired["token"] as? String,
              let device = paired["device"] as? [String: Any],
              let deviceId = device["id"] as? String
        else {
            throw JourneyGatewayError.unexpectedResponse("/devices/pair")
        }
        let object: [String: String] = [
            "url": (pairedUrl ?? url).absoluteString,
            "token": deviceToken,
            "deviceId": deviceId,
            "fingerprint": fingerprint,
            "tlsMode": "pinned-leaf",
            "name": "Journey Gateway",
        ]
        let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    /// Access-level setup must use the same genuinely paired owner as the app.
    func ownerGateway(pairingJSON: String) throws -> JourneyGateway {
        let object = try JSONSerialization.jsonObject(with: Data(pairingJSON.utf8)) as? [String: Any]
        guard object?["url"] as? String == url.absoluteString,
              (object?["fingerprint"] as? String)?.lowercased() == fingerprint,
              object?["tlsMode"] as? String == "pinned-leaf",
              let deviceId = object?["deviceId"] as? String, !deviceId.isEmpty,
              let deviceToken = object?["token"] as? String, !deviceToken.isEmpty else {
            throw JourneyGatewayError.unexpectedResponse("paired owner configuration")
        }
        return JourneyGateway(url: url, token: deviceToken, fingerprint: fingerprint, configuration: configuration, log: log)
    }

    /// Mints a one-time iPhone pairing code and returns the QR payload the
    /// gateway would show for it, pinned to the gateway's own certificate.
    func mintPairingPayload(deviceName: String) throws -> String {
        let pending = try post("/admin/devices/pair", body: ["kind": "ios", "name": deviceName])
        guard let code = pending["pairingCode"] as? String else {
            throw JourneyGatewayError.unexpectedResponse("/admin/devices/pair")
        }
        let qr = try post(
            "/admin/devices/pair-qr",
            body: ["pairingCode": code, "gatewayUrl": url.absoluteString, "trustMode": "pinned-leaf"]
        )
        guard let payload = qr["qrPayload"] as? String else {
            throw JourneyGatewayError.unexpectedResponse("/admin/devices/pair-qr")
        }
        return payload
    }

    /// Whether the gateway lists a live device of `kind` with this name.
    func hasDevice(named name: String, kind: String) throws -> Bool {
        let page = try request("GET", "/admin/devices", body: nil)
        let items = page["items"] as? [[String: Any]] ?? []
        return items.contains { item in
            item["name"] as? String == name && item["kind"] as? String == kind
        }
    }

    /// Whether the gateway lists a source, which one being removed no longer is.
    func hasSource(_ id: String) throws -> Bool {
        let items = try read("/admin/sources")["items"] as? [[String: Any]] ?? []
        return items.contains { $0["id"] as? String == id }
    }

    /// The Drive field a folder filter matches on.
    static let folderField = "extra.folderIds"

    /// Real collector metadata and owner API setup for the folder picker journey.
    func prepareFolderScrollLevel() throws -> (id: String, name: String, sourceId: String) {
        let deadline = Date().addingTimeInterval(90)
        var sourceId: String?
        while Date() < deadline {
            let overview = try request("GET", "/admin/access", body: nil)
            guard (overview["sourceFilters"] as? [String: Any])?["enabled"] as? Bool == true else {
                throw JourneyGatewayError.unexpectedResponse("source filter authoring is not enabled")
            }
            let sources = overview["sources"] as? [[String: Any]] ?? []
            if let source = sources.first(where: { ($0["id"] as? String)?.hasPrefix("google-drive:") == true }),
               let id = source["id"] as? String, source["filterable"] as? Bool == true {
                let editor = try request("GET", "/admin/access/source-filters/\(id)", body: nil)
                let fields = editor["fields"] as? [[String: Any]] ?? []
                if fields.contains(where: {
                    $0["field"] as? String == Self.folderField && ($0["state"] as? [String: Any])?["status"] as? String == "ready"
                }) {
                    sourceId = id
                    break
                }
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        guard let sourceId else { throw JourneyGatewayError.timedOut("Drive folder readiness") }
        let first = try folderOptions(sourceId: sourceId)
        guard let items = first["items"] as? [[String: Any]], items.count == 50,
              let cursor = first["nextCursor"] as? String else {
            throw JourneyGatewayError.unexpectedResponse("folder catalogue first50")
        }
        let second = try folderOptions(sourceId: sourceId, cursor: cursor)
        guard let remaining = second["items"] as? [[String: Any]], remaining.count == 15,
              second["nextCursor"] == nil else {
            throw JourneyGatewayError.unexpectedResponse("folder catalogue final15")
        }
        guard (items + remaining).compactMap({ $0["shortLabel"] as? String }) == (0 ..< 65)
            .map({ String(format: "Journey folder %03d", $0) })
        else {
            throw JourneyGatewayError.unexpectedResponse("ordered collector folder catalogue")
        }
        let name = "Folder gesture \(UUID().uuidString.prefix(8))"
        let rule: [String: Any] = ["capability": "direct", "sources": ["mode": "allowlist", "sourceIds": [sourceId]]]
        let result = try request("POST", "/admin/access/levels", body: [
            "name": name,
            "rules": [rule],
        ])
        guard let level = result["level"] as? [String: Any], let id = level["id"] as? String else {
            throw JourneyGatewayError.unexpectedResponse("create folder gesture level")
        }
        return (id, name, sourceId)
    }

    func hasSelectedFolder(levelId: String, sourceId: String, folderId: String) throws -> Bool {
        let overview = try request("GET", "/admin/access", body: nil)
        let levels = overview["levels"] as? [[String: Any]] ?? []
        let level = levels.first { $0["id"] as? String == levelId }
        let rules = level?["rules"] as? [[String: Any]] ?? []
        guard rules.count == 1, let direct = rules.first, direct["capability"] as? String == "direct",
              // A filtered source's real boundary is `scopeSources`; `sources` leaves it out for older clients.
              let boundary = direct["scopeSources"] as? [String: Any], boundary["mode"] as? String == "allowlist",
              boundary["sourceIds"] as? [String] == [sourceId],
              let policies = direct["scopePolicies"] as? [[String: Any]], policies.count == 1,
              let policy = policies.first, policy["sourceId"] as? String == sourceId,
              let audience = policy["audience"] as? [String: Any], audience.count == 2,
              audience["accessLevel"] as? String == levelId, audience["capability"] as? String == "direct" else { return false }
        let decisions = policy["rules"] as? [[String: Any]] ?? []
        let refs = decisions.flatMap { $0["match"] as? [[String: Any]] ?? [] }
        return policy["otherwise"] as? String == "hide" && decisions.count == 1 && decisions[0]["action"] as? String == "share"
            && refs.count == 1 && refs[0].count == 3 && refs[0]["capability"] as? String == "tree"
            && refs[0]["field"] as? String == Self.folderField && refs[0]["id"] as? String == folderId
    }

    /// The rules the gateway holds for a level, as JSON, for a failure message.
    func levelRules(_ levelId: String) throws -> String {
        let levels = try request("GET", "/admin/access", body: nil)["levels"] as? [[String: Any]] ?? []
        let rules = levels.first { $0["id"] as? String == levelId }?["rules"] ?? []
        return try String(decoding: JSONSerialization.data(withJSONObject: rules, options: [.sortedKeys]), as: UTF8.self)
    }

    private func folderOptions(sourceId: String, cursor: String? = nil) throws -> [String: Any] {
        var components = URLComponents()
        components.path = "/admin/access/source-filters/\(sourceId)/options"
        components.queryItems = [.init(name: "field", value: Self.folderField), .init(name: "parentId", value: "journey-folders-root")]
        if let cursor { components.queryItems?.append(.init(name: "cursor", value: cursor)) }
        return try request("GET", components.string!, body: nil)
    }

    /// Deletes every agent conversation, so the app opens on the empty Ask
    /// screen instead of resuming one an earlier journey or attempt left on
    /// this gateway, whose transcript could already hold the answer a journey
    /// is waiting for.
    func deleteAllConversations() throws {
        for _ in 0 ..< 10 {
            let page = try request("GET", "/agent/conversations", body: nil)
            let ids = (page["conversations"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
            if ids.isEmpty { return }
            for id in ids {
                _ = try request("DELETE", "/agent/conversations/\(id)", body: nil)
            }
        }
        throw JourneyGatewayError.unexpectedResponse("/agent/conversations")
    }

    private func post(_ path: String, body: [String: String]) throws -> [String: Any] {
        try request("POST", path, body: body)
    }

    /// A loaded simulator can withhold TLS completions for over a minute, even
    /// after earlier requests succeeded. Only the live fixture's reads may retry.
    func read(_ path: String) throws -> [String: Any] {
        try Self.readWithTimeoutRecovery(path) {
            try request("GET", path, body: nil)
        }
    }

    static func readWithTimeoutRecovery(_ path: String, _ read: () throws -> [String: Any]) throws -> [String: Any] {
        for _ in 0 ..< 4 {
            do {
                return try read()
            } catch where isTimeout(error) {
                continue
            }
        }
        throw JourneyGatewayError.timedOut(path)
    }

    static func isTimeout(_ error: Error) -> Bool {
        if case JourneyGatewayError.timedOut = error { return true }
        return (error as? URLError)?.code == .timedOut
    }

    func request(
        _ method: String,
        _ path: String,
        body: [String: Any]?,
        authorized: Bool = true,
        timeout: TimeInterval = 30,
        logPhases: Bool = false
    ) throws
        -> [String: Any] {
        guard let endpoint = URL(string: path, relativeTo: url) else {
            throw JourneyGatewayError.invalidConfiguration(path)
        }
        var request = URLRequest(url: endpoint)
        request.httpMethod = method
        request.timeoutInterval = timeout
        if authorized {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let began = Date()
        let delegate = PinnedLeafDelegate(fingerprint: fingerprint)
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        var outcome: Result<(Data, URLResponse), Error>?
        let done = DispatchSemaphore(value: 0)
        let task = session.dataTask(with: request) { data, response, error in
            if let data, let response {
                outcome = .success((data, response))
            } else {
                outcome = .failure(error ?? JourneyGatewayError.unexpectedResponse(path))
            }
            done.signal()
        }
        let started = Date()
        task.resume()
        let finished = done.wait(timeout: .now() + timeout + 15) == .success
        if !finished { task.cancel() }
        let elapsed = Date().timeIntervalSince(began)
        // A timeout says nothing about how far the request got. The phases separate a
        // simulator that never connected from a gateway that never answered, and `setup`
        // the time this process took to create the session and the task at all (#2355).
        var failure: NSError?
        if finished, case .failure(let error)? = outcome { failure = error as NSError }
        if logPhases || !finished || failure != nil || elapsed >= 5 {
            let ending = !finished ? "had no completion" : failure.map { "failed with \($0.domain) \($0.code)" } ?? "answered"
            let setup = String(format: "%.2f", started.timeIntervalSince(began))
            log("\(method) \(path) \(ending) after \(String(format: "%.2f", elapsed)) s: setup=\(setup)s \(delegate.phases(within: 2))")
        }
        guard finished, let outcome else {
            throw JourneyGatewayError.timedOut(path)
        }
        let (data, response) = try outcome.get()
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200 ..< 300).contains(status) else {
            let text = String(data: data, encoding: .utf8) ?? ""
            throw JourneyGatewayError.httpStatus(path, status, text)
        }
        return try (JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }
}

extension JourneyGateway {
    /// Waits until this process gets an answer from the gateway, so a journey's
    /// first read judges the gateway rather than the simulator it runs in. On a
    /// loaded runner a freshly started process can wait seconds to minutes for
    /// its first connection to open, as the live suites' own probe of the same
    /// budget has seen (#2355). Only a timeout is tried again: any answer,
    /// whatever its status, and any other failure end the wait, so the
    /// journey's own request still reports them.
    func waitForTransport(budget: TimeInterval = 240, attempt: TimeInterval = 15) throws {
        let started = Date()
        while true {
            do {
                _ = try request("GET", "/health", body: nil, authorized: false, timeout: attempt)
                break
            } catch where Self.isTimeout(error) {
                let waited = Date().timeIntervalSince(started)
                guard waited < budget else { throw JourneyGatewayError.noTransport(waited) }
            } catch {
                break
            }
        }
        let waited = Date().timeIntervalSince(started)
        if waited >= 1 {
            log(String(format: "transport ready after %.1f s", waited))
        }
    }

    /// Logs one `/health` request's phases from this process, for a step that
    /// failed while another process (the app or an extension) was waiting on
    /// the gateway: it tells a simulator whose network is stalled as a whole
    /// from one process that is stuck. Never throws.
    func logTransport() {
        _ = try? request("GET", "/health", body: nil, authorized: false, timeout: 15, logPhases: true)
    }
}

enum JourneyGatewayError: Error, CustomStringConvertible {
    case missingConfiguration
    case invalidConfiguration(String)
    case unexpectedResponse(String)
    case timedOut(String)
    case noTransport(TimeInterval)
    case httpStatus(String, Int, String)

    var description: String {
        switch self {
        case .missingConfiguration:
            "OMNESIS_JOURNEY_CONFIG is not set. Run the journeys through scripts/run-mobile-journeys.sh ios."
        case .invalidConfiguration(let url):
            "The journey configuration names an invalid gateway URL: \(url)"
        case .unexpectedResponse(let path):
            "The gateway answered \(path) without the expected fields."
        case .timedOut(let path):
            "The gateway did not answer \(path) in time."
        case .noTransport(let waited):
            String(format: "No answer from the gateway after %.0f s of /health probes; the log shows each probe's phases.", waited)
        case .httpStatus(let path, let status, let body):
            "The gateway answered \(path) with HTTP \(status): \(body)"
        }
    }
}

/// The pictures and scripted models of `picture-stage.ts`, which waits where a
/// journey wants to look at work half done.
struct PictureStage: Decodable {
    /// The machine the models of `far-*` run on, as the app names it.
    let recipient: String
    let albumSourceId: String
    let scansSourceId: String
    let controlPort: Int

    /// Describe this many more pictures and then wait; nil never waits.
    func describe(_ answers: Int? = nil) throws {
        try direct("/describe" + (answers.map { "?answers=\($0)" } ?? ""))
    }

    /// Whether image search waits before each picture.
    func holdEmbedding(_ held: Bool) throws {
        try direct("/embed?held=\(held)")
    }

    private func direct(_ path: String) throws {
        guard let url = URL(string: "http://127.0.0.1:\(controlPort)\(path)") else {
            throw JourneyGatewayError.invalidConfiguration(path)
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        var status = 0
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { _, response, _ in
            status = (response as? HTTPURLResponse)?.statusCode ?? 0
            done.signal()
        }.resume()
        guard done.wait(timeout: .now() + 30) == .success, status == 204 else {
            throw JourneyGatewayError.httpStatus(path, status, "the picture stage did not follow")
        }
    }
}

/// Trusts exactly the gateway's self-signed leaf certificate, the way a
/// paired app does, so the setup calls never disable certificate checks.
/// Keeps where the request spent its time for the log.
private final class PinnedLeafDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let fingerprint: String
    private let collected = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var metrics: URLSessionTaskMetrics?

    init(fingerprint: String) {
        self.fingerprint = fingerprint
    }

    func urlSession(_: URLSession, task _: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        lock.withLock { self.metrics = metrics }
        collected.signal()
    }

    /// The task's phases, waiting a moment for them: the system can report them
    /// just after the completion handler, or after a cancelled task ends.
    func phases(within seconds: TimeInterval) -> String {
        _ = collected.wait(timeout: .now() + seconds)
        guard let metrics = lock.withLock({ metrics }) else { return "no metrics were reported" }
        return RequestPhases(metrics).description
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
        else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let digest = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
            .map { String(format: "%02x", $0) }
            .joined()
        if digest == fingerprint {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }
}

/// Where one request spent its time, transaction by transaction. Each phase reads
/// `+start duration` from the task's start, `+start unfinished` when it began and
/// never ended, and `-` when it was never reached, so a request stuck before
/// connecting reads differently from one the gateway never answered.
struct RequestPhases: CustomStringConvertible {
    struct Transaction {
        var reused = false
        var fetch: Date?
        var dns: (Date?, Date?) = (nil, nil)
        var connect: (Date?, Date?) = (nil, nil)
        var tls: (Date?, Date?) = (nil, nil)
        var sent: (Date?, Date?) = (nil, nil)
        var response: (Date?, Date?) = (nil, nil)
        var peer: String?
    }

    let start: Date
    let transactions: [Transaction]

    init(start: Date, transactions: [Transaction]) {
        self.start = start
        self.transactions = transactions
    }

    init(_ metrics: URLSessionTaskMetrics) {
        start = metrics.taskInterval.start
        transactions = metrics.transactionMetrics.map { metric in
            Transaction(
                reused: metric.isReusedConnection,
                fetch: metric.fetchStartDate,
                dns: (metric.domainLookupStartDate, metric.domainLookupEndDate),
                connect: (metric.connectStartDate, metric.connectEndDate),
                tls: (metric.secureConnectionStartDate, metric.secureConnectionEndDate),
                sent: (metric.requestStartDate, metric.requestEndDate),
                response: (metric.responseStartDate, metric.responseEndDate),
                peer: metric.remoteAddress
            )
        }
    }

    var description: String {
        guard !transactions.isEmpty else { return "no connection was attempted" }
        return transactions.enumerated().map { index, item in
            [
                "#\(index + 1) reused=\(item.reused)",
                "fetch=\(item.fetch.map(offset) ?? "-")",
                "dns=\(span(item.dns))",
                "connect=\(span(item.connect))",
                "tls=\(span(item.tls))",
                "sent=\(span(item.sent))",
                // From the request's last byte to the answer's first: the gateway's turn.
                "firstByte=\(span((item.sent.1, item.response.0)))",
                "body=\(span(item.response))",
                "peer=\(item.peer ?? "-")",
            ].joined(separator: " ")
        }.joined(separator: "; ")
    }

    private func offset(_ date: Date) -> String {
        String(format: "+%.2fs", date.timeIntervalSince(start))
    }

    private func span(_ phase: (Date?, Date?)) -> String {
        guard let begun = phase.0 else { return "-" }
        guard let ended = phase.1 else { return offset(begun) + " unfinished" }
        return offset(begun) + String(format: " %.2fs", ended.timeIntervalSince(begun))
    }
}
