// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// A Mac joined to a library elsewhere chooses whether it also collects: at joining, in Settings, and
/// in what Sources and Setup offer when it only uses the library.
@MainActor
final class DesktopCollectingTests: XCTestCase {
    private static let size = CGSize(width: 1080, height: 740)

    func testOnlyAJoinedMacThatOptedOutUsesItsLibraryOnly() throws {
        XCTAssertTrue(try state(#"{"phase":"ready","mode":"joined","collecting":false}"#).usesLibraryOnly)
        XCTAssertFalse(try state(#"{"phase":"ready","mode":"joined","collecting":true}"#).usesLibraryOnly)
        XCTAssertFalse(try state(#"{"phase":"ready","mode":"joined"}"#).usesLibraryOnly, "An older runtime reports no choice: it collects")
        XCTAssertFalse(try state(#"{"phase":"ready","mode":"home","collecting":false}"#).usesLibraryOnly)
    }

    func testJoiningOffersCollectingOrOnlyUsingBeforeSignIn() async throws {
        let store = DesktopStore.preview()
        try await DesktopSnapshotRenderer.render(
            DesktopJoinStep(collect: .constant(true), back: {}).environment(store).frame(width: 600).padding(48),
            name: "join-choice", size: CGSize(width: 720, height: 520)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Also collect from this Mac", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Just use Omnesis here", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("join-sign-in", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("same Omnesis account", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Sign in once in your browser", in: view))
            for jargon in ["collector", "client", "gateway"] {
                XCTAssertFalse(try DesktopAccessibilityDriver.contains(jargon, in: view), "No jargon: \(jargon)")
            }
        }
    }

    func testALibraryNotFoundSaysWhatThatComputerNeeds() async throws {
        let store = DesktopStore.preview()
        store.state = DesktopState(
            phase: .chooseHome,
            message: "If you already have a library, check that it’s encrypted and the computer that keeps it is signed in to the same Omnesis account."
        )
        try await DesktopSnapshotRenderer.render(DesktopRootView().environment(store), name: "join-library-not-found", size: Self.size) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("home-not-found", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("same Omnesis account", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("omnesis cloud connect", in: view))
        }
    }

    func testRebuildingSettingsForNewCaptureAddressesKeepsTheCollectingPage() async throws {
        let store = try joinedStore(collecting: true)
        store.destination = .settings
        store.state = try connectedCollector(address: "192.0.2.1")
        store.showCollecting = true
        store.state = try connectedCollector(address: "192.0.2.2")
        XCTAssertTrue(store.showCollecting)
        try await DesktopSnapshotRenderer.render(
            DesktopLibraryStack { DesktopSettingsView() }.environment(store),
            name: "settings-collecting-rebuilt", size: Self.size
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-stop", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: view).contains { $0.accessibilityIdentifier() == "collecting-confirm-stop" })
        }
    }

    func testLeavingSettingsOrLosingTheLibraryClearsTheCollectingPage() throws {
        let store = try joinedStore(collecting: true)
        store.destination = .settings
        store.showCollecting = true
        store.destination = .ask
        XCTAssertFalse(store.showCollecting)
        store.destination = .settings
        store.showCollecting = true
        store.state = DesktopState(phase: .welcome)
        XCTAssertFalse(store.showCollecting)
    }

    func testChangingCollectorOrStoppingClosesCollectingSettings() throws {
        let store = try joinedStore(collecting: true)
        store.state = try connectedCollector()
        store.showCollecting = true
        store.state = try connectedCollector(collector: "another-device")
        XCTAssertFalse(store.showCollecting)
        store.showCollecting = true
        store.state = try connectedCollector(collector: "another-device", collecting: false)
        XCTAssertFalse(store.showCollecting)
    }

    private func connectedCollector(
        collector: String = "collector", address: String = "192.0.2.1", collecting: Bool = true
    ) throws -> DesktopState {
        try state(#"""
        {"phase":"ready","mode":"joined","encrypted":true,"collecting":\#(collecting),"installationId":"desktop-0000000000000001",
         "connection":{"url":"https://gateway.example.com","token":"fixture-only","deviceId":"viewer","collectorDeviceId":"\#(collector)",
         "capture":{"url":"https://library.example.com","fingerprint":"fixture","directCandidates":[{"address":"\#(address)","port":443}]}}}
        """#)
    }

    func testGeneralSettingsOffersCollectingOnAJoinedMac() async throws {
        let store = try usingOnlyStore()
        store.settingsTab = "general"
        try await DesktopSnapshotRenderer.render(
            DesktopSettingsView().environment(store), name: "settings-general-uses-only", size: CGSize(width: 720, height: 760)
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("settings-collecting", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("This Mac only uses your library.", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Access on this Mac", in: view), "Nothing to read here")
        }
    }

    func testCollectingPageWhenThisMacOnlyUsesItsLibrary() async throws {
        let store = try usingOnlyStore()
        try await DesktopSnapshotRenderer.render(DesktopCollectingView().environment(store), name: "collecting-off", size: Self.size) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-off", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-start", in: view))
        }
    }

    func testCollectingPageWhenThisMacCollects() async throws {
        let store = try joinedStore(collecting: true)
        try await DesktopSnapshotRenderer.render(DesktopCollectingView().environment(store), name: "collecting-on", size: Self.size) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-on", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-stop", in: view))
        }
    }

    func testCollectingCannotChangeWhileOmnesisIsStoppedOrTheLibraryDoesNotAnswer() async throws {
        let store = DesktopStore.preview()
        for collecting in [true, false] {
            store.state = try state(#"{"phase":"waiting","mode":"joined","collecting":\#(collecting),"stopped":true}"#)
            try await DesktopSnapshotRenderer.render(
                DesktopCollectingView().environment(store), name: "collecting-stopped-\(collecting)", size: Self.size
            ) { view in
                XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-stopped", in: view))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Start Omnesis", in: view))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Stop Collecting…", in: view))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Collect from This Mac", in: view))
            }
        }
        store.state = try state(#"{"phase":"waiting","mode":"joined","collecting":true}"#)
        try await DesktopSnapshotRenderer.render(
            DesktopCollectingView().environment(store), name: "collecting-not-connected", size: Self.size
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-on", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("once that computer is on and online again", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Stop Collecting…", in: view))
        }
    }

    func testTheLibraryStatusSaysStoppedAndNotSetUp() throws {
        let store = DesktopStore.preview()
        for (json, label, kind) in [
            (#"{"phase":"waiting","mode":"joined","stopped":true}"#, "Stopped", DesktopStatusKind.off),
            (#"{"phase":"waiting","retired":true}"#, "Not set up", .off),
            (#"{"phase":"waiting","mode":"joined"}"#, "Connecting…", .working),
        ] {
            store.state = try state(json)
            XCTAssertEqual(DesktopLibraryStatus.of(store), .init(kind: kind, label: label))
        }
    }

    func testStoppingReviewsTheSourcesThisMacCollectsAndKeepsThemByDefault() async throws {
        let store = try joinedStore(collecting: true)
        XCTAssertEqual(DesktopCollectingModel().data, .keep, "Stopping keeps what this Mac collected unless the owner chooses otherwise")
        let model = try DesktopCollectingModel(impact: impact(), reviewing: true)
        try await DesktopSnapshotRenderer.render(
            DesktopCollectingView(model: model).environment(store), name: "collecting-stop-review", size: Self.size
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-return", in: view), "Stopping is not for ever")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Example Notes", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your other computers keep collecting it", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-data-keep", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("collecting-data-delete", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Stop Collecting", in: view))
        }
    }

    func testChoosingToDeleteSaysSoOnTheButton() async throws {
        let store = try joinedStore(collecting: true)
        let model = try DesktopCollectingModel(impact: impact(), reviewing: true, data: .delete)
        try await DesktopSnapshotRenderer.render(
            DesktopCollectingView(model: model).environment(store), name: "collecting-stop-delete", size: Self.size
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Stop and Delete…", in: view))
        }
    }

    func testAFailedChangeSaysSoInOneSentence() async throws {
        let store = try usingOnlyStore()
        let model = DesktopCollectingModel(failure: "This Mac couldn’t start collecting. Try again.")
        try await DesktopSnapshotRenderer.render(
            DesktopCollectingView(model: model).environment(store), name: "collecting-failed", size: Self.size
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("This Mac couldn’t start collecting. Try again.", in: view))
        }
    }

    func testSourcesOnAMacThatOnlyUsesItsLibraryAddsNothingHere() async throws {
        let store = try usingOnlyStore()
        store.sources = try JSONDecoder().decode([DesktopSource].self, from: Data(
            #"[{"id":"example:notes","type":"example-notes","accountId":"Example notebook","enabled":true,"deviceId":"00000000-0000-4000-8000-000000000009"}]"#
                .utf8
        ))
        try await DesktopSnapshotRenderer.render(
            DesktopSourcesView(observeHealth: false).environment(store), name: "sources-uses-only", size: Self.size
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("sources-uses-library-only", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("sources-start-collecting", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Example notebook", in: view), "The library’s sources stay visible")
            XCTAssertNil(try? DesktopAccessibilityDriver.element("add-source", in: view), "Nothing is added on this Mac")
        }
    }

    func testEmptySourcesOnAMacThatOnlyUsesItsLibrary() async throws {
        let store = try usingOnlyStore()
        try await DesktopSnapshotRenderer.render(
            DesktopSourcesView(observeHealth: false).environment(store), name: "sources-uses-only-empty", size: Self.size
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("sources-uses-library-only", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("add-source-empty", in: view))
        }
    }

    func testSetupDoesNotAskAMacThatOnlyUsesItsLibraryAboutCollecting() async throws {
        let store = try usingOnlyStore()
        try await DesktopSnapshotRenderer.render(
            DesktopSetupChecklist(loadStatus: false).environment(store), name: "setup-uses-only", size: Self.size
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("This Mac doesn’t collect", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("This Mac needs to reconnect", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Omnesis needs your permission", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("setup-sources", in: view), "Nothing to add on this Mac")
        }
    }

    func testAComputerWithoutTheAppGetsOneInstallCommandThatAsksForTheCode() async throws {
        let address = "https://g-example.relay.example.com"
        XCTAssertEqual(
            DesktopCollectorInstallCommand.command(address: address),
            "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url https://g-example.relay.example.com"
        )
        XCTAssertFalse(DesktopCollectorInstallCommand.command(address: address).contains("--code"), "The code stays out of shell history")
        try await DesktopSnapshotRenderer.render(
            DesktopCollectorInstallCommand(address: address).environment(DesktopStore.preview()).frame(width: 560).padding(32),
            name: "pairing-install-command", size: CGSize(width: 640, height: 260)
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("pairing-install-command", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("On a computer without the app", in: view))
        }
    }

    func testOneTimeCommandIsVisibleAlongsideCopyAtNarrowWidth() async throws {
        let pairing = PendingPairing(pairingCode: "TEST123456", expiresAt: Int64(Date().timeIntervalSince1970 * 1000) + 600_000)
        try await DesktopSnapshotRenderer.render(
            DesktopPairingCodeCard(code: pairing, address: "https://gateway.example.org", command: true) {},
            name: "pairing-cli-command", size: CGSize(width: 360, height: 280)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("omnesis pair TEST123456 --gateway-url https://gateway.example.org", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Copy Command", in: view))
        }
    }

    func testConnectedMacsOfferTheWebPortal() async throws {
        let store = DesktopStore.preview()
        store.state = try state(
            #"{"phase":"ready","mode":"home","encrypted":true,"installationId":"desktop-0000000000000001","connection":{"url":"https://localhost:18601","token":"fixture-only"}}"#
        )
        store.settingsTab = "general"
        try await DesktopSnapshotRenderer.render(
            DesktopSettingsView().environment(store), name: "settings-general-home-portal", size: CGSize(width: 720, height: 1100)
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("settings-open-portal", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("settings-collecting", in: view), "A Mac that keeps its library always collects")
        }
        for collecting in [true, false] {
            let joined = try joinedStore(collecting: collecting)
            joined.settingsTab = "general"
            try await DesktopSnapshotRenderer.render(
                DesktopSettingsView().environment(joined), name: "settings-general-joined-portal-\(collecting)", size: CGSize(width: 720, height: 960)
            ) { view in
                XCTAssertNotNil(try DesktopAccessibilityDriver.element("settings-open-portal", in: view))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("You may need to sign in", in: view))
            }
        }
    }

    func testSourceActionOpensTheRightPageWithoutLeavingTheCurrentPlace() async throws {
        for collecting in [false, true] {
            let store = try joinedStore(collecting: collecting)
            let navigator = DesktopLibraryNavigator()
            store.destination = .search
            try await DesktopSnapshotRenderer.render(
                DesktopSourceSetupAction().environment(store).environment(\.desktopLibraryNavigator, navigator),
                name: collecting ? "library-source-action" : "library-collect-action", size: CGSize(width: 320, height: 100)
            ) { view in
                let action = try DesktopAccessibilityDriver.element("library-source-setup", in: view)
                XCTAssertEqual(action.accessibilityLabel(), collecting ? "Add a Source" : "Collect from This Mac")
                try DesktopAccessibilityDriver.press("library-source-setup", in: view)
                guard case .place(let page) = navigator.path.last else { return XCTFail("Expected an in-window page") }
                XCTAssertEqual(page.id, collecting ? "add-source" : "collect-here")
                navigator.back(from: .place(page))
                XCTAssertTrue(navigator.path.isEmpty)
                XCTAssertEqual(store.destination, .search)
            }
        }
    }

    // MARK: Fixtures

    private func state(_ json: String) throws -> DesktopState {
        try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
    }

    private func usingOnlyStore() throws -> DesktopStore {
        try joinedStore(collecting: false)
    }

    private func joinedStore(collecting: Bool) throws -> DesktopStore {
        let store = DesktopStore.preview()
        store.state = try state(
            #"{"phase":"ready","mode":"joined","encrypted":true,"collecting":\#(collecting),"homeName":"Studio iMac","installationId":"desktop-0000000000000001","connection":{"url":"https://gateway.example.com","token":"fixture-only"}}"#
        )
        store.descriptors = try JSONDecoder().decode([DesktopDescriptor].self, from: Data(
            ##"[{"id":"example-notes","name":"Example Notes","description":"Invented","hasAuthFlow":false,"hasDiscover":false,"icon":{"color":"#FFFFFF","bgColor":"#B8860B"}},{"id":"example-mail","name":"Example Mail","description":"Invented","hasAuthFlow":false,"hasDiscover":false,"icon":{"color":"#FFFFFF","bgColor":"#3A7BE0"}}]"##
                .utf8
        ))
        return store
    }

    private func impact() throws -> DeviceForgetImpact {
        try JSONDecoder().decode(DeviceForgetImpact.self, from: Data(
            #"{"fingerprint":"\#(String(repeating: "a", count: 64))","sources":[{"id":"example:notes","type":"example-notes","multiDeviceMode":"single","otherDeviceCount":0,"deleteScope":"source"},{"id":"example:mail","type":"example-mail","multiDeviceMode":"replicated","otherDeviceCount":1,"deleteScope":"none"}]}"#
                .utf8
        ))
    }
}
