// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Adding a source on a computer and signing in to it, against a live gateway whose
/// computers offer invented sources.
final class GatewayLiveE2EAddSourceTests: GatewayLiveE2ECase {
    private static let account = "maya.reeves@example.com"

    private var study: String {
        fixture.studyDeviceId
    }

    private var hall: String {
        fixture.hallDeviceId
    }

    private func offer(_ id: String) async throws -> SourceOffer {
        try await required(admin.sourceOffers().first { $0.id == id })
    }

    private func listed(_ id: String) async throws -> ListedSource {
        try await required(admin.listedSources().first { $0.id == id })
    }

    /// Starts a sign-in and reads it until the computer has asked its question.
    private func signIn(to sourceType: String) async throws -> (flow: String, step: SignInStep) {
        let flow = try await admin.startSignIn(SignInRequest(sourceType: sourceType, deviceId: study))
        let record = try await eventually("the question") {
            try await admin.signIn(flowId: flow)
        } until: { $0.pendingChallenge != nil }
        let offer = try await offer(sourceType)
        return (flow, SignInStep(record, acceptsAuthCode: offer.acceptsAuthCode))
    }

    private func assertFinished(_ flow: String) async throws {
        let record = try await eventually("the sign-in to end") {
            try await admin.signIn(flowId: flow)
        } until: { $0.state == "completed" }
        XCTAssertEqual(record.accountIds, [Self.account])
        XCTAssertEqual(record.accessEndsAt, "2027-06-01T00:00:00.000Z")
        XCTAssertEqual(record.notices.first?.title, "Older items arrive later")
    }

    func testTheCatalogueSaysWhatEachComputerCanAdd() async throws {
        let folder = try await offer("example-folder")
        XCTAssertEqual(Set(folder.hosts.map(\.id)), [study, hall])
        XCTAssertEqual(folder.multiDeviceMode, "replicated")
        let param = try XCTUnwrap(folder.params.first)
        XCTAssertEqual(param.label, "Folder")
        XCTAssertTrue(param.required && param.isMemberScoped)
        XCTAssertTrue(folder.hasDiscover && folder.hasResolveAccountId)
        let mail = try await offer("example-mail")
        XCTAssertTrue(mail.hasAuthFlow && mail.acceptsAuthCode)
        let gmail = try await offer("gmail")
        XCTAssertFalse(gmail.summary.isEmpty)
        let computer = try await required(admin.hostDevices().first { $0.id == study })
        XCTAssertEqual(computer.name, "study computer")
        XCTAssertEqual(computer.kind, "collector")
        XCTAssertEqual(computer.online, true)
        XCTAssertEqual(computer.hostableSourceTypes?.contains("example-folder"), true)
        let sources = try await admin.listedSources()
        XCTAssertTrue(sources.contains { $0.isHosted(by: study) && $0.type == "example-mail" })
        let running = try await admin.runningSourceIds(deviceId: study)
        XCTAssertTrue(running.contains("example-mail:\(Self.account)"))
        let origin = await admin.gatewayOrigin()
        XCTAssertTrue(origin.hasPrefix("https://"))
    }

    func testASharedSourceIsAddedJoinedAndResumed() async throws {
        let type = "example-folder"
        let refused = try await admin.objection(toParam: "folder", value: "notes", offerId: type, deviceId: study)
        XCTAssertEqual(refused, "Give the folder's full path.")
        let accepted = try await admin.objection(toParam: "folder", value: "/srv/notes", offerId: type, deviceId: study)
        XCTAssertNil(accepted)
        let found = try await admin.discoverAccounts(offerId: type, deviceId: study)
        XCTAssertEqual(found, ["notes"])
        let folder = ["folder": "/srv/notes"]
        let account = try await admin.resolveAccount(offerId: type, deviceId: study, params: folder)
        XCTAssertEqual(account, "notes")
        let added = try await admin.addSource(
            AddSourceRequest(deviceId: study, descriptorId: type, accountIds: [account], params: folder)
        )
        let id = try XCTUnwrap(added.first)
        let alone = try await listed(id)
        XCTAssertEqual(alone.joinCandidates?.contains(hall), true)
        try await admin.joinSource(sourceId: id, deviceId: hall, params: ["folder": "/home/hall/notes"])
        let shared = try await listed(id)
        XCTAssertEqual(Set(shared.members), [study, hall])
        try await admin.changeMemberParams(sourceId: id, deviceId: hall, params: ["folder": "/home/hall/other"])
        _ = try await admin.patchSource(sourceId: id, enabled: false)
        let paused = try await listed(id)
        XCTAssertFalse(paused.enabled)
        try await admin.resumeSource(sourceId: id)
        let resumed = try await listed(id)
        XCTAssertTrue(resumed.enabled)
        try await removeSourceCompletely(id)
    }

    func testASourceAddedOnOneComputerBecomesShared() async throws {
        let id = "example-calendar:\(Self.account)"
        let before = try await listed(id)
        XCTAssertEqual(before.multiDeviceMode, "exclusive")
        try await admin.changeMode(sourceId: id, mode: "replicated")
        let after = try await listed(id)
        XCTAssertEqual(after.multiDeviceMode, "replicated")
    }

    func testCredentialsAreAskedForOnceAndKeptOnTheComputer() async throws {
        let missing = try await required(admin.credentialsEntries(deviceId: study).first)
        XCTAssertFalse(missing.configured)
        XCTAssertEqual(missing.spec.fields.map(\.name), ["clientId", "clientSecret"])
        XCTAssertEqual(missing.spec.fields.last?.secret, true)
        let guide = missing.spec.expanding(gatewayOrigin: "https://omnesis.example.com").wizard
        XCTAssertEqual(guide.steps.first?.body.contains("https://omnesis.example.com/oauth/callback"), true)
        try await admin.saveCredentials(
            fileKey: missing.fileKey,
            deviceId: study,
            fields: ["clientId": "fictional", "clientSecret": "fictional"]
        )
        let saved = try await admin.credentialsEntries(deviceId: study)
        XCTAssertEqual(saved.first { $0.fileKey == missing.fileKey }?.configured, true)
        let elsewhere = try await admin.credentialsEntries(deviceId: hall)
        XCTAssertEqual(elsewhere.first { $0.fileKey == missing.fileKey }?.configured, false)
    }

    func testAPageThatReturnsToTheComputerSaysSo() async throws {
        let (flow, step) = try await signIn(to: "example-mail")
        guard case .page(let page) = step else { return XCTFail("\(step)") }
        XCTAssertEqual(page.title, "Sign in to Example")
        XCTAssertTrue(page.url.hasPrefix("https://example.com/authorize"))
        XCTAssertTrue(page.finishesOnCollector)
        XCTAssertTrue(page.acceptsPaste)
        try await admin.sendSignInCode(flowId: flow, code: "fictional-code", scope: nil)
        try await assertFinished(flow)
    }

    func testACodeAndAWidgetAreAnswered() async throws {
        let calendar = try await signIn(to: "example-calendar")
        guard case .code(let question) = calendar.step else { return XCTFail("\(calendar.step)") }
        XCTAssertEqual(question.challenge.patternHint, "Six digits")
        let stale = try await refusal {
            try await admin.answerSignIn(flowId: calendar.flow, challengeId: "another", answer: ["code": "123456"])
        }
        XCTAssertEqual(stale.status, 409)
        try await admin.answerSignIn(flowId: calendar.flow, challengeId: question.id, answer: ["code": "123456"])
        try await assertFinished(calendar.flow)

        let ledger = try await signIn(to: "example-ledger")
        guard case .widget(let widget) = ledger.step else { return XCTFail("\(ledger.step)") }
        XCTAssertEqual(widget.kind, "fictional-widget")
        XCTAssertEqual(widget.payload["linkToken"], "fictional-link-token")
        try await admin.sendWidgetResult(flowId: ledger.flow, token: "fictional-token", metadata: .object([:]))
        try await assertFinished(ledger.flow)
    }

    func testACancelledSignInEnds() async throws {
        let flow = try await signIn(to: "example-mail").flow
        try await admin.cancelSignIn(flowId: flow, reason: nil)
        let record = try await admin.signIn(flowId: flow)
        XCTAssertEqual(record.state, "error")
        XCTAssertEqual(record.errorDetail?.code, "user-cancelled")
    }

    func testSigningInAgainClearsEverySourceOfTheAccount() async throws {
        let sourceIds = ["example-calendar:\(Self.account)", "example-mail:\(Self.account)"]
        func attention() async throws -> SourceAttention {
            let sources = try await admin.listedSources()
            let statuses = try await admin.listSyncStatuses()
            return SourceAttention(sources: sources, statuses: Dictionary(uniqueKeysWithValues: statuses.map { ($0.sourceId, $0) }))
        }
        // One sign-in stands for both, however many of the account's sources lapsed.
        let lapsed = try await attention().lapsed.filter { $0.accountId == Self.account }
        XCTAssertEqual(lapsed.count, 1)
        XCTAssertEqual(lapsed.first?.providerType, "example")
        XCTAssertEqual(lapsed.first?.deviceId, study)
        XCTAssertEqual(lapsed.first?.sourceIds.sorted(), sourceIds)
        try await admin.finishSigningInAgain(deviceId: study, providerType: "example", accountId: Self.account)
        _ = try await eventually("both sources to recover", read: attention) { current in
            !sourceIds.contains(where: current.needsSignIn)
        }
    }
}
