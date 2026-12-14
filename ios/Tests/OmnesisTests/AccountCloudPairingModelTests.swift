// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// swiftlint:disable file_length
import Foundation
import Observation
@testable import Omnesis
import XCTest

#if canImport(AuthenticationServices)
import AuthenticationServices

@MainActor final class AccountCloudPairingModelTests: XCTestCase {
    private struct Fixture: Decodable { let clock: Double
        let gateway: GoogleGatewayBinding
    }

    private func fixture() throws -> Fixture {
        #if SWIFT_PACKAGE
        let bundle = Bundle.module
        #else
        let bundle = Bundle(for: Self.self)
        #endif
        let url = try XCTUnwrap(bundle.url(forResource: "cloud-identity-vectors", withExtension: "json", subdirectory: "Fixtures") ?? bundle
            .url(
                forResource: "cloud-identity-vectors",
                withExtension: "json"
            ))
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    private func configuration() throws -> AccountCloudPairingConfiguration {
        try AccountCloudPairingConfiguration(
            relayOrigin: XCTUnwrap(URL(string: "https://relay.example.test")),
            google: nil
        )
    }

    func testSeveralGatewaysOfferAChoiceAndAHeldRequestWaitsForApprovalAndOneComparisonAction() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate(), browser = AccountModelGoogle(), provider = AccountModelPasskey()
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate)
        let model = AccountCloudPairingCoordinator(
            googleBrowser: browser,
            passkeyProvider: provider,
            makeClient: { _ in session },
            sleep: {},
            now: { fixture.clock }
        )
        _ = try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .choosing)
        XCTAssertEqual(model.gateways.count, 2)
        XCTAssertFalse(model.gatewayApproved)
        var applied: [String] = []
        await model.complete { applied.append($0)
            return true
        }
        XCTAssertTrue(applied.isEmpty)
        XCTAssertNil(model.choose(UUID().uuidString))
        let choosing = model.choose(fixture.gateway.gatewayId)
        await waitFor { model.phase == .comparing }
        XCTAssertEqual(model.phase, .comparing)
        await model.complete { applied.append($0)
            return true
        }
        XCTAssertTrue(applied.isEmpty)
        await gate.release()
        await choosing?.value
        XCTAssertTrue(model.gatewayApproved)
        await model.complete { applied.append($0)
            return true
        }
        XCTAssertEqual(applied.count, 1)
        XCTAssertTrue(applied[0].contains("pinned-key-strict"))
        XCTAssertEqual(model.phase, .idle)
        XCTAssertEqual(provider.assertions, 1)
        XCTAssertEqual(browser.signIns, 0)
    }

    func testCancelledProviderCannotPublishChoicesOrPair() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate(), provider = AccountModelPasskey()
        provider.wait = true
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate)
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: provider,
            makeClient: { _ in session },
            sleep: {},
            now: { fixture.clock }
        )
        let start = try model.start(configuration: configuration(), method: .passkey)
        await waitFor { provider.pending != nil }
        XCTAssertNotNil(provider.pending)
        model.cancel()
        provider.resume()
        await start?.value
        XCTAssertEqual(model.phase, .idle)
        XCTAssertTrue(model.gateways.isEmpty)
        await model.complete { _ in XCTFail("Cancelled pairing applied")
            return true
        }
    }

    func testMissingGatewaysAreReportedWithoutPairing() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate()
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate, empty: true)
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: AccountModelPasskey(),
            makeClient: { _ in session },
            sleep: {},
            now: { fixture.clock }
        )
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .failed)
        XCTAssertEqual(model.error as? AccountPairingError, .noGateways)
        model.cancel()
    }

    func testPollingFailuresFailClosedAndDefaultRetryWaitCanReachApproval() async throws {
        let fixture = try fixture()
        for fails in [true, false] {
            let gate = AccountApprovalGate()
            let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate)
            let model: AccountCloudPairingCoordinator
            if fails {
                model = AccountCloudPairingCoordinator(
                    googleBrowser: AccountModelGoogle(),
                    passkeyProvider: AccountModelPasskey(),
                    makeClient: { _ in session },
                    sleep: { throw AccountPairingError.response },
                    now: { fixture.clock }
                )
            } else {
                model = AccountCloudPairingCoordinator(
                    googleBrowser: AccountModelGoogle(),
                    passkeyProvider: AccountModelPasskey(),
                    makeClient: { _ in session },
                    now: { fixture.clock }
                )
                await gate.release()
            }
            try await model.start(configuration: configuration(), method: .passkey)?.value
            await model.choose(fixture.gateway.gatewayId)?.value
            XCTAssertEqual(model.phase, fails ? .failed : .comparing)
            XCTAssertEqual(model.gatewayApproved, !fails)
            model.cancel()
        }
    }

    private func makeModel(
        _ session: AccountModelSession,
        fixture: Fixture,
        recorded: AccountRecorded? = nil
    )
        -> AccountCloudPairingCoordinator {
        AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: AccountModelPasskey(),
            makeClient: { _ in session },
            sleep: {},
            retryWait: { _ in },
            recordEnrollment: { recorded?.values.append($0.spkiFingerprint) },
            now: { fixture.clock }
        )
    }

    func testOneGatewayNeedsNoChoiceAndAJoinedDevicePairsWithoutComparing() async throws {
        let fixture = try fixture(), recorded = AccountRecorded()
        let session = AccountModelSession(
            binding: fixture.gateway,
            clock: fixture.clock,
            gate: AccountApprovalGate(),
            single: true,
            joins: true
        )
        let model = makeModel(session, fixture: fixture, recorded: recorded)
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .joining)
        XCTAssertNil(model.verificationCode)
        XCTAssertTrue(recorded.values.isEmpty)
        var applied: [String] = []
        await model.complete { applied.append($0)
            return true
        }
        XCTAssertEqual(applied.count, 1)
        XCTAssertTrue(applied[0].contains("pinned-key-strict"))
        XCTAssertEqual(recorded.values.count, 1)
        XCTAssertEqual(model.phase, .idle)
    }

    func testOneGatewayThatHoldsTheRequestShowsTheComparison() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate()
        await gate.release()
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate, single: true)
        let model = makeModel(session, fixture: fixture)
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .comparing)
        XCTAssertNotNil(model.verificationCode)
        XCTAssertTrue(model.gatewayApproved)
        model.cancel()
    }

    func testAnOfflineGatewayIsWaitedForWithBackoff() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate()
        await gate.release()
        let session = AccountModelSession(
            binding: fixture.gateway,
            clock: fixture.clock,
            gate: gate,
            single: true,
            joins: true,
            offlineAttempts: 3
        )
        var waits: [Int] = []
        var phases: [AccountCloudPairingCoordinator.Phase] = []
        var coordinator: AccountCloudPairingCoordinator?
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: AccountModelPasskey(),
            makeClient: { _ in session },
            retryWait: { attempt in
                waits.append(attempt)
                if let phase = coordinator?.phase { phases.append(phase) }
            },
            now: { fixture.clock }
        )
        coordinator = model
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(waits, [0, 1, 2])
        XCTAssertEqual(phases, [.waitingForGateway, .waitingForGateway, .waitingForGateway])
        XCTAssertEqual(model.phase, .joining)
        model.cancel()
    }

    func testAnExpiredSignInAsksToSignInAgainAndARefusalSavesNothing() async throws {
        let fixture = try fixture()
        for (failure, offline) in [(AccountPairingError.expired, 1), (.notYourGateway, 0), (.gatewayNeedsUpdate, 0)] {
            let recorded = AccountRecorded()
            let session = AccountModelSession(
                binding: fixture.gateway,
                clock: fixture.clock,
                gate: AccountApprovalGate(),
                single: true,
                offlineAttempts: offline,
                failure: failure
            )
            let model = makeModel(session, fixture: fixture, recorded: recorded)
            try await model.start(configuration: configuration(), method: .passkey)?.value
            XCTAssertEqual(model.phase, .failed)
            XCTAssertEqual(model.error as? AccountPairingError, failure)
            var applied = 0
            await model.complete { _ in applied += 1
                return true
            }
            XCTAssertEqual(applied, 0)
            XCTAssertTrue(recorded.values.isEmpty)
            model.cancel()
        }
    }

    func testAnOfflineWaitStopsWhenCancelled() async throws {
        let fixture = try fixture()
        let session = AccountModelSession(
            binding: fixture.gateway,
            clock: fixture.clock,
            gate: AccountApprovalGate(),
            single: true,
            offlineAttempts: 1000
        )
        var coordinator: AccountCloudPairingCoordinator?
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: AccountModelPasskey(),
            makeClient: { _ in session },
            retryWait: { attempt in if attempt == 2 { coordinator?.cancel() } },
            now: { fixture.clock }
        )
        coordinator = model
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .idle)
        XCTAssertNil(model.error)
    }

    private func configurationBundle(_ info: [String: Any]) throws -> Bundle {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension("bundle")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        let data = try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
        try data.write(to: folder.appendingPathComponent("Info.plist"))
        return try XCTUnwrap(Bundle(url: folder))
    }

    func testAccountConfigurationNeedsOnlyTheRelayAndOffersGoogleWhenItsClientIsRegistered() throws {
        let valid: [String: Any] = ["OmnesisCloudRelayURL": "https://relay.example.test"]
        let configured = try XCTUnwrap(AccountCloudPairingConfiguration.configured(bundle: configurationBundle(valid)))
        XCTAssertEqual(configured.relayOrigin.absoluteString, "https://relay.example.test")
        XCTAssertNil(configured.google)
        XCTAssertTrue(configured.checksPublicCertificate)
        for origin in [
            "",
            "$(OMNESIS_CLOUD_RELAY_URL)",
            "not an origin",
            "http://relay.example.test",
            "https:/missing-host",
            "https://user@relay.example.test",
            "https://user:password@relay.example.test",
            "https://relay.example.test/path",
            "https://relay.example.test?query",
            "https://relay.example.test#fragment",
            "https://relay.example.test:8443",
        ] {
            var input = valid
            input["OmnesisCloudRelayURL"] = origin
            XCTAssertNil(try AccountCloudPairingConfiguration.configured(bundle: configurationBundle(input)))
        }
        XCTAssertNil(try AccountCloudPairingConfiguration.configured(bundle: configurationBundle([:])))
        var withGoogle = valid
        withGoogle["OmnesisGoogleClientID"] = "fixture-ios.apps.googleusercontent.com"
        withGoogle["CFBundleURLTypes"] = [["CFBundleURLSchemes": ["com.googleusercontent.apps.fixture-ios"]]]
        let accepted = try XCTUnwrap(AccountCloudPairingConfiguration.configured(bundle: configurationBundle(withGoogle)))
        XCTAssertEqual(accepted.google?.clientId, "fixture-ios.apps.googleusercontent.com")
    }

    func testGoogleUsesTheServerNonceBeforeDiscoveringGatewaysAndRequiresExplicitChoice() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate(), browser = AccountModelGoogle()
        browser.succeeds = true
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate)
        let google = GoogleCloudPairingConfiguration(clientId: "fixture-ios.apps.googleusercontent.com")
        let configuration = try AccountCloudPairingConfiguration(
            relayOrigin: XCTUnwrap(URL(string: "https://relay.example.test")),
            google: google
        )
        let model = AccountCloudPairingCoordinator(
            googleBrowser: browser,
            passkeyProvider: AccountModelPasskey(),
            makeClient: { _ in session },
            makeTransport: { AccountModelTokenTransport() },
            now: { fixture.clock }
        )
        await model.start(configuration: configuration, method: .google)?.value
        XCTAssertEqual(model.phase, .choosing)
        XCTAssertEqual(browser.authorization?.nonce, String(repeating: "n", count: 43))
        XCTAssertEqual(browser.signIns, 1)
        XCTAssertNil(model.start(configuration: configuration, method: .google))
        XCTAssertFalse(model.acceptsCompletedPairing(nil, previousGeneration: nil))
        model.cancel()
        browser.succeeds = false
        await model.start(configuration: configuration, method: .google)?.value
        XCTAssertEqual(model.phase, .idle)
        XCTAssertNil(model.error)
    }

    func testGoogleWithoutAClientAndFailedCredentialApplicationNeverReportPairedSuccess() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate()
        await gate.release()
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate)
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: AccountModelPasskey(),
            makeClient: { _ in session },
            now: { fixture.clock }
        )
        let withoutGoogle = try AccountCloudPairingConfiguration(
            relayOrigin: XCTUnwrap(URL(string: "https://relay.example.test")),
            google: nil
        )
        await model.start(configuration: withoutGoogle, method: .google)?.value
        XCTAssertEqual(model.phase, .failed)
        XCTAssertEqual(model.error as? CloudPairingError, .configuration)
        try await model.start(configuration: configuration(), method: .passkey)?.value
        await model.choose(fixture.gateway.gatewayId)?.value
        XCTAssertTrue(model.gatewayApproved)
        await model.complete { _ in false }
        XCTAssertEqual(model.phase, .failed)
        XCTAssertEqual(model.error as? CloudPairingError, .response)
        XCTAssertFalse(model.acceptsCompletedPairing(nil, previousGeneration: nil))
        model.cancel()
        let installed = AccountCloudPairingCoordinator()
        let invalid = try AccountCloudPairingConfiguration(
            relayOrigin: XCTUnwrap(URL(string: "https://relay.example.test/invalid")),
            google: nil
        )
        await installed.start(configuration: invalid, method: .passkey)?.value
        XCTAssertEqual(installed.phase, .failed)
        installed.cancel()
    }

    func testInstalledGoogleTransportAndClockFailClosedBeforeNetworkOnAnInvalidBrowserCallback() async throws {
        let fixture = try fixture(), browser = AccountModelGoogle()
        browser.succeeds = true
        browser.malformed = true
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: AccountApprovalGate())
        let model = AccountCloudPairingCoordinator(
            googleBrowser: browser,
            passkeyProvider: AccountModelPasskey(),
            makeClient: { _ in session }
        )
        let google = GoogleCloudPairingConfiguration(clientId: "fixture-ios.apps.googleusercontent.com")
        let configuration = try AccountCloudPairingConfiguration(
            relayOrigin: XCTUnwrap(URL(string: "https://relay.example.test")),
            google: google
        )
        await model.start(configuration: configuration, method: .google)?.value
        XCTAssertEqual(model.phase, .failed)
        XCTAssertNotNil(model.error)
        XCTAssertTrue(model.gateways.isEmpty)
        XCTAssertEqual(browser.signIns, 1)
        model.cancel()
    }
}

@MainActor private final class AccountRecorded {
    var values: [String] = []
}

extension AccountCloudPairingModelTests {
    func testAppleRequiresTheRelayToAdvertiseIt() async throws {
        for body in ["{}", #"{"appleAvailable":"true"}"#, #"{"appleAvailable":true}"#] {
            let model = AccountCloudPairingCoordinator(
                googleBrowser: AccountModelGoogle(),
                passkeyProvider: AccountModelPasskey(),
                makeTransport: { AccountCapabilitiesTransport(reply: Data(body.utf8)) }
            )
            let enabled = try await model.appleAvailable(configuration: configuration())
            XCTAssertEqual(enabled, body == #"{"appleAvailable":true}"#)
        }
    }

    func testAppleUsesEnrollmentNonceWithoutRequestingPersonalDetails() async throws {
        let fixture = try fixture()
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: AccountApprovalGate())
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: AccountModelPasskey(),
            appleToken: { nonce in
                let request = AppleAccountAuthorization.request(nonce: nonce)
                XCTAssertEqual(request.nonce, String(repeating: "n", count: 43))
                XCTAssertTrue(request.requestedScopes?.isEmpty ?? true)
                return "fictional-native-apple-token"
            },
            makeClient: { _ in session }
        )
        _ = try await model.start(configuration: configuration(), method: .apple)?.value
        XCTAssertEqual(model.phase, .choosing)
        XCTAssertEqual(model.gateways.count, 2)
    }
}

extension AccountCloudPairingModelTests {
    func testAMissingPasskeyIsExplainedWithTheSignInChoicesOpenAndACancelStaysSilent() async throws {
        let fixture = try fixture(), provider = AccountModelPasskey()
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: AccountApprovalGate())
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: provider,
            makeClient: { _ in session },
            sleep: {},
            now: { fixture.clock }
        )
        provider.failure = .noPasskey
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .failed)
        XCTAssertEqual(model.error as? AccountPairingError, .noPasskey)
        XCTAssertTrue(model.gateways.isEmpty)
        XCTAssertEqual(
            (model.error as? AccountPairingError)?.signInNotice,
            "No passkey was used. If this iPhone has no passkey for your Omnesis account, sign in with Google, "
                + "or add a passkey to your Omnesis account first."
        )
        for other in [AccountPairingError.noGateways, .noAccount, .response, .expired, .cancelled, .gatewayNeedsUpdate, .notYourGateway] {
            XCTAssertNil(other.signInNotice)
        }
        provider.failure = .cancelled
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .idle)
        XCTAssertNil(model.error)
        provider.failure = nil
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .choosing)
        XCTAssertNil(model.error)
        XCTAssertEqual(provider.assertions, 3)
        model.cancel()
    }
}

// MARK: - Approving on the gateway's own page

extension AccountCloudPairingModelTests {
    private func gatewayPage(_ fixture: Fixture) throws -> URL {
        try XCTUnwrap(URL(string: "\(fixture.gateway.publicOrigin)/portal/approve#00000000-0000-4000-8000-000000000001"))
    }

    /// Waits until `condition` holds, reading it again each time an observable value it read changes.
    /// The model reaches each state only after the session actor answers, and the session does its work,
    /// certificate checks included, off the main actor, so no number of main-actor turns bounds how long
    /// that takes. The timeout only ends a wait for a state that never comes.
    private func waitFor(
        _ condition: @escaping @MainActor () -> Bool,
        file: StaticString = #filePath,
        line: UInt = #line
    ) async {
        let reached = expectation(description: "the awaited state")
        ObservedCondition(condition) { reached.fulfill() }.check()
        if await XCTWaiter.fulfillment(of: [reached], timeout: 30) != .completed {
            XCTFail("The awaited state never came", file: file, line: line)
        }
    }

    /// Held after a passkey sign-in in the app, the request opens the gateway's own approval page with
    /// the code on screen; once the poll finds it approved the page closes and one action pairs.
    func testAHeldPasskeySignInOpensTheGatewaysApprovalPageThenPairsOnceThePollFindsItApproved() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate(), pages = AccountModelApprovalBrowser()
        let page = try gatewayPage(fixture)
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate, single: true, page: page)
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: AccountModelPasskey(),
            approvalBrowser: pages,
            makeClient: { _ in session },
            sleep: {},
            now: { fixture.clock }
        )
        let started = try model.start(configuration: configuration(), method: .passkey)
        await waitFor { !pages.opened.isEmpty }
        XCTAssertEqual(model.phase, .comparing)
        XCTAssertNotNil(model.verificationCode)
        XCTAssertEqual(pages.opened, [page])
        XCTAssertEqual(model.approvalPage, page)
        XCTAssertFalse(model.gatewayApproved)
        // Closed by the person, the page opens again from the screen.
        model.openApprovalPage()
        XCTAssertEqual(pages.opened, [page, page])
        var applied: [String] = []
        await model.complete { applied.append($0)
            return true
        }
        XCTAssertTrue(applied.isEmpty, "Paired before the gateway approved")
        await gate.release()
        await started?.value
        XCTAssertTrue(model.gatewayApproved)
        XCTAssertNil(model.approvalPage)
        XCTAssertEqual(pages.closes, 1)
        model.openApprovalPage()
        XCTAssertEqual(pages.opened.count, 2, "An approved request reopened its page")
        await model.complete { applied.append($0)
            return true
        }
        XCTAssertEqual(applied.count, 1)
        XCTAssertTrue(applied[0].contains("pinned-key-strict"))
        XCTAssertEqual(model.phase, .idle)
        let reads = await session.pageReads
        XCTAssertEqual(reads, 1)
    }

    /// After a Google sign-in the account may have no passkey, so the page is offered, not opened.
    /// A Google sign-in the gateway joins at once never looks for a page.
    func testAGoogleSignInOffersTheApprovalPageWhenHeldAndStillJoinsAutomaticallyWhenConfirmed() async throws {
        let fixture = try fixture()
        let google = GoogleCloudPairingConfiguration(clientId: "fixture-ios.apps.googleusercontent.com")
        let configuration = try AccountCloudPairingConfiguration(
            relayOrigin: XCTUnwrap(URL(string: "https://relay.example.test")),
            google: google
        )
        for joins in [false, true] {
            let browser = AccountModelGoogle(), pages = AccountModelApprovalBrowser(), gate = AccountApprovalGate()
            browser.succeeds = true
            let session = try AccountModelSession(
                binding: fixture.gateway,
                clock: fixture.clock,
                gate: gate,
                single: true,
                joins: joins,
                page: gatewayPage(fixture)
            )
            let model = AccountCloudPairingCoordinator(
                googleBrowser: browser,
                passkeyProvider: AccountModelPasskey(),
                approvalBrowser: pages,
                makeClient: { _ in session },
                makeTransport: { AccountModelTokenTransport() },
                sleep: {},
                now: { fixture.clock }
            )
            let started = model.start(configuration: configuration, method: .google)
            if joins {
                await started?.value
                XCTAssertEqual(model.phase, .joining)
                XCTAssertNil(model.approvalPage)
                let reads = await session.pageReads
                XCTAssertEqual(reads, 0)
                var applied = 0
                await model.complete { _ in applied += 1
                    return true
                }
                XCTAssertEqual(applied, 1)
            } else {
                await waitFor { model.approvalPage != nil }
                XCTAssertEqual(model.phase, .comparing)
                XCTAssertEqual(model.approvalPage, try gatewayPage(fixture))
                XCTAssertTrue(pages.opened.isEmpty, "A Google sign-in opened the passkey page by itself")
                model.openApprovalPage()
                try XCTAssertEqual(pages.opened, [gatewayPage(fixture)])
                model.cancel()
                XCTAssertEqual(pages.closes, 1)
                XCTAssertNil(model.approvalPage)
                await gate.release()
                await started?.value
            }
            XCTAssertTrue(pages.opened.count <= 1)
        }
    }

    /// A gateway that names no page of its own, which the client also reports for a relay's page,
    /// leaves approval to a trusted device: nothing opens and the poll still decides.
    func testWithoutTheGatewaysOwnPageNothingOpensAndATrustedDeviceStillApproves() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate(), pages = AccountModelApprovalBrowser()
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate, single: true)
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: AccountModelPasskey(),
            approvalBrowser: pages,
            makeClient: { _ in session },
            sleep: {},
            now: { fixture.clock }
        )
        let started = try model.start(configuration: configuration(), method: .passkey)
        await waitFor { model.phase == .comparing }
        XCTAssertNil(model.approvalPage)
        model.openApprovalPage()
        await gate.release()
        await started?.value
        XCTAssertTrue(model.gatewayApproved)
        XCTAssertTrue(pages.opened.isEmpty)
        XCTAssertEqual(pages.closes, 0)
        let reads = await session.pageReads
        XCTAssertEqual(reads, 1)
        model.cancel()
    }

    /// M6: held at a gateway this iPhone verified, the request continues on its own once the owner
    /// approves it on a device they already use. The code was compared on the approving screen and
    /// checked here against this device's own computation, so there is no button to press.
    func testAnApprovalFromAVerifiedGatewayContinuesWithoutAComparisonButton() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate(), recorded = AccountRecorded()
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate, single: true)
        await session.setVerified()
        let model = makeModel(session, fixture: fixture, recorded: recorded)
        let passkey = try model.start(configuration: configuration(), method: .passkey)
        await waitFor { model.phase == .comparing }
        XCTAssertTrue(model.continuesOnApproval)
        XCTAssertEqual(model.expiresAt, Date(timeIntervalSince1970: fixture.clock + 300))
        XCTAssertNotNil(model.verificationCode)
        var applied: [String] = []
        await model.complete { applied.append($0)
            return true
        }
        XCTAssertTrue(applied.isEmpty, "Connected before the owner approved")
        await gate.release()
        await passkey?.value
        XCTAssertEqual(model.phase, .joining, "An approval did not continue by itself")
        XCTAssertNotNil(model.verificationCode)
        await model.complete { applied.append($0)
            return true
        }
        XCTAssertEqual(applied.count, 1)
        XCTAssertTrue(applied[0].contains("pinned-key-strict"))
        XCTAssertEqual(recorded.values.count, 1)
        XCTAssertEqual(model.phase, .idle)
    }

    /// A gateway this iPhone could not verify keeps the explicit comparison once approved.
    func testAnApprovalFromAnUnverifiedGatewayStillWaitsForTheComparison() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate()
        await gate.release()
        let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate, single: true)
        let model = makeModel(session, fixture: fixture)
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .comparing)
        XCTAssertFalse(model.continuesOnApproval)
        XCTAssertTrue(model.gatewayApproved)
        model.cancel()
        XCTAssertNil(model.expiresAt)
        XCTAssertFalse(model.continuesOnApproval)
    }

    /// A failed poll takes the page down with the code.
    func testAFailedPollClosesTheApprovalPage() async throws {
        let fixture = try fixture(), gate = AccountApprovalGate(), pages = AccountModelApprovalBrowser()
        await gate.release()
        let session = try AccountModelSession(
            binding: fixture.gateway,
            clock: fixture.clock,
            gate: gate,
            single: true,
            pollLie: "code",
            page: gatewayPage(fixture)
        )
        let model = AccountCloudPairingCoordinator(
            googleBrowser: AccountModelGoogle(),
            passkeyProvider: AccountModelPasskey(),
            approvalBrowser: pages,
            makeClient: { _ in session },
            sleep: {},
            now: { fixture.clock }
        )
        try await model.start(configuration: configuration(), method: .passkey)?.value
        XCTAssertEqual(model.phase, .failed)
        XCTAssertEqual(pages.opened.count, 1)
        XCTAssertEqual(pages.closes, 1)
        XCTAssertNil(model.approvalPage)
        XCTAssertNil(model.verificationCode)
    }
}

private actor AccountApprovalGate {
    private var ready = false
    private var continuation: CheckedContinuation<Void, Never>?
    func wait() async {
        if ready { return }
        await withCheckedContinuation { continuation = $0 }
    }

    func release() {
        ready = true
        continuation?.resume()
        continuation = nil
    }
}

extension AccountCloudPairingModelTests {
    /// A poll whose nonce changed, or whose code is not the one computed here, ends the attempt
    /// and takes the code off the screen.
    func testAPollThatChangesTheNonceOrTheCodeLeavesNoCodeOnScreen() async throws {
        for lie in ["nonce", "code"] {
            let fixture = try fixture(), gate = AccountApprovalGate()
            await gate.release()
            let session = AccountModelSession(binding: fixture.gateway, clock: fixture.clock, gate: gate, single: true, pollLie: lie)
            let model = makeModel(session, fixture: fixture)
            try await model.start(configuration: configuration(), method: .passkey)?.value
            XCTAssertEqual(model.phase, .failed, lie)
            XCTAssertEqual(model.error as? CloudPairingError, .codeMismatch, lie)
            XCTAssertNil(model.verificationCode, lie)
            XCTAssertFalse(model.gatewayApproved, lie)
        }
    }
}

private actor AccountModelSession: AccountPairingSession {
    let binding: GoogleGatewayBinding
    let clock: Double
    let gate: AccountApprovalGate
    let empty: Bool
    let single: Bool
    let joins: Bool
    let failure: AccountPairingError?
    let page: URL?
    /// The request went to a gateway whose certificate passed the public checks.
    var verified = false
    private(set) var pageReads = 0
    private var offlineAttempts: Int
    private var challenge: CloudPairingChallenge?
    /// How a poll lies about the gateway's part of the code, if it does.
    private let pollLie: String?
    init(
        binding: GoogleGatewayBinding,
        clock: Double,
        gate: AccountApprovalGate,
        empty: Bool = false,
        single: Bool = false,
        joins: Bool = false,
        offlineAttempts: Int = 0,
        failure: AccountPairingError? = nil,
        pollLie: String? = nil,
        page: URL? = nil
    ) {
        self.pollLie = pollLie
        self.page = page
        self.binding = binding
        self.clock = clock
        self.gate = gate
        self.empty = empty
        self.single = single
        self.joins = joins
        self.offlineAttempts = offlineAttempts
        self.failure = failure
    }

    private func withSecondChoice(_ first: AccountGatewayChoice) -> [AccountGatewayChoice] {
        single ? [first] : [
            first,
            AccountGatewayChoice(
                gatewayId: "00000000-0000-4000-8000-0000000000aa",
                publicOrigin: "https://second.example.test",
                displayName: "Fictional second",
                online: false
            ),
        ]
    }

    func begin(challenge: CloudPairingChallenge) async throws -> String {
        self.challenge = challenge
        return String(repeating: "n", count: 43)
    }

    func apple(idToken: String) async throws -> [AccountGatewayChoice] {
        XCTAssertEqual(idToken, "fictional-native-apple-token")
        return withSecondChoice(AccountGatewayChoice(
            gatewayId: binding.gatewayId,
            publicOrigin: binding.publicOrigin,
            displayName: nil,
            online: true
        ))
    }

    func google(idToken: String) async throws -> [AccountGatewayChoice] {
        XCTAssertEqual(idToken, "fictional-native-google-token")
        return withSecondChoice(AccountGatewayChoice(
            gatewayId: binding.gatewayId,
            publicOrigin: binding.publicOrigin,
            displayName: nil,
            online: true
        ))
    }

    func passkeyOptions() async throws -> AccountCloudPairingClient.PasskeyOptions {
        AccountCloudPairingClient.PasskeyOptions(
            ceremonyId: String(repeating: "c", count: 43),
            options: Data("{}".utf8)
        )
    }

    func passkey(options _: AccountCloudPairingClient.PasskeyOptions, assertion _: Data) async throws -> [AccountGatewayChoice] {
        if empty { throw AccountPairingError.noGateways }
        return withSecondChoice(AccountGatewayChoice(
            gatewayId: binding.gatewayId,
            publicOrigin: binding.publicOrigin,
            displayName: "Fictional home",
            online: true
        ))
    }

    func select(gatewayId: String) async throws -> CloudPairingConfirmation {
        XCTAssertEqual(gatewayId, binding.gatewayId)
        return try enroll()
    }

    func retryEnrollment() async throws -> CloudPairingConfirmation {
        try enroll()
    }

    private func enroll() throws -> CloudPairingConfirmation {
        if offlineAttempts > 0 {
            offlineAttempts -= 1
            throw AccountPairingError.gatewayUnavailable
        }
        if let failure { throw failure }
        var value = try CloudPairingConfirmation(challenge: XCTUnwrap(challenge), candidate: binding, now: clock).committed()
        if joins {
            try value.receive(value.reply("approved", expiresAt: (clock + 300) * 1000, pairingCode: "FICTIONAL-CODE"), now: clock)
            value.acceptAutomaticJoin()
        } else {
            try value.receive(value.reply(expiresAt: (clock + 300) * 1000), now: clock)
            if verified { value.acceptAutomaticJoin() }
        }
        return value
    }

    func approvalPage() async throws -> URL? {
        pageReads += 1
        return page
    }

    func poll() async throws -> CloudPairingProgress {
        await gate.wait()
        let confirmation = try CloudPairingConfirmation(challenge: XCTUnwrap(challenge), candidate: binding, now: clock)
        return try confirmation.reply(
            "approved",
            expiresAt: (clock + 300) * 1000,
            pairingCode: "FICTIONAL-CODE",
            nonce: pollLie == "nonce" ? PairingCodeFixture.otherNonce : PairingCodeFixture.nonce,
            code: pollLie == "code" ? "000 000" : nil
        )
    }

    func close() async {}
}

@MainActor @Observable private final class AccountModelApprovalBrowser: OmnesisAccountBrowsing {
    var opened: [URL] = []
    var closes = 0
    func open(_ url: URL) {
        opened.append(url)
    }

    func close() {
        closes += 1
    }
}

@MainActor private final class AccountModelGoogle: GooglePairingBrowser {
    var signIns = 0
    var succeeds = false
    var malformed = false
    var authorization: GoogleNativeAuthorization?
    func signIn(_ value: GoogleNativeAuthorization) async throws -> URL {
        signIns += 1
        authorization = value
        if succeeds {
            let state = malformed ? "invalid-state" : value.state
            return try XCTUnwrap(URL(string: "\(value.redirectURI)?state=\(state)&code=fictional"))
        }
        throw CloudPairingError.cancelled
    }

    func cancel() {}
}

@MainActor @Observable private final class AccountModelPasskey: AccountPasskeyProvider {
    var assertions = 0
    var wait = false
    var pending: CheckedContinuation<Data, Error>?
    var failure: AccountPairingError?
    func assertion(options _: Data, rpId: String) async throws -> Data {
        assertions += 1
        XCTAssertEqual(rpId, "relay.example.test")
        if let failure { throw failure }
        if wait { return try await withCheckedThrowingContinuation { pending = $0 } }
        return Data("{}".utf8)
    }

    func resume() {
        pending?.resume(returning: Data("{}".utf8))
        pending = nil
    }

    func cancel() {}
}

/// Reports the first time a condition holds, reading it again whenever an observable value it read changes.
@MainActor private final class ObservedCondition {
    private let condition: @MainActor () -> Bool
    private let holds: @MainActor () -> Void
    private var reported = false

    init(_ condition: @escaping @MainActor () -> Bool, holds: @escaping @MainActor () -> Void) {
        self.condition = condition
        self.holds = holds
    }

    func check() {
        guard !reported else { return }
        // The change is reported before the new value is stored, so it is read again on a later turn.
        let satisfied = withObservationTracking { condition() } onChange: {
            Task { @MainActor in self.check() }
        }
        if satisfied {
            reported = true
            holds()
        }
    }
}

private struct AccountCapabilitiesTransport: CloudPairingTransport {
    let reply: Data

    func requestData(url: URL, method: String, body: Data?, bearer: String?, form: Bool) async throws -> Data {
        XCTAssertEqual(url.absoluteString, "https://relay.example.test/_relay/account/api/session")
        XCTAssertEqual(method, "GET")
        XCTAssertNil(body)
        XCTAssertNil(bearer)
        return reply
    }

    func close() {}
}

private struct AccountModelTokenTransport: CloudPairingTransport {
    func requestData(url: URL, method: String, body: Data?, bearer: String?, form: Bool) async throws -> Data {
        XCTAssertEqual(url.absoluteString, "https://oauth2.googleapis.com/token")
        XCTAssertEqual(method, "POST")
        XCTAssertTrue(form)
        XCTAssertNil(bearer)
        XCTAssertTrue(String(data: body ?? Data(), encoding: .utf8)?.contains("code_verifier=") == true)
        return Data(#"{"id_token":"fictional-native-google-token","token_type":"Bearer"}"#.utf8)
    }

    func close() {}
}

extension AccountModelSession {
    func setVerified() {
        verified = true
    }
}

#endif
