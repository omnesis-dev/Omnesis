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

    @ObservationIgnored private let gateway: AddSourceGateway
    @ObservationIgnored private let interval: Duration
    @ObservationIgnored private var flowId: String?
    @ObservationIgnored private var pause: Task<Void, Never>?
    @ObservationIgnored private var isCancelled = false

    init(gateway: AddSourceGateway, interval: Duration = .milliseconds(1200)) {
        self.gateway = gateway
        self.interval = interval
    }

    /// A sign-in stopped at one step, for previews.
    init(gateway: AddSourceGateway, showing step: SignInStep, isReconnecting: Bool = false, problem: String? = nil) {
        self.gateway = gateway
        interval = .seconds(3600)
        self.step = step
        self.isReconnecting = isReconnecting
        answerProblem = problem
    }

    /// Starts the sign-in and follows it to its end.
    func run(_ request: SignInRequest, acceptsAuthCode: Bool) async -> Outcome {
        do {
            let flowId = try await gateway.startSignIn(request)
            self.flowId = flowId
            // The person left while the gateway was starting it.
            if isCancelled { return stop(flowId) }
            return await follow(flowId, acceptsAuthCode: acceptsAuthCode)
        } catch {
            return isCancelled ? .cancelled : .failed(Problem(message: AddSourceFailure.message(for: error)))
        }
    }

    private func follow(_ flowId: String, acceptsAuthCode: Bool) async -> Outcome {
        var failures = 0
        while !isCancelled {
            do {
                let record = try await gateway.signIn(flowId: flowId)
                if isCancelled { break }
                failures = 0
                isReconnecting = false
                if record.state == "completed" { return .finished(record) }
                if record.state == "error" { return .failed(Problem(record)) }
                status = record.pendingChallenge == nil ? nil : record.message
                show(SignInStep(record, acceptsAuthCode: acceptsAuthCode))
            } catch GatewayClient.Error.notFound {
                return isCancelled ? .cancelled : .failed(Problem(message: AddSourceCopy.signInExpired))
            } catch {
                if isCancelled { break }
                guard AddSourceFailure.isPassing(error) else {
                    _ = stop(flowId)
                    return .failed(Problem(message: AddSourceFailure.message(for: error)))
                }
                failures += 1
                // One lost read is what coming back from the browser looks like.
                isReconnecting = failures > 1
            }
            await rest(interval * min(max(failures, 1), 6))
        }
        return .cancelled
    }

    private func show(_ next: SignInStep) {
        guard next != step else { return }
        step = next
        answerProblem = nil
        note = nil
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
        pause?.cancel()
        if let flowId { _ = stop(flowId) }
    }

    private func stop(_ flowId: String) -> Outcome {
        self.flowId = nil
        let gateway = gateway
        Task { try? await gateway.cancelSignIn(flowId: flowId) }
        return .cancelled
    }

    // MARK: - Answers

    /// Sends the last page's address, or the code in it.
    func submitCode(_ input: String) async {
        do {
            let code = try SignInAddress.code(from: input)
            await send(settled: AddSourceCopy.codeSubmitted) { gateway, flowId in
                try await gateway.sendSignInCode(flowId: flowId, code: code)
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

    private func send(
        settled: String?,
        _ request: @Sendable (AddSourceGateway, String) async throws -> Void
    ) async {
        guard let flowId, !isSending else { return }
        isSending = true
        answerProblem = nil
        defer {
            isSending = false
            readNow()
        }
        do {
            try await request(gateway, flowId)
            note = settled
        } catch {
            if case GatewayClient.Error.serverError(409, _) = error {
                note = AddSourceCopy.codeAlready
            } else if !isCancelled {
                answerProblem = AddSourceFailure.message(for: error)
            }
        }
    }
}

extension SourceSignIn.Problem {
    init(_ record: SignInRecord) {
        message = record.errorMessage ?? AddSourceCopy.signInFailed
        remedy = record.errorDetail?.remedy
        wait = SourceMoment.wait(milliseconds: record.errorDetail?.retryAfterMs)
        missingCredentials = record.errorDetail?.code == "missing-credentials" ? record.errorDetail?.fileKey : nil
        areCredentialsRejected = record.errorDetail?.code == "credential-rejected"
    }
}
