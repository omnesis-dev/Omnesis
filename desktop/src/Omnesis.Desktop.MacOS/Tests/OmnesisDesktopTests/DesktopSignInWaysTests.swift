// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// The ways a sign-in can end, and starting over on another one: a scripted library and a real listener.
@MainActor
final class DesktopSignInWaysTests: XCTestCase {
    private static let port: UInt16 = 38519
    private static let usual = "https://library.example.com/oauth/callback"
    private static let other = "https://signin.example.com/return"

    func testAnAddressInUseGoesAnotherWayWhichOpensItsOwnPage() async throws {
        let holder = await hold()
        XCTAssertNotNil(holder)
        defer { holder?.close() }
        let script = WaysScript()
        script.challenges = [Self.challenge("loopback", otherWay: ["way-1"]), Self.challenge("page", otherWay: ["way-1", "way-2"])]
        let (flow, close) = try flow(script)
        defer { close() }
        await flow.begin()
        try await wait { flow.auth?.pendingChallenge != nil }
        XCTAssertFalse(flow.opensNextPage)
        var opened: [String] = []
        let isOpen = await flow.openSignIn(at: signInURL(), in: { opened.append($0.absoluteString)
            return true
        })
        XCTAssertFalse(isOpen)
        XCTAssertEqual(opened, [])
        try await wait { flow.auth?.pendingChallenge != nil }
        XCTAssertTrue(flow.opensNextPage)
        XCTAssertFalse(flow.isChangingWay)
        XCTAssertEqual(script.started.count, 2)
        XCTAssertEqual(script.started[0]["returns"] as? NSDictionary, ["localhost": "caught", "page": true])
        XCTAssertEqual(script.started[1]["returns"] as? NSDictionary, ["localhost": "caught", "page": true, "skip": ["way-1"]])
        XCTAssertTrue(script.paths.contains("/admin/auth-flows/flow-1/cancel"))

        var broughtForward = 0
        flow.bringForward = { broughtForward += 1 }
        let returningToPage = try XCTUnwrap(URL(
            string: "https://accounts.example.com/authorize?state=s-1&redirect_uri=https%3A%2F%2Fsignin.example.com%2Freturn"
        ))
        let nowOpen = await flow.openSignIn(at: returningToPage, in: { opened.append($0.absoluteString)
            return true
        })
        XCTAssertTrue(nowOpen)
        let start = "https://signin.example.com/start#to=https%3A%2F%2Flibrary.example.com&next=https%3A%2F%2Faccounts"
        XCTAssertTrue(opened[0].hasPrefix(start))
        script.challenges = []
        try await wait { flow.auth?.pendingChallenge == nil }
        XCTAssertEqual(broughtForward, 1)
        await flow.cancel()
    }

    func testAnAddressInUseWithNoOtherWayOpensAnyway() async throws {
        let holder = await hold()
        defer { holder?.close() }
        let script = WaysScript()
        script.challenges = [Self.challenge("loopback", otherWay: nil)]
        let (flow, close) = try flow(script)
        defer { close() }
        await flow.begin()
        try await wait { flow.auth?.pendingChallenge != nil }
        let isOpen = await flow.openSignIn(at: signInURL(), in: { _ in true })
        XCTAssertTrue(isOpen)
        XCTAssertEqual(script.started.count, 1)
        await flow.cancel()
        XCTAssertFalse(flow.isChangingWay)
    }

    func testAnotherWayEndsOnTheLibraryWithNothingToHandBack() async throws {
        let script = WaysScript()
        script.challenges = [Self.challenge("page", otherWay: ["way-1"]), Self.challenge("gateway", otherWay: nil)]
        let (flow, close) = try flow(script)
        defer { close() }
        await flow.begin()
        try await wait { flow.auth?.pendingChallenge != nil }
        XCTAssertTrue(flow.hasAnotherWay)
        try await flow.signIn(without: XCTUnwrap(flow.otherWay))
        try await wait { flow.auth?.pendingChallenge?.challenge.via == "gateway" }
        XCTAssertFalse(flow.hasAnotherWay)
        XCTAssertEqual((script.started[1]["returns"] as? [String: Any])?["skip"] as? [String], ["way-1"])
        var opened: [URL] = []
        var broughtForward = 0
        flow.bringForward = { broughtForward += 1 }
        _ = await flow.openSignIn(at: signInURL(), in: { opened.append($0)
            return true
        })
        XCTAssertEqual(opened, [signInURL()])
        script.challenges = []
        try await wait { broughtForward == 1 }
        XCTAssertFalse(script.paths.contains { $0.hasSuffix("/code") })
        await flow.cancel()
    }

    func testAnotherWayLetsGoOfTheAddressAndIgnoresALateReturn() async throws {
        for late in ["code=late", "error=access_denied"] {
            let script = WaysScript()
            script.challenges = [Self.challenge("loopback", otherWay: ["way-1"]), Self.challenge("page", otherWay: nil)]
            let (flow, close) = try flow(script)
            defer { close() }
            var broughtForward = 0
            flow.bringForward = { broughtForward += 1 }
            await flow.begin()
            try await wait { flow.auth?.pendingChallenge != nil }
            let isOpen = await flow.openSignIn(at: signInURL(), in: { _ in true })
            XCTAssertTrue(isOpen)
            let taken = await hold()
            XCTAssertNil(taken, "The app listens on the address")
            try browseWithoutYielding(late)
            try await flow.signIn(without: XCTUnwrap(flow.otherWay))
            try await wait { flow.auth?.pendingChallenge?.challenge.via == "page" }
            let holder = await hold()
            XCTAssertNotNil(holder, "The address is free")
            holder?.close()
            XCTAssertEqual(script.started.count, 2)
            XCTAssertFalse(script.paths.contains { $0.hasSuffix("/code") })
            XCTAssertEqual(script.paths.filter { $0.hasSuffix("/cancel") }, ["/admin/auth-flows/flow-1/cancel"])
            XCTAssertEqual(broughtForward, 0)
            XCTAssertFalse(flow.signInReturned)
            XCTAssertNil(flow.browserRefusal)
            await flow.cancel()
        }
    }

    func testPickingAWayStartsOverWithoutTheOthers() async throws {
        let script = WaysScript()
        var listed = Self.challenge("page", otherWay: ["way-1"])
        listed["ways"] = [
            ["via": "gateway", "address": Self.usual, "skip": ["way-1", "way-3"]],
            ["via": "page", "address": Self.other, "skip": ["way-2", "way-3"], "current": true],
        ]
        var picked = Self.challenge("gateway", otherWay: nil)
        picked["ways"] = listed["ways"]
        script.challenges = [listed, picked]
        let (flow, close) = try flow(script)
        defer { close() }
        await flow.begin()
        try await wait { flow.returnWays.count == 2 }
        await flow.signIn(without: flow.returnWays[0].skip)
        try await wait { flow.auth?.pendingChallenge?.challenge.via == "gateway" }
        XCTAssertTrue(flow.opensNextPage)
        XCTAssertTrue(flow.hasAnotherWay, "The list stays, though the library names no next way")
        XCTAssertNil(flow.otherWay)
        XCTAssertEqual((script.started[1]["returns"] as? [String: Any])?["skip"] as? [String], ["way-1", "way-3"])
        XCTAssertTrue(script.paths.contains("/admin/auth-flows/flow-1/cancel"))
        await flow.cancel()
    }

    func testARefusedAccessKeyIsEnteredAgainOnItsFieldsAndTheSignInStartsOver() async throws {
        for repairs in [false, true] {
            let script = WaysScript()
            script.ending = #"{"state":"error","errorMessage":"Invented doesn’t know this key","errorDetail":{"code":"credential-rejected","remedy":"Copy it again."}}"#
            let (flow, close) = try flow(
                script, credentials: credentials(addresses: Self.usual, options: [Self.usual]), repairs: repairs
            )
            defer { close() }
            await flow.begin()
            if flow.needsCredentials {
                flow.credentials["token"] = "mistyped"
                await flow.continueCredentials()
            }
            try await wait { flow.error != nil }
            XCTAssertEqual(flow.error, "Invented doesn’t know this key. Copy it again.")
            let recovery = SourceSetupRecovery(flow: flow)
            XCTAssertEqual(recovery.primary?.label, "Enter Them Again")
            XCTAssertNil(recovery.secondary)

            await flow.reviewCredentials()
            XCTAssertTrue(flow.needsCredentials)
            XCTAssertEqual(flow.credentialsStep, flow.descriptor.credentials?.wizard?.steps.count, "Straight to the fields")
            let starts = script.started.count
            script.ending = nil
            script.challenges = [Self.challenge("gateway", otherWay: nil)]
            flow.credentials["token"] = "invented"
            await flow.continueCredentials()
            try await wait { flow.auth?.pendingChallenge != nil }
            XCTAssertEqual(script.saved?["fields"] as? [String: String], ["token": "invented"], "No step had them registered")
            XCTAssertEqual(script.started.count, starts + 1)
            await flow.cancel()
        }
    }

    func testACancelledSignInIsSaidPlainlyAndCanBeTriedAgain() async throws {
        let refused = WaysScript()
        refused.ending = #"{"state":"error","errorMessage":"The token was refused","errorDetail":{"code":"denied","remedy":"Create a new one."}}"#
        let (reasoned, closeReasoned) = try self.flow(refused)
        defer { closeReasoned() }
        await reasoned.begin()
        try await wait { reasoned.error != nil }
        XCTAssertEqual(reasoned.error, "The token was refused. Create a new one.", "A platform may be the one that refuses")
        XCTAssertEqual(SourceSetupRecovery(flow: reasoned).title, "Nothing was connected")

        let script = WaysScript()
        script.ending = #"{"state":"error","errorMessage":"Nothing was connected.","errorDetail":{"code":"denied"}}"#
        let (flow, close) = try flow(script)
        defer { close() }
        await flow.begin()
        try await wait { flow.error != nil }
        XCTAssertEqual(flow.error, "Nothing was connected.")
        let recovery = SourceSetupRecovery(flow: flow)
        XCTAssertEqual(recovery.title, "Sign-in cancelled")
        XCTAssertEqual(recovery.primary?.label, "Try Again")
        XCTAssertNil(recovery.secondary)
        script.ending = nil
        script.challenges = [Self.challenge("gateway", otherWay: nil)]
        await flow.retry()
        try await wait { flow.auth?.pendingChallenge != nil }
        await flow.cancel()
    }

    func testNewReturnAddressesDoNotInterruptASignIn() async throws {
        let script = WaysScript()
        script.accounts = ["fictional-account"]
        let (flow, close) = try flow(script, credentials: credentials(addresses: Self.usual, options: [Self.usual, Self.other]))
        defer { close() }
        await flow.begin()
        flow.credentials["token"] = "invented"
        script.challenges = [Self.challenge("gateway", otherWay: nil)]
        await flow.continueCredentials()
        try await wait { flow.auth?.pendingChallenge != nil }
        script.setDescriptor(credentials: credentials(addresses: "\(Self.usual) \(Self.other)", options: [Self.other, Self.usual]))
        script.challenges = []
        script.isCompleted = true
        try await wait { script.paths.contains("/admin/sources") }
        XCTAssertFalse(flow.needsDescriptorReview)
        XCTAssertEqual(flow.descriptor.credentials?.fields.last?.default, "\(Self.usual) \(Self.other)")
        await flow.cancel()
    }

    func testAChangedCredentialStillAsksForAReview() async throws {
        let script = WaysScript()
        script.accounts = ["fictional-account"]
        let (flow, close) = try flow(script, credentials: credentials(addresses: Self.usual, options: [Self.usual, Self.other]))
        defer { close() }
        await flow.begin()
        flow.credentials["token"] = "invented"
        script.challenges = [Self.challenge("gateway", otherWay: nil)]
        await flow.continueCredentials()
        try await wait { flow.auth?.pendingChallenge != nil }
        script.setDescriptor(credentials: credentials(
            addresses: Self.usual, options: [Self.usual, Self.other], more: #"{"name":"region","label":"Region"},"#
        ))
        script.challenges = []
        script.isCompleted = true
        try await wait { flow.needsDescriptorReview }
        XCTAssertFalse(script.paths.contains("/admin/sources/add"))
        await flow.cancel()
    }

    func testHiddenCredentialsFollowTheListTheLibraryOffersNow() async throws {
        let script = WaysScript()
        let third = "https://third.example.com/return"
        let (flow, close) = try flow(script, credentials: credentials(addresses: Self.usual, options: [Self.usual, Self.other]))
        defer { close() }
        script.challenges = [Self.challenge("gateway", otherWay: nil)]
        func save(_ expected: [String: String], line: UInt = #line) async {
            flow.credentials["token"] = "invented"
            await flow.continueCredentials()
            // A guide that changed since it was read is shown again before anything is saved.
            if flow.needsCredentials { await flow.continueCredentials() }
            XCTAssertEqual(script.saved?["fields"] as? [String: String], expected, line: line)
            await flow.reviewCredentials()
        }
        await flow.begin()
        flow.sawCredentialsSteps = true
        flow.credentials["address"] = Self.other
        await save(["token": "invented", "address": Self.other, "addresses": Self.usual])

        let longer = "\(Self.usual) \(third)"
        script.setDescriptor(credentials: credentials(addresses: longer, options: [Self.usual, Self.other, third]))
        await save(["token": "invented", "address": Self.other, "addresses": longer])

        script.setDescriptor(credentials: credentials(addresses: longer, options: [Self.usual, third]))
        await save(["token": "invented", "address": Self.usual, "addresses": longer])
        await flow.cancel()
    }

    func testHiddenCredentialsAreSentWithTheChosenOnes() async throws {
        let script = WaysScript()
        script.challenges = [Self.challenge("gateway", otherWay: nil)]
        let credentials = """
        "credentials":{"fileKey":"invented-key","required":true,"fields":[
          {"name":"token","label":"Access key"},
          {"name":"tier","label":"Tier","hidden":true},
          {"name":"address","label":"Return address","hidden":true,"default":"\(Self.usual)",
           "options":[{"value":"\(Self.usual)","label":"Library"},{"value":"\(Self.other)","label":"Sign-in page"}]},
          {"name":"addresses","label":"Registered","hidden":true,"default":"\(Self.usual)"}
        ],"wizard":{"intro":"","why":"","estMinutes":1,"steps":[
          {"kind":"instruction","title":"Paste","body":"Paste `\(Self.usual)`.","choose":"address","template":"{x}"}
        ]}},
        """
        let (flow, close) = try flow(script, credentials: credentials)
        defer { close() }
        await flow.begin()
        XCTAssertTrue(flow.needsCredentials)
        let spec = try XCTUnwrap(flow.descriptor.credentials)
        let step = try XCTUnwrap(spec.wizard?.steps.first)
        XCTAssertEqual(spec.shownFields.map(\.name), ["token"])
        XCTAssertEqual(spec.choice(on: step)?.name, "address")
        XCTAssertEqual(spec.text(of: step, with: flow.credentials), "Paste `\(Self.usual)`.")
        flow.credentials["address"] = Self.other
        XCTAssertEqual(spec.text(of: step, with: flow.credentials), "Paste `\(Self.other)`.")

        await flow.continueCredentials()
        XCTAssertEqual(flow.fieldProblems, ["token": "Enter the access key."])
        XCTAssertNil(flow.error)
        flow.credentials["token"] = "invented"
        flow.sawCredentialsSteps = true
        await flow.continueCredentials()
        XCTAssertEqual(
            script.saved?["fields"] as? [String: String],
            ["token": "invented", "address": Self.other, "addresses": Self.usual]
        )
        await flow.reviewCredentials()
        XCTAssertNil(flow.credentials["token"])
        XCTAssertEqual(flow.credentials["address"], Self.other, "The choice is offered again as it was made")
        await flow.cancel()
    }

    // MARK: - Support

    /// Setup that saves the list of `addresses` and has one of `options` picked.
    private func credentials(addresses: String, options: [String], more: String = "") -> String {
        let choices = options.map { #"{"value":"\#($0)","label":"\#($0)"}"# }.joined(separator: ",")
        return """
        "credentials":{"fileKey":"invented-key","required":true,"fields":[
          {"name":"token","label":"Access key"},\(more)
          {"name":"address","label":"Return address","hidden":true,"default":"\(options[0])","options":[\(choices)]},
          {"name":"addresses","label":"Registered","hidden":true,"default":"\(addresses)"}
        ],"wizard":{"intro":"","why":"","estMinutes":1,"steps":[
          {"kind":"instruction","title":"Paste","body":"Paste `\(options[0])`.","choose":"address"}
        ]}},
        """
    }

    /// Has the browser come back without letting the app hear of it before the test goes on.
    private func browseWithoutYielding(_ query: String) throws {
        let url = try XCTUnwrap(URL(string: "http://localhost:\(Self.port)/cb?state=s-1&\(query)"))
        let answered = DispatchSemaphore(value: 0)
        let session = URLSession(configuration: .ephemeral)
        session.dataTask(with: url) { _, _, _ in answered.signal() }.resume()
        XCTAssertEqual(answered.wait(timeout: .now() + 10), .success)
        session.finishTasksAndInvalidate()
    }

    private static func challenge(_ via: String, otherWay: [String]?) -> [String: Any] {
        var challenge: [String: Any] = [
            "kind": "redirect", "title": "Sign in", "via": via, "url": signInURL().absoluteString, "catchable": true,
        ]
        if via == "page" { challenge["page"] = other }
        challenge["otherWay"] = otherWay
        return challenge
    }

    private static func signInURL() -> URL {
        URL(string: "https://accounts.example.com/authorize?state=s-1&redirect_uri=http%3A%2F%2Flocalhost%3A\(port)%2Fcb")!
    }

    private func signInURL() -> URL {
        Self.signInURL()
    }

    /// Something else on this Mac that holds the address.
    private func hold() async -> DesktopSignInCatcher? {
        await DesktopSignInCatcher.start(
            plan: DesktopSignInPlan(host: "localhost", port: Self.port, path: "/", state: "other"),
            pages: DesktopSourceFlow.returnPages
        )
    }

    private func flow(_ script: WaysScript, credentials: String = "", repairs: Bool = false) throws -> (DesktopSourceFlow, () -> Void) {
        script.setDescriptor(credentials: credentials)
        let text = script.descriptor
        WaysURLProtocol.script = script
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WaysURLProtocol.self]
        let session = URLSession(configuration: config)
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: Data(
            #"{"url":"https://library.example.com","token":"invented-token","collectorDeviceId":"local"}"#.utf8
        ))
        let flow = try DesktopSourceFlow(
            descriptor: JSONDecoder().decode(DesktopDescriptor.self, from: Data(text.utf8)),
            api: DesktopAPI(connection: connection, sessionOverride: session),
            accountId: repairs ? "fictional-account" : nil
        )
        flow.bringForward = {}
        return (flow, {
            session.invalidateAndCancel()
            WaysURLProtocol.script = nil
        })
    }

    private func wait(_ condition: () throws -> Bool) async throws {
        for _ in 0 ..< 250 {
            if try condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("The sign-in never got there")
    }
}

/// A library whose sign-ins each go through one of `challenges`, in turn.
private final class WaysScript: @unchecked Sendable {
    private let lock = NSLock()
    private var seen: [(path: String, body: [String: Any])] = []
    private var scripted: [[String: Any]] = []
    private var described = ""
    private var completed = false
    private var ended: String?
    /// The accounts a completed sign-in covers.
    var accounts: [String] = []

    var descriptor: String {
        lock.withLock { described }
    }

    func setDescriptor(credentials: String) {
        lock.withLock {
            described = """
            {"id":"invented","name":"Invented","description":"Fictional source","hasAuthFlow":true,"hasDiscover":false,\(credentials)
             "permissionRequirements":[],"devices":[{"id":"studio","name":"Studio computer"}]}
            """
        }
    }

    var isCompleted: Bool {
        get { lock.withLock { completed } }
        set { lock.withLock { completed = newValue } }
    }

    /// The report of a sign-in that ended with an error.
    var ending: String? {
        get { lock.withLock { ended } }
        set { lock.withLock { ended = newValue } }
    }

    /// None left means that the sign-in is being completed.
    var challenges: [[String: Any]] {
        get { lock.withLock { scripted } }
        set { lock.withLock { scripted = newValue } }
    }

    var paths: [String] {
        lock.withLock { seen.map(\.path) }
    }

    var started: [[String: Any]] {
        lock.withLock { seen.filter { $0.path == "/admin/auth-flows" }.map(\.body) }
    }

    var saved: [String: Any]? {
        lock.withLock { seen.last { $0.path == "/admin/credentials/invented-key" }?.body }
    }

    func answer(_ request: URLRequest) -> String {
        let path = request.url?.path ?? ""
        var body: [String: Any] = [:]
        if let stream = request.httpBodyStream {
            stream.open()
            body = (try? JSONSerialization.jsonObject(with: stream) as? [String: Any]) ?? [:]
            stream.close()
        }
        return lock.withLock {
            seen.append((path, body))
            let starts = seen.filter { $0.path == "/admin/auth-flows" }.count
            switch path {
            case "/admin/devices":
                return #"{"items":[{"id":"studio","name":"Studio computer","kind":"collector","revokedAt":null}]}"#
            case "/admin/sources/descriptors":
                return #"{"deviceId":"studio","items":[\#(described)]}"#
            case "/admin/credentials":
                return #"{"items":[{"fileKey":"invented-key","configured":false}]}"#
            case "/admin/sources":
                return #"{"items":[]}"#
            case "/admin/auth-flows":
                return #"{"flowId":"flow-\#(starts)"}"#
            case "/admin/auth-flows/flow-\(starts)":
                if completed {
                    let ids = accounts.map { "\"\($0)\"" }.joined(separator: ",")
                    return #"{"state":"completed","resolvedAccountIds":[\#(ids)]}"#
                }
                if let ended { return ended }
                guard !scripted.isEmpty else { return #"{"state":"completing"}"# }
                let challenge = scripted[min(starts, scripted.count) - 1]
                let record: [String: Any] = [
                    "state": "awaiting-user",
                    "pendingChallenge": ["id": "q-\(starts)", "expectsAnswer": true, "challenge": challenge],
                ]
                return (try? JSONSerialization.data(withJSONObject: record)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
            default:
                return "{}"
            }
        }
    }
}

private final class WaysURLProtocol: URLProtocol {
    nonisolated(unsafe) static var script: WaysScript?

    override static func canInit(with _: URLRequest) -> Bool {
        true
    }

    override static func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let url = request.url, let text = Self.script?.answer(request),
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(text.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
