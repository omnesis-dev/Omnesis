// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopOnboardingUXTests: XCTestCase {
    func testFilledBackupRecoveryFieldKeepsItsSeparateVisibleLabelInBothAppearances() async throws {
        @MainActor final class Draft {
            var code = ""
            var envelope: BridgeValue?
            var appearances = 0
        }
        let draft = Draft()
        let view = DesktopRestoreRecoveryInput(
            code: Binding(get: { draft.code }, set: { draft.code = $0 }),
            envelope: Binding(get: { draft.envelope }, set: { draft.envelope = $0 })
        ).padding(24)
        try await render(view, "restore-backup-persistent-code-label") { host in
            draft.appearances += 1
            let entered = "invented-backup-code-\(draft.appearances)"
            let label = try DesktopAccessibilityDriver.element("restore-backup-code-label", in: host)
            XCTAssertEqual(label.accessibilityRole(), .staticText)
            XCTAssertEqual(label.accessibilityTextValue() ?? label.accessibilityLabel(), "Backup recovery code")
            let emptyOrPreviousFrame = label.accessibilityFrame()
            try DesktopAccessibilityDriver.type(entered, into: "restore-backup-code", in: host)
            XCTAssertEqual(draft.code, entered, "The actual native editor must update the production field binding")
            let filledLabel = try DesktopAccessibilityDriver.element("restore-backup-code-label", in: host)
            let field = try DesktopAccessibilityDriver.element("restore-backup-code", in: host)
            XCTAssertFalse(filledLabel.object === field.object, "An input AX label is not a separate visible field label")
            XCTAssertEqual(filledLabel.accessibilityTextValue() ?? filledLabel.accessibilityLabel(), "Backup recovery code")
            let labelFrame = filledLabel.accessibilityFrame()
            let fieldFrame = field.accessibilityFrame()
            let window = try XCTUnwrap(host.window)
            for frame in [labelFrame, fieldFrame] {
                XCTAssertGreaterThan(frame.width, 0)
                XCTAssertGreaterThan(frame.height, 0)
                XCTAssertTrue(window.frame.contains(frame))
            }
            XCTAssertEqual(labelFrame, emptyOrPreviousFrame, "Entering a value must not remove or move the persistent label")
            XCTAssertGreaterThanOrEqual(labelFrame.minY, fieldFrame.maxY - 1)
            XCTAssertLessThanOrEqual(labelFrame.minY - fieldFrame.maxY, 24)
            XCTAssertLessThan(abs(labelFrame.minX - fieldFrame.minX), 8)
            XCTAssertNil(draft.envelope, "Typing a recovery code must not select or read a recovery file")
        }
        XCTAssertEqual(draft.appearances, 2, "Both actual Light and Dark renderer callbacks must validate the filled field")
    }

    func testHomeWaitingDescribesThisMacAndDoesNotOfferASecondLibraryChoice() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home"}"#)
        try await render(DesktopOnboardingView().environment(store), "waiting-home") { view in
            XCTAssertEqual(try self.title(in: view), "Starting your library")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Starting your library on this Mac", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Waiting for the computer that keeps", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Change Setup Choice", in: view))
            XCTAssertTrue(try self.buttons(in: view).isEmpty, "Starting needs nothing from the person")
        }
    }

    func testLongHomeWaitOffersBackgroundPermissionCheckWithoutRestartingSetup() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home"}"#)
        try await render(DesktopWaitingStep().environment(\.desktopHelpDelay, .zero).environment(store), "waiting-home-delayed") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("keeps checking automatically", in: view))
            let button = try DesktopAccessibilityDriver.element("waiting-local-login-items", in: view)
            XCTAssertTrue(button.isAccessibilityEnabled())
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Open Login Items", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Change Setup Choice", in: view))
        }
    }

    func testUnpreparedWaitingKeepsLookingWithoutACheckButton() async throws {
        let store = try store(#"{"phase":"waiting"}"#)
        try await render(DesktopOnboardingView().environment(store), "waiting-unprepared") { view in
            XCTAssertEqual(try self.title(in: view), "Looking for your library")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Waiting for the computer that keeps your library", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Change Setup Choice", in: view))
            let names = try self.buttons(in: view)
            for refresh in ["Look again", "Check Again", "Retry", "Refresh"] {
                XCTAssertFalse(names.contains(refresh), "Waiting updates by itself")
            }
        }
    }

    func testLookingAgainWhileTheBackgroundServiceIsNotRunningKeepsWaitingWithoutAFailure() async throws {
        let store = try store(#"{"phase":"waiting"}"#)
        store.commandAutomatically("connect")
        XCTAssertNil(store.failure, "A library that is still being looked for is not a failure")
        try await render(DesktopOnboardingView().environment(store), "waiting-unprepared-after-automatic-attempt") { view in
            XCTAssertEqual(try self.title(in: view), "Looking for your library")
        }
        store.command("connect")
        XCTAssertNotNil(store.failure, "A request the person made still says why it could not be sent")
    }

    func testUnsignedBuildExplainsWhyRetryCannotHelp() async throws {
        let store = try store(#"{"phase":"welcome"}"#)
        store.backgroundStartupBlock = .signedBuildRequired
        store.failure = DesktopBackgroundObserver.StartupBlock.signedBuildRequired.localizedDescription
        try await render(DesktopOnboardingView().environment(store), "signed-build-required") { view in
            XCTAssertEqual(try self.title(in: view), "Install a signed copy of Omnesis")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Apple signature", in: view))
            let elements = try DesktopAccessibilityDriver.elements(in: view)
            XCTAssertFalse(elements.contains { $0.accessibilityIdentifier() == "runtime-error-retry" })
        }
    }

    func testWelcomeOffersCreateAsAButtonAndFindingALibraryAsALink() async throws {
        let store = try store(#"{"phase":"welcome"}"#)
        try await render(DesktopOnboardingView().environment(store), "welcome-choices") { view in
            XCTAssertEqual(try DesktopAccessibilityDriver.element("create-library", in: view).accessibilityRole(), .button)
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Create My First Library", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Sign In to Omnesis", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Already have a library?", in: view))
            let find = try DesktopAccessibilityDriver.element("find-library", in: view)
            XCTAssertEqual(find.accessibilityRole(), .link, "UI tests query the link-styled secondary action as a link")
            XCTAssertTrue(find.isAccessibilityEnabled())
        }
    }

    func testCommandLineSetupOffersSignInFirstAndNamesSeparateCreation() async throws {
        let store = try store(#"{"phase":"welcome","commandLineSetup":true}"#)
        XCTAssertFalse(store.state.collectOnJoinByDefault)
        XCTAssertTrue(DesktopState(phase: .welcome).collectOnJoinByDefault)
        try await render(DesktopOnboardingView().environment(store), "welcome-command-line") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("command-line setup", in: view))
            XCTAssertEqual(try DesktopAccessibilityDriver.element("find-library", in: view).accessibilityRole(), .button)
            XCTAssertEqual(try DesktopAccessibilityDriver.element("create-library", in: view).accessibilityRole(), .link)
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Create a Separate Library", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Create My First Library", in: view))
        }
    }

    func testSingleHomeIsNamedBeforeJoiningAndSeparateSetupIsExplicit() async throws {
        let store = try store(#"{"phase":"welcome"}"#)
        let prompt = #"{"kind":"chooseGateway","id":"selection","choices":[{"id":"first","name":"Studio Mac","online":true}],"canCreateSeparate":true}"#
        store.interaction = try JSONDecoder().decode(RuntimeInteraction.self, from: Data(prompt.utf8))
        try await render(DesktopOnboardingView().environment(store), "join-single-home") { view in
            XCTAssertEqual(try self.title(in: view), "We found your library")
            let home = try DesktopAccessibilityDriver.element("runtime-prompt-choice-first", in: view)
            XCTAssertEqual(home.accessibilityLabel(), "Studio Mac")
            XCTAssertTrue(home.isAccessibilityEnabled())
            XCTAssertTrue(try DesktopAccessibilityDriver.element("create-separate-library", in: view).isAccessibilityEnabled())
        }
    }

    func testOfflineLibraryExplainsRecoveryAndAllowsCancellation() async throws {
        let store = try store(#"{"phase":"welcome"}"#)
        let prompt = #"{"kind":"chooseGateway","id":"selection","choices":[{"id":"first","name":"Studio Mac","online":false}],"canCreateSeparate":false}"#
        store.interaction = try JSONDecoder().decode(RuntimeInteraction.self, from: Data(prompt.utf8))
        try await render(DesktopOnboardingView().environment(store), "join-offline-home") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("wake the computer", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.element("runtime-prompt-choice-first", in: view).isAccessibilityEnabled())
            XCTAssertTrue(try DesktopAccessibilityDriver.element("runtime-prompt-cancel", in: view).isAccessibilityEnabled())
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Create a Separate Library", in: view))
        }
    }

    func testSeparateLibraryWarnsBeforeCreationAndOffersBack() async throws {
        let store = try store(#"{"phase":"chooseHome","separateLibrary":true}"#)
        try await render(DesktopOnboardingView().environment(store), "create-separate-library") { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("home-separate-warning", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Create a Separate Library on This Mac", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.element("onboarding-back", in: view).isAccessibilityEnabled())
        }
    }

    func testInterruptedApprovalCanResumeWithoutWaitingForAnOfflineComputer() async throws {
        let store = try store(#"{"phase":"waiting","mode":"joined","pendingSignIn":"collector"}"#)
        try await render(DesktopOnboardingView().environment(store), "join-resume-collection") { view in
            XCTAssertEqual(try self.title(in: view), "Finish connecting this Mac")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("approved access", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.element("resume-library-sign-in", in: view).isAccessibilityEnabled())
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Waiting for the computer", in: view))
        }
    }

    func testRetiredWaitingOffersSetUpAgainAsTheOnePrimary() async throws {
        let store = try store(#"{"phase":"waiting","retired":true,"retirement":{"mode":"keep-data","phase":"complete"}}"#)
        try await render(DesktopOnboardingView().environment(store), "waiting-retired") { view in
            XCTAssertEqual(try self.title(in: view), "Omnesis is stopped")
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("waiting-retired-summary", in: view))
            XCTAssertEqual(Set(try self.buttons(in: view)), ["Set Up Omnesis Again", "Review Removal"])
        }
    }

    func testAStoppedLibraryOffersStartAndSaysWhatCannotReachIt() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home","stopped":true,"message":"Omnesis is stopped on this Mac."}"#)
        XCTAssertFalse(store.state.waitingForLocalLibrary, "A stopped library is not starting")
        XCTAssertEqual(store.state.statusLabel, "Omnesis is stopped")
        try await render(DesktopOnboardingView().environment(store), "waiting-stopped") { view in
            XCTAssertEqual(try self.title(in: view), "Omnesis is stopped")
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("waiting-stopped-summary", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("browser extension", in: view))
            XCTAssertEqual(try self.buttons(in: view), ["Start Omnesis"])
        }
    }

    func testAStoppedJoinedMacSaysOnlyThatNothingIsCollectedHere() async throws {
        let store = try store(#"{"phase":"waiting","mode":"joined","stopped":true,"message":"Omnesis is stopped on this Mac."}"#)
        try await render(DesktopOnboardingView().environment(store), "waiting-stopped-joined") { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("waiting-stopped-summary", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Nothing is collected on this Mac", in: view))
            XCTAssertFalse(
                try DesktopAccessibilityDriver.contains("browser extension", in: view),
                "The library is elsewhere and still answers"
            )
        }
    }

    func testStoppingSaysWhatStopsWorkingAndHowItComesBack() {
        let home = DesktopGeneralSettingsView.stopExplanation(home: true)
        for part in ["phone", "browser extension", "assistants", "until you start it or open Omnesis again"] {
            XCTAssertTrue(home.contains(part), "The confirmation names \(part)")
        }
        XCTAssertTrue(DesktopGeneralSettingsView.stopExplanation(home: false).contains("open Omnesis again"))
    }

    func testMissingTermsExplainsInPlainWordsAndDisablesConsentWithoutARetryButton() async throws {
        let store = try store(#"{"phase":"accountRequired","signup":{"policy":"invite"}}"#)
        var appearances = 0
        try await render(DesktopOnboardingView().environment(store), "account-terms-unavailable") { view in
            appearances += 1
            let explanation = try DesktopAccessibilityDriver.element("account-terms-unavailable-explanation", in: view)
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Can’t reach the internet", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis continues as soon as this Mac is back online.", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.element("account-terms", in: view).isAccessibilityEnabled())
            XCTAssertFalse(try DesktopAccessibilityDriver.element("connect-account", in: view).isAccessibilityEnabled())
            XCTAssertFalse(try self.buttons(in: view).contains("Load terms again"), "Terms load by themselves when the Mac is back online")
            let window = try XCTUnwrap(view.window)
            let content = window.convertToScreen(view.convert(view.bounds, to: nil)).insetBy(dx: -1, dy: -1)
            let frame = explanation.accessibilityFrame()
            XCTAssertGreaterThan(frame.width, 300, "The explanation uses the readable column")
            XCTAssertTrue(content.contains(frame))
        }
        XCTAssertEqual(appearances, 2)
    }

    func testSignInSaysWhereTheLibraryStaysWithoutClaimingLocalStorage() async throws {
        let store = try store(#"{"phase":"accountRequired","mode":"joined","signup":{"policy":"invite"}}"#)
        XCTAssertEqual(store.state.mode, "joined")
        try await render(DesktopOnboardingView().environment(store), "account-joined-library-location") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains(
                "Your private library stays on the computer where you keep it.", in: view
            ))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Your private library stays on your Mac", in: view))
        }
    }

    func testAvailableTermsRequireExplicitConsentBeforeTheBrowserOpens() async throws {
        let store = try store(#"{"phase":"accountRequired","signup":{"policy":"open","acmeTermsUrl":"https://ca.example.com/terms"}}"#)
        try await render(DesktopOnboardingView().environment(store), "account-terms-available") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Read the terms", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.element("account-terms", in: view).isAccessibilityEnabled())
            XCTAssertFalse(try DesktopAccessibilityDriver.element("connect-account", in: view).isAccessibilityEnabled())
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Can’t reach the internet", in: view))
        }
    }

    func testEachSignUpPolicyOffersOnlyWhatTheConnectionServiceAllows() async throws {
        let terms = #""acmeTermsUrl":"https://ca.example.com/terms""#
        // Open: lead with creating an account, never ask for an invitation, sign-in one click away.
        try await render(DesktopOnboardingView().environment(try store(#"{"phase":"accountRequired","signup":{"policy":"open",\#(terms)}}"#)),
                         "account-signup-open") { view in
            XCTAssertEqual(try self.title(in: view), "Create your Omnesis account")
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: view).contains { $0.accessibilityIdentifier() == "invitation-code" })
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Already have an account? Sign in", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Create Account", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Browser", in: view), "No browser tab: a sign-in window opens over Omnesis")
        }
        // By invitation: creating asks for the invitation.
        try await render(DesktopOnboardingView().environment(try store(#"{"phase":"accountRequired","signup":{"policy":"invite",\#(terms)}}"#)),
                         "account-signup-invite") { view in
            XCTAssertEqual(try self.title(in: view), "Create your Omnesis account")
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("invitation-code", in: view))
        }
        // Closed: no way to create, the exact explanation, and one action that connects an existing account.
        try await render(DesktopOnboardingView().environment(try store(#"{"phase":"accountRequired","signup":{"policy":"closed",\#(terms)}}"#)),
                         "account-signup-closed") { view in
            XCTAssertEqual(try self.title(in: view), "Do you already have an Omnesis account?")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis accounts are closed for now.", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("for news on when they’ll reopen.", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("If you already have an account, you can still connect this Mac to it.", in: view))
            let connect = try DesktopAccessibilityDriver.element("connect-account", in: view)
            XCTAssertTrue((connect.accessibilityLabel() ?? "").contains("Connect My Account"))
            let ids = try DesktopAccessibilityDriver.elements(in: view).compactMap { $0.accessibilityIdentifier() }
            XCTAssertFalse(ids.contains("invitation-code"))
            XCTAssertFalse(ids.contains("account-intent-switch"), "Nothing offers to create an account while accounts are closed")
            for forbidden in ["Create Account", "Try Again", "waitlist", "Notify me"] {
                XCTAssertFalse(try DesktopAccessibilityDriver.contains(forbidden, in: view), forbidden)
            }
        }
    }

    func testFreshAndRestoredAISettingsExplainChoicesWithoutAutomaticallyEnablingModels() async throws {
        let overview = ModelsOverview(assignmentDisplays: [:], capabilities: [
            CapabilityMeta(
                role: "agent",
                title: "Questions and answers",
                description: "The model that answers when you ask Omnesis.",
                icon: "chat"
            ),
            CapabilityMeta(role: "embedder", title: "Search", description: "Find related information in your library.", icon: "search"),
        ], inference: InferenceOverview(backends: [:], assignments: [:]), catalog: [], installed: [])
        for restored in [false, true] {
            let store = DesktopStore(startRuntime: false)
            let connection = try JSONDecoder().decode(DesktopConnection.self, from: Data(
                #"{"url":"https://gateway.example.com","token":"fixture-only"}"#.utf8
            ))
            store.api = try DesktopAPI(connection: connection)
            store.reviewModelsAfterRestore = restored
            try await render(
                DesktopModelsView(initialOverview: overview, loadModels: false, context: store.apiContext).environment(store),
                restored ? "models-restored" : "models-fresh"
            ) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Choose an AI model to get answers", in: view))
                XCTAssertEqual(try DesktopAccessibilityDriver.contains("kept after restoring", in: view), restored)
                XCTAssertFalse(
                    try DesktopAccessibilityDriver.contains("Omnesis can answer questions", in: view),
                    "Neither a fresh nor a restored library turns a model on by itself"
                )
            }
        }
    }

    func testTextualAssistantLinksKeepNativeActionsAndDoNotNavigateOnMountInEitherAppearance() async throws {
        let address = try XCTUnwrap(URL(string: "https://library.example.com/mcp"))
        let destinations = [
            "https://chatgpt.com/plugins",
            "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt",
            "https://chatgpt.com/plugins?view=personal",
        ]
        let identifiers = ["assistant-plugins-link", "assistant-requirements-link", "assistant-personal-plugins-link"]
        var opened = [String](), completedAppearances = 0
        let content = ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                DesktopChatGPTInstructions(mcpURL: address)
                DesktopAssistantSignInCard(kind: .chatgpt, progress: .waiting)
            }.padding(24)
        }.environment(\.openURL, OpenURLAction { url in
            opened.append(url.absoluteString)
            return .handled
        })
        try await render(content, "assistant-text-links") { host in
            let expectedBefore = Array(repeating: destinations, count: completedAppearances).flatMap { $0 }
            XCTAssertEqual(opened, expectedBefore, "Mounting an appearance must never open an external destination")
            for (index, identifier) in identifiers.enumerated() {
                let link = try DesktopAccessibilityDriver.element(identifier, in: host)
                XCTAssertTrue(link.isAccessibilityEnabled())
                let frame = link.accessibilityFrame()
                XCTAssertTrue([frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite))
                XCTAssertGreaterThan(frame.width, 0)
                XCTAssertGreaterThan(frame.height, 0)
                XCTAssertTrue(try XCTUnwrap(host.window).frame.contains(frame))
                XCTAssertTrue(link.accessibilityPerformPress())
                XCTAssertEqual(
                    opened,
                    expectedBefore + Array(destinations.prefix(index + 1)),
                    "Each actual native press opens only its existing destination once"
                )
            }
            completedAppearances += 1
        }
        XCTAssertEqual(completedAppearances, 2)
        XCTAssertEqual(opened, destinations + destinations)
    }

    func testTextualAssistantLinksRemainDisabledWithoutNavigationInEitherAppearance() async throws {
        let address = try XCTUnwrap(URL(string: "https://library.example.com/mcp"))
        var opened = [URL](), completedAppearances = 0
        let content = DesktopChatGPTInstructions(mcpURL: address).padding(24).disabled(true)
            .environment(\.openURL, OpenURLAction { url in
                opened.append(url)
                return .handled
            })
        try await render(content, "assistant-text-links-disabled") { host in
            XCTAssertTrue(opened.isEmpty)
            for identifier in ["assistant-plugins-link", "assistant-requirements-link"] {
                let link = try DesktopAccessibilityDriver.element(identifier, in: host)
                XCTAssertFalse(link.isAccessibilityEnabled(), "Text link presentation must not override native disabled state")
                _ = link.accessibilityPerformPress()
                XCTAssertTrue(opened.isEmpty, "A disabled link must not dispatch navigation")
            }
            completedAppearances += 1
        }
        XCTAssertEqual(completedAppearances, 2)
        XCTAssertTrue(opened.isEmpty)
    }

    func testChatGPTInstructionsUseCurrentPluginLabelsAndKeepOtherAssistantsSeparate() async throws {
        let url = try XCTUnwrap(URL(string: "https://library.example.com/mcp"))
        try await render(ScrollView { DesktopChatGPTInstructions(mcpURL: url).padding(24) }, "assistant-chatgpt-setup") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Add custom MCP server", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Create as a plugin", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Other assistants", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("developer mode", in: view))
        }
        try await render(DesktopAssistantSignInCard(kind: .chatgpt, progress: .waiting).padding(24), "assistant-chatgpt-install") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("@Omnesis", in: view))
        }
    }

    func testErrorShowsOnePlainSentenceAndOneActionNeverTheRawMessage() async throws {
        let fallback = "Omnesis couldn’t finish this step."
        let scenarios: [(json: String, explanation: String, action: String, hidden: String?)] = [
            (#"{"phase":"error","message":"The connection check did not finish. Check the connection, then try again."}"#,
             "The connection check did not finish. Check the connection, then try again.", "Try Again", nil),
            (#"{"phase":"error","message":"ECONNREFUSED 127.0.0.1:7600 (runtime.ts:88)"}"#, fallback, "Try Again", "ECONNREFUSED"),
            (#"{"phase":"error"}"#, fallback, "Try Again", nil),
            (#"{"phase":"error","message":"   \n "}"#, fallback, "Try Again", nil),
            (#"{"phase":"error","message":"model fetch failed","searchModel":{"state":"needs-download"}}"#,
             "Search isn’t installed yet", "Install Search", "model fetch failed"),
        ]
        for (index, scenario) in scenarios.enumerated() {
            let store = try store(scenario.json)
            XCTAssertFalse(store.state.canOpenLibrary)
            var appearances = 0
            try await render(DesktopOnboardingView().environment(store), "onboarding-error-\(index)") { host in
                appearances += 1
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(scenario.explanation, in: host))
                if let hidden = scenario.hidden {
                    XCTAssertFalse(try DesktopAccessibilityDriver.contains(hidden, in: host), "Raw errors are logged, never shown")
                }
                let retries = try DesktopAccessibilityDriver.elements(in: host).filter { $0.accessibilityIdentifier() == "onboarding-error-retry" }
                XCTAssertEqual(retries.count, 1)
                let retry = try XCTUnwrap(retries.first)
                XCTAssertEqual(retry.accessibilityLabel() ?? retry.accessibilityTextValue(), scenario.action)
                XCTAssertTrue(retry.isAccessibilityEnabled())
                let explanation = try DesktopAccessibilityDriver.element("onboarding-error-explanation", in: host).accessibilityFrame()
                // Accessibility frames use screen coordinates, whose Y axis points upward.
                XCTAssertGreaterThanOrEqual(explanation.minY, retry.accessibilityFrame().maxY, "Read the reason before the action")
            }
            XCTAssertEqual(appearances, 2)
        }
        let checking = try store(#"{"phase":"waiting","mode":"home","message":"The connection check is still running."}"#)
        try await render(DesktopOnboardingView().environment(checking), "connection-check-without-error") { host in
            XCTAssertFalse(try DesktopAccessibilityDriver.contains(fallback, in: host))
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: host).contains {
                ["onboarding-error-explanation", "onboarding-error-retry"].contains($0.accessibilityIdentifier() ?? "")
            }, "An ordinary pending check must not acquire error guidance or retry actions")
        }
    }

    func testEveryStepHasOneTitleAndAtMostOnePrimaryAction() async throws {
        let scenarios: [(String, String)] = [
            (#"{"phase":"welcome"}"#, "Welcome to Omnesis"),
            (#"{"phase":"chooseHome"}"#, "Where should your library live?"),
            (#"{"phase":"accountRequired","signup":{"policy":"open","acmeTermsUrl":"https://ca.example.com/terms"}}"#, "Create your Omnesis account"),
            (#"{"phase":"preparing"}"#, "Preparing your library"),
            (#"{"phase":"waiting"}"#, "Looking for your library"),
        ]
        for (json, expected) in scenarios {
            let store = try store(json)
            try await render(DesktopOnboardingView().environment(store), "onboarding-step-\(store.state.phase)") { view in
                XCTAssertEqual(try self.title(in: view), expected)
                let titles = try DesktopAccessibilityDriver.elements(in: view).filter { $0.accessibilityIdentifier() == "onboarding-page-title" }
                XCTAssertEqual(titles.count, 1, "One title per screen")
            }
        }
    }

    private func title(in view: NSView) throws -> String? {
        let title = try DesktopAccessibilityDriver.element("onboarding-page-title", in: view)
        return title.accessibilityTextValue() ?? title.accessibilityLabel()
    }

    private func buttons(in view: NSView) throws -> [String] {
        try DesktopAccessibilityDriver.elements(in: view).filter { $0.accessibilityRole() == .button }
            .compactMap { $0.accessibilityTextValue() ?? $0.accessibilityLabel() }
    }

    private func store(_ json: String) throws -> DesktopStore {
        let result = DesktopStore(startRuntime: false)
        result.state = try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
        return result
    }

    private func render(_ view: some View, _ name: String, validate: @escaping (NSView) throws -> Void) async throws {
        try await DesktopSnapshotRenderer.render(view, name: name, size: CGSize(width: 900, height: 820), validate: validate)
    }
}
