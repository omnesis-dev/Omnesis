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

    private func record(state: String, via: String = "loopback", otherWay: [String]? = nil, catchable: Bool = true) -> SignInRecord {
        var challenge = SignInChallenge(kind: "redirect", title: "Sign in")
        let redirect = switch via {
        case "page": "https%3A%2F%2Fsignin.example.com%2Freturn"
        case "gateway": "https%3A%2F%2Fgateway.example.com%2Foauth%2Fcallback"
        default: "http%3A%2F%2Flocalhost%3A\(port)%2Fcb"
        }
        challenge.url = "https://accounts.example.com/o?redirect_uri=\(redirect)&state=\(state)"
        challenge.via = via
        challenge.page = via == "page" ? Self.page : nil
        challenge.otherWay = otherWay
        challenge.catchable = catchable
        var record = SignInRecord(state: "awaiting")
        record.pendingChallenge = .init(id: "q-\(state)", challenge: challenge)
        return record
    }

    /// A sign-in that has reached its page.
    private func started(_ records: SignInRecord...) async -> (SourceSignIn, Task<SourceSignIn.Outcome, Never>) {
        gateway.records = records.map { .success($0) }
        let signIn = SourceSignIn(gateway: gateway, browser: browser, interval: .milliseconds(2))
        let run = Task { await signIn.run(SignInRequest(sourceType: "mail", deviceId: "studio"), acceptsAuthCode: true) }
        await wait("the page") {
            if case .page = signIn.step {
                true
            } else {
                false
            }
        }
        return (signIn, run)
    }

    /// What the gateway answers with once the sign-in is started again.
    private func startsOver(with record: SignInRecord) {
        gateway.whileStarting = { [gateway] in gateway.records = [.success(record)] }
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

    /// Has the browser come back without letting the app hear of it before the test goes on.
    private func browseWithoutYielding(_ query: String) throws {
        let url = try XCTUnwrap(URL(string: "http://localhost:\(port)/cb?\(query)"))
        let answered = DispatchSemaphore(value: 0)
        let session = URLSession(configuration: .ephemeral)
        session.dataTask(with: url) { _, _, _ in answered.signal() }.resume()
        XCTAssertEqual(answered.wait(timeout: .now() + 10), .success)
        session.finishTasksAndInvalidate()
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
        XCTAssertEqual(outcome, .failed(.declined))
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
        browser.end()
        await wait("the page to be closed") { signIn.visit.phase == .closed }
        XCTAssertFalse(gateway.calls.contains { $0.hasPrefix("cancel") })
        await open(signIn)
        XCTAssertEqual(browser.opened.count, 2)
        _ = try await browse("code=abc&state=s-1")
        await wait("the code") { self.gateway.calls.contains("code abc") }
        _ = await finish(run)
    }

    func testAnAddressInUseGoesAnotherWay() async throws {
        let holder = await hold()
        let (signIn, run) = await started(record(state: "s-1", otherWay: ["way-1"]))
        startsOver(with: record(state: "s-2", via: "page"))
        await signIn.openPage()
        await wait("the sign-in page") { self.browser.isOpen }
        XCTAssertEqual(gateway.signInRequests.map(\.returns.skip), [nil, ["way-1"]])
        XCTAssertTrue(gateway.calls.contains("cancel flow-1"))
        XCTAssertEqual(browser.opened.first?.absoluteString.hasPrefix("https://signin.example.com/start#to=app&next="), true)
        try signIn.receive(XCTUnwrap(URL(string: "omnesis://sign-in?code=forged&state=s-1")))
        XCTAssertEqual(signIn.visit.phase, .open)
        browser.end(at: URL(string: "omnesis://sign-in?code=abc&state=s-2"))
        await wait("the code") { self.gateway.calls.contains("code abc") }
        XCTAssertFalse(gateway.calls.contains("code forged"))
        _ = await finish(run)
        await holder?.close()
    }

    func testAnAddressInUseWithNoOtherWayLeavesTheSignInToTheComputer() async {
        let holder = await hold()
        let (signIn, run) = await started(record(state: "s-1"))
        await signIn.openPage()
        XCTAssertFalse(signIn.comesBack)
        XCTAssertEqual(gateway.signInRequests.count, 1)
        XCTAssertTrue(browser.opened.isEmpty)
        guard case .page(let page) = signIn.step else { return XCTFail("expected the page") }
        XCTAssertTrue(page.finishesOnCollector && page.acceptsPaste)
        _ = await finish(run)
        await holder?.close()
    }

    func testAnAddressInUseIsNotAnsweredWithTheSameWayForever() async {
        let holder = await hold()
        let (signIn, run) = await started(record(state: "s-1", otherWay: ["way-1"]))
        startsOver(with: record(state: "s-2", otherWay: ["way-1"]))
        await signIn.openPage()
        await wait("the way by hand") { !signIn.comesBack }
        XCTAssertEqual(gateway.signInRequests.count, 2)
        XCTAssertTrue(browser.opened.isEmpty)
        _ = await finish(run)
        await holder?.close()
    }

    func testAnotherWayEndsOnTheGatewayAndClosesThePage() async {
        let (signIn, run) = await started(record(state: "s-1", via: "page", otherWay: ["way-1"]))
        await open(signIn)
        browser.end()
        await wait("the page to be closed") { signIn.visit.phase == .closed }
        startsOver(with: record(state: "s-2", via: "gateway"))
        signIn.signInAnotherWay(without: ["way-1"])
        await wait("the gateway's way") { self.browser.opened.count == 2 && self.browser.isOpen }
        XCTAssertEqual(gateway.signInRequests.map(\.returns.skip), [nil, ["way-1"]])
        XCTAssertTrue(gateway.calls.contains("cancel flow-1"))
        XCTAssertEqual(browser.opened.last?.host, "accounts.example.com")
        XCTAssertEqual(signIn.visit.phase, .open)

        browser.end()
        await wait("the page to be closed") { signIn.visit.phase == .closed }
        await open(signIn)
        gateway.records = [.success(SignInRecord(state: "completing"))]
        await wait("the browser to close") { !self.browser.isOpen }
        XCTAssertEqual(signIn.step, .finishing(nil))
        let outcome = await finish(run)
        XCTAssertEqual(outcome, .finished(SignInRecord(state: "completed")))
        XCTAssertFalse(gateway.calls.contains { $0.hasPrefix("code") })
    }

    func testAPickedWayIsStartedWithWhatItsRowGave() async {
        var first = record(state: "s-1", otherWay: ["way-1"])
        first.pendingChallenge?.challenge.ways = [
            ReturnWay(via: .loopback, address: "http://localhost:\(port)/cb", skip: ["b", "c"], isCurrent: true),
            ReturnWay(via: .gateway, address: "https://gateway.example.com/oauth/callback", skip: ["a", "c"]),
        ]
        let (signIn, run) = await started(first)
        signIn.signInAnotherWay(without: ["not", "listed"])
        startsOver(with: record(state: "s-2", via: "gateway"))
        signIn.signInAnotherWay(without: ["a", "c"])
        await wait("the gateway's way") { self.browser.isOpen }
        XCTAssertEqual(gateway.signInRequests.map(\.returns.skip), [nil, ["a", "c"]])
        XCTAssertTrue(gateway.calls.contains("cancel flow-1"))
        XCTAssertEqual(browser.opened.count, 1)
        _ = await finish(run)
    }

    func testAQuestionAfterTheGatewaysPageIsNotHiddenByIt() async {
        let (signIn, run) = await started(record(state: "s-1", via: "gateway", otherWay: ["way-1"]))
        await open(signIn)
        var asking = SignInRecord(state: "awaiting")
        asking.pendingChallenge = .init(id: "q", challenge: .init(kind: "code", title: "Enter the code"))
        gateway.records = [.success(asking)]
        await wait("the question") {
            if case .code = signIn.step {
                true
            } else {
                false
            }
        }
        XCTAssertFalse(browser.isOpen)
        XCTAssertEqual(signIn.visit.phase, .notOpened)
        _ = await finish(run)
    }

    func testASignInThatFinishedWhileAnotherWayWasAskedForIsNotStartedAgain() async {
        let (signIn, run) = await started(record(state: "s-1", via: "gateway", otherWay: ["way-1"]))
        gateway.records = [.success(SignInRecord(state: "completed"))]
        gateway.whileReading = { signIn.signInAnotherWay(without: ["way-1"]) }
        let outcome = await run.value
        XCTAssertEqual(outcome, .finished(SignInRecord(state: "completed")))
        XCTAssertEqual(gateway.signInRequests.count, 1)
        XCTAssertFalse(gateway.calls.contains { $0.hasPrefix("cancel") })
    }

    func testAnotherWayLetsGoOfTheAddressAndIgnoresALateReturn() async throws {
        for late in ["code=late", "error=access_denied"] {
            gateway.whileStarting = nil
            let earlier = gateway.signInRequests.count
            let (signIn, run) = await started(record(state: "s-1", otherWay: ["way-1"]))
            await open(signIn)
            startsOver(with: record(state: "s-2", via: "page"))
            try browseWithoutYielding("\(late)&state=s-1")
            signIn.signInAnotherWay(without: ["way-1"])
            await wait("the sign-in page") { self.gateway.signInRequests.count == earlier + 2 && self.browser.isOpen }
            var holder = await hold()
            for _ in 0 ..< 100 where holder == nil {
                try await Task.sleep(for: .milliseconds(20))
                holder = await hold()
            }
            XCTAssertNotNil(holder, "the phone still listens")
            await holder?.close()
            XCTAssertEqual(signIn.visit.phase, .open)
            XCTAssertNil(signIn.unsentCode)
            XCTAssertFalse(gateway.calls.contains { $0.hasPrefix("code") })
            let outcome = await finish(run)
            XCTAssertEqual(outcome, .finished(SignInRecord(state: "completed")))
        }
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

    func testACodeWaitsForAnAnswerAlreadyOnItsWay() async throws {
        let (signIn, run) = await started(record(state: "s-1"))
        await open(signIn)
        var isHeld = true
        gateway.whileSending = {
            while isHeld {
                try? await Task.sleep(for: .milliseconds(2))
            }
        }
        let pasted = Task { await signIn.submitCode("pasted") }
        await wait("the pasted code") { signIn.isSending }
        _ = try await browse("code=abc&state=s-1")
        await wait("the caught code") { signIn.unsentCode != nil }
        try await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(signIn.unsentCode?.code, "abc")
        XCTAssertFalse(gateway.calls.contains("code abc"))
        isHeld = false
        await pasted.value
        await wait("the caught code to be sent") { self.gateway.calls.contains("code abc") && signIn.unsentCode == nil }
        _ = await finish(run)
    }

    func testACodeIsKeptWhenOnlyThePagesDetailsChange() async throws {
        let (signIn, run) = await started(record(state: "s-1"))
        gateway.failures["code"] = URLError(.notConnectedToInternet)
        await open(signIn)
        _ = try await browse("code=abc&state=s-1")
        await wait("the attempts to run out") { self.gateway.calls.filter { $0 == "code abc" }.count == 5 && !signIn.isSending }
        gateway.records = [.success(record(state: "s-1", otherWay: ["localhost"]))]
        await wait("the new details") {
            if case .page(let page) = signIn.step { page.otherWay != nil } else { false }
        }
        XCTAssertEqual(signIn.unsentCode?.code, "abc")
        XCTAssertNotNil(signIn.answerProblem)
        XCTAssertEqual(signIn.visit.phase, .back)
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
