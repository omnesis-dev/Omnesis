// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A sign-in opened on this phone, from the page to the gateway having its code.
@MainActor
final class SignInOnThisPhoneTests: XCTestCase {
    /// A browser a test ends the way a person or a page would.
    private final class ScriptedBrowser: SignInBrowser {
        private(set) var opened: [URL] = []
        private var ending: CheckedContinuation<URL?, Never>?

        var isOpen: Bool {
            ending != nil
        }

        func open(_ url: URL) async -> URL? {
            opened.append(url)
            return await withCheckedContinuation { ending = $0 }
        }

        func end(at url: URL? = nil) {
            ending?.resume(returning: url)
            ending = nil
        }

        func close() {
            end()
        }
    }

    private let gateway = ScriptedAddSourceGateway()
    private let browser = ScriptedBrowser()
    private static let page = "https://signin.example.com/return"
    /// Different for every test, so tests that run side by side do not meet.
    private let port = UInt16.random(in: 20000 ... 40000)

    private func record(state: String, via: String = "loopback") -> SignInRecord {
        var challenge = SignInChallenge(kind: "redirect", title: "Sign in")
        let redirect = via == "page" ? "https%3A%2F%2Fsignin.example.com%2Freturn" : "http%3A%2F%2Flocalhost%3A\(port)%2Fcb"
        challenge.url = "https://accounts.example.com/o?redirect_uri=\(redirect)&state=\(state)"
        challenge.via = via
        challenge.page = via == "page" ? Self.page : nil
        var record = SignInRecord(state: "awaiting")
        record.pendingChallenge = .init(id: "q-\(state)", challenge: challenge)
        return record
    }

    /// A sign-in that has reached its page.
    private func started(_ records: SignInRecord...) async -> (SourceSignIn, Task<SourceSignIn.Outcome, Never>) {
        gateway.records = records.map { .success($0) }
        let signIn = SourceSignIn(gateway: gateway, browser: browser, interval: .milliseconds(2))
        let run = Task { await signIn.run(SignInRequest(sourceType: "mail", deviceId: "studio"), acceptsAuthCode: true) }
        await wait("the page") { if case .page = signIn.step { true } else { false } }
        return (signIn, run)
    }

    private func wait(_ what: String, _ condition: () -> Bool) async {
        for _ in 0 ..< 1000 {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("timed out waiting for \(what)")
    }

    private func open(_ signIn: SourceSignIn) async {
        await signIn.openPage()
        await wait("the browser") { self.browser.isOpen }
    }

    private func finish(_ run: Task<SourceSignIn.Outcome, Never>) async -> SourceSignIn.Outcome {
        gateway.records = [.success(SignInRecord(state: "completed"))]
        return await run.value
    }

    private func browse(_ query: String) async throws -> Int? {
        let url = try XCTUnwrap(URL(string: "http://localhost:\(port)/cb?\(query)"))
        let (_, response) = try await URLSession(configuration: .ephemeral).data(from: url)
        return (response as? HTTPURLResponse)?.statusCode
    }

    func testTheCodeIsPassedOnAndThePageCloses() async throws {
        let (signIn, run) = await started(record(state: "s-1"))
        await open(signIn)
        XCTAssertEqual(signIn.visit.phase, .open)
        XCTAssertEqual(browser.opened.count, 1)
        let status = try await browse("code=abc&state=s-1&scope=read")
        XCTAssertEqual(status, 200)
        await wait("the code") { self.gateway.calls.contains("code abc read") }
        XCTAssertEqual(signIn.visit.phase, .back)
        XCTAssertFalse(browser.isOpen)
        let outcome = await finish(run)
        XCTAssertEqual(outcome, .finished(SignInRecord(state: "completed")))
        XCTAssertNil(signIn.unsentCode)
    }

    func testARefusalSaysSoAndStopsTheSignIn() async throws {
        let (signIn, run) = await started(record(state: "s-1"))
        await open(signIn)
        _ = try await browse("error=access_denied&state=s-1")
        let outcome = await run.value
        XCTAssertEqual(outcome, .failed(.init(message: AddSourceCopy.signInDeclined)))
        await wait("the refusal") { self.gateway.calls.contains("cancel flow-1 denied") }
        XCTAssertFalse(browser.isOpen)
    }

    func testAnErrorOfTheProvidersIsNotCalledTheOwnersRefusal() async throws {
        let (signIn, run) = await started(record(state: "s-1"))
        await open(signIn)
        _ = try await browse("error=server_error&state=s-1")
        let outcome = await run.value
        XCTAssertEqual(outcome, .failed(.init(message: AddSourceCopy.signInRefused)))
        await wait("the end") { self.gateway.calls.contains("cancel flow-1 failed") }
    }

    func testClosingThePageKeepsTheSignInGoing() async throws {
        let (signIn, run) = await started(record(state: "s-1"))
        await open(signIn)
        XCTAssertTrue(SignInVisit.isPageOpen)
        browser.end()
        await wait("the page to be closed") { signIn.visit.phase == .closed }
        XCTAssertFalse(SignInVisit.isPageOpen)
        XCTAssertFalse(gateway.calls.contains { $0.hasPrefix("cancel") })
        await open(signIn)
        XCTAssertEqual(browser.opened.count, 2)
        _ = try await browse("code=abc&state=s-1")
        await wait("the code") { self.gateway.calls.contains("code abc") }
        _ = await finish(run)
    }

    func testAnAddressInUseGoesThroughTheSignInPage() async throws {
        let holder = await hold()
        let (signIn, run) = await started(record(state: "s-1"))
        gateway.records = [.success(record(state: "s-2", via: "page"))]
        await signIn.openPage()
        await wait("the sign-in page") { self.browser.isOpen }
        XCTAssertEqual(gateway.signInRequests.map(\.signInPage), [nil, true])
        XCTAssertTrue(gateway.calls.contains("cancel flow-1"))
        XCTAssertTrue(browser.opened[0].absoluteString.hasPrefix("https://signin.example.com/start#to=app&next="))
        try signIn.receive(XCTUnwrap(URL(string: "omnesis://sign-in?code=forged&state=s-1")))
        XCTAssertEqual(signIn.visit.phase, .open)
        browser.end(at: URL(string: "omnesis://sign-in?code=abc&state=s-2"))
        await wait("the code") { self.gateway.calls.contains("code abc") }
        XCTAssertFalse(gateway.calls.contains("code forged"))
        _ = await finish(run)
        await holder?.close()
    }

    func testAnOlderGatewayLeavesTheSignInToTheComputer() async {
        let holder = await hold()
        let (signIn, run) = await started(record(state: "s-1"))
        gateway.records = [.success(record(state: "s-2"))]
        await signIn.openPage()
        await wait("the way by hand") { !signIn.comesBack }
        XCTAssertEqual(gateway.signInRequests.count, 2)
        XCTAssertTrue(browser.opened.isEmpty)
        guard case .page(let page) = signIn.step else { return XCTFail("expected the page") }
        XCTAssertTrue(page.finishesOnCollector && page.acceptsPaste)
        _ = await finish(run)
        await holder?.close()
    }

    func testACodeIsKeptUntilTheGatewayHasIt() async throws {
        let (signIn, run) = await started(record(state: "s-1"))
        gateway.failures["code"] = URLError(.notConnectedToInternet)
        await open(signIn)
        _ = try await browse("code=abc&state=s-1")
        await wait("the attempts to run out") { self.gateway.calls.filter { $0 == "code abc" }.count == 5 && !signIn.isSending }
        XCTAssertEqual(signIn.unsentCode?.code, "abc")
        XCTAssertNotNil(signIn.answerProblem)
        gateway.failures = [:]
        await signIn.sendCaughtCode()
        XCTAssertNil(signIn.unsentCode)
        XCTAssertNil(signIn.answerProblem)
        _ = await finish(run)
    }

    func testComingBackFromTheBackgroundListensAgain() async throws {
        let (signIn, run) = await started(record(state: "s-1"))
        await open(signIn)
        signIn.visit.enterBackground()
        await signIn.visit.enterForeground()
        XCTAssertEqual(signIn.visit.phase, .open)
        _ = try await browse("code=abc&state=s-1")
        await wait("the code") { self.gateway.calls.contains("code abc") }
        _ = await finish(run)
    }

    func testLeavingStopsListening() async throws {
        let (signIn, run) = await started(record(state: "s-1"))
        await open(signIn)
        signIn.cancel()
        let outcome = await run.value
        XCTAssertEqual(outcome, .cancelled)
        XCTAssertFalse(browser.isOpen)
        for _ in 0 ..< 100 {
            guard await (try? browse("code=abc&state=s-1")) != nil else { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("the phone still listens")
    }

    /// Something else on this phone that holds the address.
    private func hold() async -> SignInCatcher? {
        let page = SignInCatcher.Page(title: "", text: "")
        return await SignInCatcher.listen(
            for: SignInCatchPlan(host: "localhost", port: port, path: "/", state: "other"),
            pages: .init(done: page, refused: page)
        ) { _ in }
    }
}
