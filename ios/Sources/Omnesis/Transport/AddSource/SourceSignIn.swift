// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// One running sign-in, followed by reading its record until it is over.
///
/// The record holds everything the screen needs, so the person can leave for
/// a browser for as long as the sign-in lives: the next read picks up
/// wherever it has got to.
@MainActor
@Observable
final class SourceSignIn {
    struct Problem: Equatable {
        var message: String
        var remedy: String?
        /// When a new attempt is worth making, in words.
        var wait: String?
        /// The credentials the provider lacks, when that is what stopped it.
        var missingCredentials: String?
        /// The provider, or the source, turned the credentials down.
        var areCredentialsRejected = false
        /// The person said no at the provider.
        var isDeclined = false

        static var declined: Self {
            Self(message: AddSourceCopy.declinedTitle, remedy: AddSourceCopy.declinedText, isDeclined: true)
        }
    }

    enum Outcome: Equatable {
        case finished(SignInRecord)
        case failed(Problem)
        /// The person left; nobody is waiting for the result.
        case cancelled
    }

    private(set) var step: SignInStep = .starting
    /// What the provider says is going on while its question stands.
    private(set) var status: String?
    /// The gateway cannot be reached; the sign-in itself goes on there.
    private(set) var isReconnecting = false
    /// An answer is on its way.
    private(set) var isSending = false
    /// Why the last answer was not taken.
    var answerProblem: String?
    /// What came of the last answer, when nothing is wrong.
    private(set) var note: String?
    /// The provider's page, opened on this phone.
    let visit: SignInVisit
    /// Whether the sign-in comes back here by itself. It does not when this
    /// phone uses the address it returns to for something else.
    private(set) var comesBack = true
    /// A code that came back and that the gateway has not been given yet.
    private(set) var unsentCode: CaughtCode?

    /// Says what became of a code, never the code or the address it came with.
    @ObservationIgnored private static let log = AppLog.make(category: "signin")
    @ObservationIgnored private let gateway: AddSourceGateway
    @ObservationIgnored private let interval: Duration
    @ObservationIgnored private var flowId: String?
    @ObservationIgnored private var pause: Task<Void, Never>?
    @ObservationIgnored private var isCancelled = false
    @ObservationIgnored private var refusal: Problem?
    /// What this sign-in was started without, once it has started over.
    @ObservationIgnored private var skipped: [String]?
    /// What to start over without, from the moment another way is wanted.
    @ObservationIgnored private var nextSkip: [String]?
    /// The next page opens without being asked: the person already did.
    @ObservationIgnored private var opensNextPage = false

    struct CaughtCode: Equatable {
        var code: String
        var scope: String?
    }

    init(
        gateway: AddSourceGateway,
        browser: SignInBrowser? = nil,
        interval: Duration = .milliseconds(1200)
    ) {
        self.gateway = gateway
        self.interval = interval
        visit = SignInVisit(browser: browser ?? SystemSignInBrowser())
        visit.onReturn = { [weak self] in self?.take($0) }
    }

    /// A sign-in stopped at one step, for previews.
    init(
        gateway: AddSourceGateway,
        showing step: SignInStep,
        isReconnecting: Bool = false,
        problem: String? = nil,
        visit phase: SignInVisit.Phase = .notOpened,
        unsentCode: CaughtCode? = nil,
        isSending: Bool = false
    ) {
        self.gateway = gateway
        interval = .seconds(3600)
        visit = SignInVisit(browser: SystemSignInBrowser(), phase: phase)
        self.unsentCode = unsentCode
        self.isSending = isSending
        self.step = step
        self.isReconnecting = isReconnecting
        answerProblem = problem
    }

    /// Starts the sign-in and follows it to its end.
    func run(_ request: SignInRequest, acceptsAuthCode: Bool) async -> Outcome {
        defer { visit.end() }
        var request = request
        do {
            while true {
                let flowId = try await gateway.startSignIn(request)
                self.flowId = flowId
                // The person left while the gateway was starting it.
                if isCancelled { return stop(flowId) }
                if let outcome = await follow(flowId, acceptsAuthCode: acceptsAuthCode) { return outcome }
                self.flowId = nil
                show(.starting)
                try? await gateway.cancelSignIn(flowId: flowId, reason: nil)
                if isCancelled { return .cancelled }
                request.returns.skip = nextSkip
                skipped = nextSkip
                nextSkip = nil
                comesBack = true
                opensNextPage = true
            }
        } catch {
            return isCancelled ? .cancelled : .failed(Problem(message: AddSourceFailure.message(for: error)))
        }
    }

    /// Reads the sign-in to its end; nil when it has to start over another way.
    private func follow(_ flowId: String, acceptsAuthCode: Bool) async -> Outcome? {
        var failures = 0
        while !isCancelled {
            if let refusal { return .failed(refusal) }
            if nextSkip != nil { return nil }
            do {
                let record = try await gateway.signIn(flowId: flowId)
                if isCancelled || refusal != nil { continue }
                failures = 0
                isReconnecting = false
                if record.state == "completed" { return .finished(record) }
                if nextSkip != nil { continue }
                if record.state == "error" { return .failed(Problem(record)) }
                status = record.pendingChallenge == nil ? nil : record.message
                show(SignInStep(record, acceptsAuthCode: acceptsAuthCode, hasStartedOver: skipped != nil))
            } catch _ where nextSkip != nil && !isCancelled {
                continue
            } catch GatewayClient.Error.notFound {
                return isCancelled ? .cancelled : .failed(Problem(message: AddSourceCopy.signInExpired))
            } catch {
                if isCancelled { break }
                guard AddSourceFailure.isPassing(error) else {
                    _ = stop(flowId)
                    return .failed(Problem(message: AddSourceFailure.message(for: error)))
                }
                failures += 1
                Self.log.notice("Sign-in read failed: \(SystemSignInBrowser.describe(error), privacy: .public)")
                // One lost read is what coming back from the browser looks like.
                isReconnecting = failures > 1
            }
            await rest(interval * min(max(failures, 1), 6))
        }
        return .cancelled
    }

    private func show(_ next: SignInStep) {
        guard next != step else { return }
        // The same sign-in with other details still wants the code that came back.
        if next.route == nil || next.route != step.route {
            answerProblem = nil
            note = nil
            unsentCode = nil
        }
        if next.route != step.route { visit.reset() }
        step = next
        guard opensNextPage, case .page = next else { return }
        opensNextPage = false
        Task { await openPage() }
    }

    private func rest(_ duration: Duration) async {
        guard !isCancelled else { return }
        let sleep = Task { _ = try? await Task.sleep(for: duration) }
        pause = sleep
        await sleep.value
        pause = nil
    }

    /// Reads the record now, for when the app is back in front.
    func readNow() {
        pause?.cancel()
    }

    /// Leaves the sign-in, and has the gateway stop it.
    func cancel() {
        guard !isCancelled else { return }
        isCancelled = true
        visit.end()
        pause?.cancel()
        if let flowId { _ = stop(flowId) }
    }

    private func stop(_ flowId: String, reason: SignInCancelReason? = nil) -> Outcome {
        self.flowId = nil
        let gateway = gateway
        Task { try? await gateway.cancelSignIn(flowId: flowId, reason: reason) }
        return .cancelled
    }

    // MARK: - Signing in on this phone

    /// Opens the provider's page over the app and waits for it to come back.
    func openPage() async {
        guard !isCancelled, case .page(let page) = step, let route = page.route, await !(visit.open(route)) else { return }
        // Something else on this phone uses the address the sign-in returns to.
        if let otherWay = page.otherWay, otherWay != skipped {
            startOver(without: otherWay)
        } else {
            comesBack = false
        }
    }

    /// Starts over with a sign-in that comes back another way, and opens its
    /// page. `skip` is what the page on the screen gave for that way.
    func signInAnotherWay(without skip: [String]) {
        guard !isCancelled, case .page(let page) = step,
              page.otherWay == skip || page.ways.contains(where: { $0.skip == skip }) else { return }
        startOver(without: skip)
    }

    private func startOver(without ways: [String]) {
        nextSkip = ways
        readNow()
    }

    /// Takes an address this app was opened with.
    func receive(_ address: URL) {
        guard case .page(let page) = step, let route = page.route else { return }
        visit.receive(address, on: route)
    }

    private func take(_ back: SignInReturn) {
        // The person is leaving this sign-in for another way.
        guard nextSkip == nil else { return }
        switch back {
        case .ignored: break
        case .code(let code, let scope):
            unsentCode = CaughtCode(code: code, scope: scope)
            Task { await sendCaughtCode() }
        case .refused(let denied):
            refusal = denied ? .declined : Problem(message: AddSourceCopy.signInRefused)
            if let flowId { _ = stop(flowId, reason: denied ? .denied : .failed) }
            readNow()
        }
    }

    /// Hands the gateway the code that came back. The code cannot be had twice,
    /// so a connection that is gone for a moment is waited out.
    func sendCaughtCode() async {
        guard let caught = unsentCode else { return }
        for attempt in 1 ... 5 {
            // Another answer on its way would turn this one away unsent.
            while isSending, unsentCode == caught, !isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
            }
            guard unsentCode == caught, flowId != nil else {
                return Self.log.notice("The caught code is no longer waiting to be sent")
            }
            Self.log.notice("Sending the caught code, attempt \(attempt, privacy: .public)")
            let isUnreachable = await send(settled: AddSourceCopy.codeSubmitted) { gateway, flowId in
                try await gateway.sendSignInCode(flowId: flowId, code: caught.code, scope: caught.scope)
            }
            Self.log.notice("The caught code was \(isUnreachable ? "not delivered" : "answered", privacy: .public)")
            guard unsentCode == caught else { return }
            guard isUnreachable, !isCancelled else { return unsentCode = nil }
            guard attempt < 5 else { return }
            try? await Task.sleep(for: interval * attempt)
        }
    }

    // MARK: - Answers

    /// Sends the last page's address, or the code in it.
    func submitCode(_ input: String) async {
        do {
            let code = try SignInAddress.code(from: input)
            await send(settled: AddSourceCopy.codeSubmitted) { gateway, flowId in
                try await gateway.sendSignInCode(flowId: flowId, code: code, scope: nil)
            }
        } catch {
            answerProblem = (error as? SignInAddress.PasteProblem)?.message ?? AddSourceCopy.codeInvalid
        }
    }

    func answer(_ question: SignInStep.Question, with answer: [String: String]) async {
        await send(settled: nil) { gateway, flowId in
            try await gateway.answerSignIn(flowId: flowId, challengeId: question.id, answer: answer)
        }
    }

    /// Passes on what the provider's own window reported. It can report more
    /// than once, and the sign-in goes on until the provider is done.
    func submitWidgetResult(token: String, metadata: JSONValue) async {
        await send(settled: AddSourceCopy.waiting) { gateway, flowId in
            try await gateway.sendWidgetResult(flowId: flowId, token: token, metadata: metadata)
        }
    }

    /// Answers whether the gateway could not be reached, so the same answer is
    /// worth sending again.
    @discardableResult
    private func send(
        settled: String?,
        _ request: @Sendable (AddSourceGateway, String) async throws -> Void
    ) async
        -> Bool {
        guard let flowId, !isSending else { return false }
        isSending = true
        answerProblem = nil
        defer {
            isSending = false
            readNow()
        }
        do {
            try await request(gateway, flowId)
            if flowId == self.flowId { note = settled }
        } catch {
            // The sign-in this answered was left for another way.
            guard flowId == self.flowId else { return false }
            if case GatewayClient.Error.serverError(409, _) = error {
                note = AddSourceCopy.codeAlready
            } else if !isCancelled {
                Self.log.notice("Sign-in answer failed: \(SystemSignInBrowser.describe(error), privacy: .public)")
                answerProblem = AddSourceFailure.message(for: error)
                return AddSourceFailure.isPassing(error)
            }
        }
        return false
    }
}

extension SourceSignIn.Problem {
    init(_ record: SignInRecord) {
        if record.errorDetail?.code == "denied" {
            // A source also reports this when a platform turns the account
            // down, so its own words are kept wherever it gave any.
            self = .declined
            let said = record.errorMessage?.trimmingCharacters(in: .whitespacesAndNewlines)
            let given = [said == AddSourceCopy.declinedText ? nil : said, record.errorDetail?.remedy]
                .compactMap { $0 }.filter { !$0.isEmpty }
            if !given.isEmpty {
                message = AddSourceCopy.declinedText
                remedy = given.joined(separator: "\n")
            }
            return
        }
        message = record.errorMessage ?? AddSourceCopy.signInFailed
        remedy = record.errorDetail?.remedy
        wait = SourceMoment.wait(milliseconds: record.errorDetail?.retryAfterMs)
        missingCredentials = record.errorDetail?.code == "missing-credentials" ? record.errorDetail?.fileKey : nil
        areCredentialsRejected = record.errorDetail?.code == "credential-rejected"
    }
}
