// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Adding a source, and signing in to one again, from start to finish.
@MainActor
final class AddSourceFlowTests: XCTestCase {
    private let studio = HostDevice(id: "studio", name: "Studio", kind: "collector", online: true, appliesSettings: true)
    private let laptop = HostDevice(id: "laptop", name: "Laptop", kind: "collector", online: true)

    private func offer(_ change: (inout SourceOffer) -> Void = { _ in }) -> SourceOffer {
        var offer = SourceOffer(id: "mail", name: "Example Mail", provider: .init(id: "example", name: "Example"))
        offer.hosts = [.init(id: "studio", name: "Studio")]
        offer.authType = "oauth"
        offer.hasAuthFlow = true
        change(&offer)
        return offer
    }

    private func gateway(_ offer: SourceOffer, sources: [ListedSource] = []) -> ScriptedAddSourceGateway {
        ScriptedAddSourceGateway(catalogue: SourceCatalogue(offers: [offer], sources: sources, devices: [studio, laptop]))
    }

    private func flow(_ gateway: ScriptedAddSourceGateway) -> AddSourceFlow {
        AddSourceFlow(offer: gateway.catalogue.offers[0], catalogue: gateway.catalogue, gateway: gateway)
    }

    private func finished(_ accounts: [String]) -> SignInRecord {
        var record = SignInRecord(state: "completed")
        record.accountIds = accounts
        return record
    }

    /// Lets the flow run until `condition` holds.
    private func wait(for condition: @MainActor () -> Bool, line: UInt = #line) async {
        for _ in 0 ..< 400 where !condition() {
            try? await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertTrue(condition(), "the flow never got there", line: line)
    }

    private func report(_ flow: AddSourceFlow) -> AddSourceReport? {
        if case .done(let report) = flow.stage { return report }
        return nil
    }

    func testSignsInAndAddsTheAccount() async {
        let gateway = gateway(offer())
        gateway.records = [.success(SignInRecord(state: "starting")), .success(finished(["me"]))]
        let flow = flow(gateway)
        flow.start()
        await wait { self.report(flow) != nil }
        XCTAssertEqual(gateway.added.first?.accountIds, ["me"])
        XCTAssertEqual(gateway.signInRequests.first?.sourceType, "mail")
        XCTAssertNil(gateway.signInRequests.first?.accountId)
        XCTAssertEqual(report(flow)?.lines, [
            .init(title: "Example Mail added", detail: "Connected as me. Omnesis is reading it now."),
        ])
    }

    /// Nothing opens itself over a setup until the person leaves it, not even
    /// once the account is added: that would cover what came of it.
    func testASetupIsInProgressUntilItIsLeft() async {
        let gateway = gateway(offer())
        gateway.records = [.success(finished(["me"]))]
        let flow = flow(gateway)
        XCTAssertFalse(SetupInProgress.flows.contains(flow))
        flow.start()
        XCTAssertTrue(SetupInProgress.flows.contains(flow))
        await wait { self.report(flow) != nil }
        XCTAssertTrue(SetupInProgress.isAny)
        XCTAssertTrue(SetupInProgress.flows.contains(flow))
        flow.leave()
        XCTAssertFalse(SetupInProgress.flows.contains(flow))
    }

    func testOneSignInForSeveralAccountsOffersTheChoice() async {
        let gateway = gateway(offer(), sources: [
            ListedSource(id: "mail:old", type: "mail", accountId: "old", deviceId: "studio"),
        ])
        gateway.records = [.success(finished(["old", "one", "two"]))]
        let flow = flow(gateway)
        flow.start()
        let choice = AccountOffer(fresh: ["one", "two"], alreadyAdded: ["old"], isFromSignIn: true)
        await wait { flow.stage == .choose(choice) }
        flow.add(["two"])
        await wait { self.report(flow) != nil }
        XCTAssertEqual(gateway.added.first?.accountIds, ["two"])
    }

    func testAnAccountThisComputerHasIsRenewedRatherThanAdded() async {
        let gateway = gateway(offer(), sources: [
            ListedSource(id: "mail:me", type: "mail", accountId: "me", deviceId: "studio"),
        ])
        gateway.records = [.success(finished(["me"]))]
        let flow = flow(gateway)
        flow.start()
        await wait { self.report(flow) != nil }
        XCTAssertTrue(gateway.calls.contains("finish studio example me"))
        XCTAssertTrue(gateway.added.isEmpty)
        XCTAssertEqual(report(flow)?.lines, [
            .init(title: "me was already connected.", detail: "Its sign-in was renewed."),
        ])
    }

    func testSeveralAccountsOfOneSourceEachKeepTheirLine() {
        var report = AddSourceReport()
        report.add("Example Mail", account: "one")
        report.add("Example Mail", account: "two")
        XCTAssertEqual(Set(report.lines.map(\.id)).count, 2)
    }

    func testSeveralComputersAreOfferedAndAFailingOneCanBeSwapped() async {
        let gateway = gateway(offer { $0.hosts.append(.init(id: "laptop", name: "Laptop")) })
        gateway.failures["running"] = URLError(.timedOut)
        let flow = flow(gateway)
        flow.start()
        guard case .pickComputer(let hosts) = flow.stage else { return XCTFail("expected a choice") }
        XCTAssertEqual(hosts.map(\.id), ["studio", "laptop"])
        flow.use(hosts[1])
        await wait { flow.pickProblem != nil }
        XCTAssertEqual(flow.stage, .pickComputer(hosts))
        gateway.failures = [:]
        gateway.records = [.success(finished(["me"]))]
        flow.use(hosts[0])
        await wait { self.report(flow) != nil }
        XCTAssertEqual(gateway.added.first?.deviceId, "studio")
    }

    func testTheFormIsCheckedHereThenOnTheComputer() async {
        let gateway = gateway(offer {
            $0.hasAuthFlow = false
            $0.authType = "local"
            $0.hasResolveAccountId = true
            $0.params = [SourceFormField(name: "path", label: "Folder", type: "path", required: true)]
            $0.settings = [
                SourceSettingField(name: "path", kind: "path", label: "Folder"),
                SourceSettingField(name: "limit", kind: "number", label: "Limit"),
            ]
            $0.frameworkSettings = [SourceSettingField(name: "syncInterval", kind: "number", label: "Every", owner: "omnesis")]
        })
        gateway.objections = ["path": "No such folder"]
        gateway.resolvedAccount = "vault"
        let flow = flow(gateway)
        flow.start()
        await wait { flow.stage == .form }
        XCTAssertEqual(flow.form.settings.map(\.name), ["limit", "syncInterval"])
        flow.submitForm()
        XCTAssertEqual(flow.form.problems, ["path": AddSourceCopy.paramRequired("Folder")])
        flow.form.values["path"] = "~/notes"
        flow.submitForm()
        await wait { flow.form.problems == ["path": "No such folder"] && !flow.isCheckingForm }
        gateway.objections = [:]
        flow.form.drafts = ["limit": .edit(.text("5")), "syncInterval": .edit(.text("60"))]
        flow.submitForm()
        await wait { self.report(flow) != nil }
        XCTAssertEqual(gateway.added.first?.accountIds, ["vault"])
        XCTAssertEqual(gateway.added.first?.params, ["path": "~/notes", "limit": "5"])
        XCTAssertEqual(gateway.added.first?.settings?.keys.sorted(), ["syncInterval"])
        XCTAssertEqual(report(flow)?.lines, [.init(title: "Example Mail (vault) added", detail: "Omnesis is reading it now.")])
    }

    func testDiscoveredAccountsAreOfferedAndNoneMeansSigningIn() async {
        let gateway = gateway(offer { $0.hasDiscover = true })
        gateway.accounts = ["here", "new"]
        gateway.running = ["mail:here"]
        let first = flow(gateway)
        first.start()
        await wait { first.stage == .choose(AccountOffer(fresh: ["new"], alreadyAdded: ["here"], isFromSignIn: false)) }
        gateway.accounts = ["here"]
        gateway.records = [.success(finished(["me"]))]
        let second = flow(gateway)
        second.start()
        await wait { self.report(second) != nil }
        XCTAssertEqual(gateway.signInRequests.count, 1)
    }

    func testProviderCredentialsAreSavedOnceAndAccountOnesTravelWithTheSignIn() async {
        for perAccount in [false, true] {
            let spec = SourceCredentialsSpec(
                fileKey: "example-app",
                required: true,
                perAccount: perAccount,
                fields: [.init(name: "id", label: "Client id", defaultValue: "{gatewayOrigin}/cb")],
                wizard: .init(intro: "Intro", why: "Why", steps: [])
            )
            let gateway = gateway(offer { $0.credentials = spec })
            gateway.credentials = [.init(fileKey: "example-app", providerName: "Example", configured: perAccount, spec: spec)]
            gateway.records = [.success(finished(["me"]))]
            let flow = flow(gateway)
            flow.start()
            await wait {
                if case .credentials = flow.stage {
                    true
                } else {
                    false
                }
            }
            guard case .credentials(let ask) = flow.stage else { return }
            XCTAssertEqual(ask.spec.fields.first?.defaultValue, "https://gateway.example.org/cb")
            flow.submitCredentials(["id": "abc"])
            await wait { self.report(flow) != nil }
            XCTAssertEqual(gateway.calls.contains("save example-app id=abc"), !perAccount)
            XCTAssertEqual(gateway.signInRequests.first?.credentials, perAccount ? ["id": "abc"] : nil)
        }
    }

    private let spec = SourceCredentialsSpec(
        fileKey: "example-app",
        required: true,
        fields: [.init(name: "id", label: "Client id")],
        wizard: .init(intro: "Intro", why: "Why", steps: [.init(title: "Create the app", body: "Do it.")])
    )

    private func refusingCredentials() -> (ScriptedAddSourceGateway, SignInRecord) {
        let gateway = gateway(offer { $0.credentials = spec })
        gateway.credentials = [.init(fileKey: "example-app", providerName: "Example", configured: true, spec: spec)]
        var refused = SignInRecord(state: "error")
        refused.errorMessage = "Example turned the client id down."
        refused.errorDetail = .init(code: "credential-rejected")
        gateway.records = [.success(refused)]
        return (gateway, refused)
    }

    func testCredentialsTurnedDownAreEnteredAgainOnTheirFields() async {
        let (gateway, refused) = refusingCredentials()
        let flow = flow(gateway)
        flow.start()
        await wait { flow.stage == .signInFailed(.init(refused)) }
        XCTAssertTrue(SourceSignIn.Problem(refused).areCredentialsRejected)
        flow.changeCredentials()
        await wait {
            if case .credentials = flow.stage {
                true
            } else {
                false
            }
        }
        guard case .credentials(let ask) = flow.stage else { return }
        XCTAssertTrue(ask.opensOnFields)
        gateway.records = [.success(finished(["me"]))]
        flow.submitCredentials(["id": "abc"])
        await wait { self.report(flow) != nil }
        XCTAssertTrue(gateway.calls.contains("save example-app id=abc"))
        XCTAssertEqual(gateway.signInRequests.count, 2)
    }

    func testCredentialsTurnedDownWhileSigningInAgainAreEnteredAgainToo() async {
        let (gateway, refused) = refusingCredentials()
        let flow = SignInAgainFlow(group: group, deviceName: "Studio", gateway: gateway)
        await flow.start()
        await wait { flow.stage == .signInFailed(.init(refused)) }
        flow.changeCredentials()
        await wait {
            if case .credentials = flow.stage {
                true
            } else {
                false
            }
        }
        guard case .credentials(let ask) = flow.stage else { return }
        XCTAssertTrue(ask.opensOnFields)
        gateway.records = [.success(finished(["me"]))]
        flow.submitCredentials(["id": "abc"])
        await wait {
            if case .done = flow.stage {
                true
            } else {
                false
            }
        }
        XCTAssertTrue(gateway.calls.contains("save example-app id=abc"))
        XCTAssertEqual(gateway.signInRequests.last?.accountId, "me")
    }

    func testMissingCredentialsOpenTheWholeGuide() async {
        let (gateway, _) = refusingCredentials()
        var missing = SignInRecord(state: "error")
        missing.errorDetail = .init(code: "missing-credentials", fileKey: "example-app")
        gateway.records = [.success(missing)]
        let flow = flow(gateway)
        flow.start()
        await wait {
            if case .credentials = flow.stage {
                true
            } else {
                false
            }
        }
        guard case .credentials(let ask) = flow.stage else { return }
        XCTAssertFalse(ask.opensOnFields)
    }

    func testAnotherComputerJoinsASharedSource() async {
        var source = ListedSource(id: "mail:me", type: "mail", accountId: "me", deviceId: "studio")
        source.multiDeviceMode = "handoff"
        let gateway = gateway(offer {
            $0.singleInstance = true
            $0.multiDeviceMode = "handoff"
            $0.params = [SourceFormField(name: "path", label: "Folder", isMemberScoped: true)]
        }, sources: [source])
        let flow = flow(gateway)
        flow.start()
        guard case .join(_, _, let candidates, _) = flow.stage else { return XCTFail("expected a join") }
        XCTAssertEqual(candidates.map(\.id), ["laptop"])
        flow.join(source, from: laptop)
        XCTAssertEqual(flow.stage, .form)
        flow.form.values["path"] = "~/mail"
        flow.submitForm()
        await wait { self.report(flow) != nil }
        XCTAssertTrue(gateway.calls.contains("join mail:me laptop path=~/mail"))
        XCTAssertEqual(report(flow)?.lines.first?.title, AddSourceCopy.joinedTitle("Laptop", "Example Mail (me)"))
        XCTAssertEqual(report(flow)?.lines.first?.detail, AddSourceCopy.joinHandoff("Laptop"))
    }

    func testASourceKeptByOneComputerIsRefusedWithTheReason() async {
        let gateway = gateway(offer(), sources: [
            ListedSource(id: "mail:me", type: "mail", accountId: "me", deviceId: "laptop"),
        ])
        gateway.records = [.success(finished(["me"]))]
        let flow = flow(gateway)
        flow.start()
        await wait { self.report(flow) != nil }
        XCTAssertEqual(report(flow)?.lines.first?.isRefusal, true)
        XCTAssertEqual(report(flow)?.lines.first?.detail, AddSourceCopy.refusedExclusive("Laptop"))
    }

    func testLeavingStopsASignInEvenWhileItStarts() async {
        let gateway = gateway(offer())
        let flow = flow(gateway)
        gateway.whileStarting = { flow.leave() }
        flow.start()
        await wait { gateway.calls.contains("cancel flow-1") }
        XCTAssertFalse(gateway.calls.contains("read"))
    }

    // MARK: - The sign-in itself

    func testALostConnectionIsWaitedOut() async {
        let gateway = ScriptedAddSourceGateway()
        gateway.records = [
            .failure(URLError(.networkConnectionLost)),
            .failure(GatewayClient.Error.serverError(status: 502, body: "")),
            .success(finished(["me"])),
        ]
        let signIn = SourceSignIn(gateway: gateway, interval: .milliseconds(1))
        let outcome = await signIn.run(SignInRequest(sourceType: "mail", deviceId: "studio"), acceptsAuthCode: false)
        XCTAssertEqual(outcome, .finished(finished(["me"])))
    }

    func testASignInTheGatewayDroppedSaysSo() async {
        let gateway = ScriptedAddSourceGateway()
        gateway.records = [.failure(GatewayClient.Error.notFound)]
        let signIn = SourceSignIn(gateway: gateway, interval: .milliseconds(1))
        let outcome = await signIn.run(SignInRequest(sourceType: "mail", deviceId: "studio"), acceptsAuthCode: false)
        XCTAssertEqual(outcome, .failed(.init(message: AddSourceCopy.signInExpired)))
    }

    func testAFailureKeepsItsRemedyAndItsWait() async {
        let gateway = ScriptedAddSourceGateway()
        var record = SignInRecord(state: "error")
        record.errorMessage = "Too many attempts"
        record.errorDetail = .init(code: "rate-limited", remedy: "Wait before trying again.", retryAfterMs: 120_000)
        gateway.records = [.success(record)]
        let signIn = SourceSignIn(gateway: gateway, interval: .milliseconds(1))
        guard case .failed(let problem) = await signIn.run(
            SignInRequest(sourceType: "mail", deviceId: "studio"), acceptsAuthCode: false
        ) else { return XCTFail("expected a failure") }
        XCTAssertEqual(problem.remedy, "Wait before trying again.")
        XCTAssertEqual(problem.wait, AddSourceCopy.waitMinutes("2"))
        XCTAssertFalse(problem.areCredentialsRejected)
    }

    func testAnswersGoToTheQuestionThatWasAsked() async {
        let gateway = ScriptedAddSourceGateway()
        var asking = SignInRecord(state: "awaiting")
        asking.pendingChallenge = .init(id: "q-1", challenge: SignInChallenge(kind: "code", title: "Code"))
        gateway.records = [.success(asking)]
        let signIn = SourceSignIn(gateway: gateway, interval: .milliseconds(2))
        let run = Task { await signIn.run(SignInRequest(sourceType: "mail", deviceId: "studio"), acceptsAuthCode: false) }
        await wait {
            if case .code = signIn.step {
                true
            } else {
                false
            }
        }
        guard case .code(let question) = signIn.step else { return }
        await signIn.answer(question, with: ["code": "123456"])
        XCTAssertTrue(gateway.calls.contains("answer q-1 code=123456"))
        gateway.failures["code"] = GatewayClient.Error.serverError(status: 409, body: "{}")
        await signIn.submitCode("abc")
        XCTAssertEqual(signIn.note, AddSourceCopy.codeAlready)
        XCTAssertNil(signIn.answerProblem)
        signIn.cancel()
        let outcome = await run.value
        XCTAssertEqual(outcome, .cancelled)
        await wait { gateway.calls.contains("cancel flow-1") }
    }

    // MARK: - Signing in again

    private let group = SignInAgainGroup(
        providerType: "example", accountId: "me", deviceId: "studio", sourceIds: ["mail:me"], sourceType: "mail"
    )

    func testSigningInAgainRenewsTheAccountItNames() async {
        let gateway = gateway(offer())
        gateway.records = [.success(finished(["other", "me"]))]
        let flow = SignInAgainFlow(group: group, deviceName: "Studio", gateway: gateway)
        await flow.start()
        await wait {
            if case .done = flow.stage {
                true
            } else {
                false
            }
        }
        XCTAssertEqual(gateway.signInRequests.first?.accountId, "me")
        XCTAssertTrue(gateway.calls.contains("finish studio example me"))
    }

    func testAnotherAccountIsNotTakenForTheOneThatLapsed() async {
        let gateway = gateway(offer())
        gateway.records = [.success(finished(["other"]))]
        let flow = SignInAgainFlow(group: group, deviceName: "Studio", gateway: gateway)
        await flow.start()
        await wait { flow.stage == .wrongAccount("other") }
        XCTAssertFalse(gateway.calls.contains { $0.hasPrefix("finish") })
    }

    func testAnOfflineComputerCannotSignInAgain() async {
        let gateway = gateway(offer { $0.hosts = [.init(id: "laptop", name: "Laptop")] })
        let flow = SignInAgainFlow(group: group, deviceName: "Studio", gateway: gateway)
        await flow.start()
        XCTAssertEqual(flow.stage, .offline)
        XCTAssertTrue(gateway.signInRequests.isEmpty)
    }
}
