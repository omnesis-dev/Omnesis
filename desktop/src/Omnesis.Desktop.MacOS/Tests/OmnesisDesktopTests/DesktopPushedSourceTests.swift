// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Sources a phone pushes: how every page names and draws them, the actions their menus offer, the
/// problem their cards report, and the page that opens with no collector describing them.
@MainActor
final class DesktopPushedSourceTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private static let phoneSource =
        #"{"id":"apple-health:phone","type":"apple-health","accountId":"phone","enabled":true,"deviceId":"phone","members":["phone"],"pushBased":true,"resyncModes":["from-scratch"],"config":{"params":{}}}"#
    private static let devices =
        #"[{"id":"local","name":"Maya’s MacBook Pro","kind":"collector","online":true},{"id":"phone","name":"Maya’s iPhone","kind":"ios","online":true}]"#
    private static let meta = ##"{"apple-health":{"label":"Apple Health","accentColor":"#FF2D55","bgColor":"#2D1620"}}"##
    private static let phoneHealth =
        #"{"sourceId":"apple-health:phone","deviceId":"phone","state":"error","notices":[{"kind":"error","severity":"error","title":"Health access was turned off.","detail":"Turn it back on in the Health app.","steps":["Open Settings on the iPhone","Turn on Health access for Omnesis"]}]}"#

    // MARK: - Names and icons

    func testCatalogLayersDescriptorFamilyAndAccountAsThePortalDoes() throws {
        let descriptor = try decode(
            DesktopDescriptor.self,
            ##"{"id":"mail","name":"Mail","description":"Invented","hasAuthFlow":false,"hasDiscover":false,"unitName":"email","icon":{"color":"#3366FF"}}"##
        )
        let source = try decode(DesktopSource.self, #"{"id":"mail:work","type":"mail","accountId":"work","enabled":true,"deviceId":"local"}"#)
        let meta = try decode(
            [String: SourceMeta].self,
            ##"{"mail":{"label":"Example Mail"},"mail:work":{"label":"Work Mail","accentColor":"#112233"},"apple-health":{"label":"Apple Health"}}"##
        )
        let catalog = DesktopSourceCatalog(descriptors: [descriptor], sources: [source], meta: meta)

        let work = catalog.identity(sourceId: "mail:work")
        XCTAssertEqual(work.name, "Work Mail", "An account's own entry wins")
        XCTAssertEqual(work.art.color, "#112233")
        XCTAssertEqual(work.unitName, "email", "The unit comes from the descriptor")
        XCTAssertEqual(catalog.identity(type: "mail").name, "Example Mail", "The family entry sits above the descriptor")
        XCTAssertEqual(catalog.identity(sourceId: "apple-health:phone").name, "Apple Health", "A pushed family is named with no descriptor")
        XCTAssertTrue(catalog.knows(sourceId: "apple-health:phone"))
        XCTAssertEqual(catalog.identity(sourceId: "location-visits:phone").name, "Location Visits", "A type nothing names reads as words")
        XCTAssertFalse(catalog.knows(sourceId: "location-visits:phone"))
        XCTAssertEqual(DesktopSourceCatalog.readable("activity_segments"), "Activity Segments")
    }

    // MARK: - Menus

    private func source(_ extra: String) throws -> DesktopSource {
        try decode(DesktopSource.self, #"{"id":"notes:shared","type":"notes","accountId":"local","enabled":true,"deviceId":"local","resyncModes":["in-place"],"# + extra + "}")
    }

    private func devices(_ entries: [(String, Bool)]) throws -> [DesktopDevice] {
        try decode(
            [DesktopDevice].self,
            "[" + entries.map { #"{"id":"\#($0.0)","name":"\#($0.0)","kind":"collector","online":\#($0.1)}"# }.joined(separator: ",") + "]"
        )
    }

    func testSingleCollectorMenuOffersNoOtherComputerAndNoStop() throws {
        let menu = try DesktopSourceMenu(
            source: source(#""members":["local"],"multiDeviceMode":"replicated","joinCandidates":[]"#),
            devices: devices([("local", true)]),
            descriptor: nil
        )
        XCTAssertTrue(menu.canCollectNow)
        XCTAssertTrue(menu.canPause)
        XCTAssertFalse(menu.canResume)
        XCTAssertTrue(menu.canReadAgain)
        XCTAssertEqual(menu.joinCandidates, [], "No other connected computer: no Collect on Another Computer")
        XCTAssertEqual(menu.detachable, [], "One computer collects it: no Stop Collecting On")
    }

    func testMultiCollectorMenuOffersOnlyComputersThatCanAct() throws {
        let menu = try DesktopSourceMenu(
            source: source(#""members":["local","studio"],"multiDeviceMode":"replicated","joinCandidates":["spare","away","gone"]"#),
            devices: devices([("local", true), ("studio", true), ("spare", true), ("away", false)]),
            descriptor: nil
        )
        XCTAssertEqual(menu.joinCandidates, ["spare"], "Offline and unknown computers are no destination")
        XCTAssertEqual(menu.detachable, ["local", "studio"])
    }

    func testAComputerThatMustConnectAgainIsNotOffered() throws {
        let devices = try decode([DesktopDevice].self, #"""
        [{"id":"local","name":"local","kind":"collector","online":true},
         {"id":"spare","name":"spare","kind":"collector","online":true,"needsPairing":true}]
        """#)
        let menu = try DesktopSourceMenu(
            source: source(#""members":["local"],"multiDeviceMode":"replicated","joinCandidates":["spare"]"#), devices: devices, descriptor: nil
        )
        XCTAssertEqual(menu.joinCandidates, [])
    }

    func testSourceThatOneComputerOwnsOffersNoSharing() throws {
        let menu = try DesktopSourceMenu(
            source: source(#""members":["local"],"joinCandidates":["spare"]"#),
            devices: devices([("local", true), ("spare", true)]),
            descriptor: nil
        )
        XCTAssertEqual(menu.joinCandidates, [])
        XCTAssertEqual(menu.detachable, [])
    }

    /// What setting a type up again adds, from the source of it there is.
    func testAnotherSetupIsOfferedWhereItAddsSomething() throws {
        func next(_ extra: String, _ source: DesktopSource) throws -> DesktopNextSetup? {
            let descriptor = try decode(
                DesktopDescriptor.self,
                #"{"id":"notes","name":"Notes","description":"Invented","hasAuthFlow":false,"hasDiscover":false,"# + extra + "}"
            )
            return try DesktopSourceMenu(source: source, devices: devices([("local", true), ("studio", true)]), descriptor: descriptor)
                .nextSetup(among: [source])
        }
        let hosts = #""devices":[{"id":"local","name":"Local"},{"id":"studio","name":"Studio"}]"#
        let mine = try source(#""members":["local"]"#)
        XCTAssertEqual(try next(hosts, mine), .account)
        XCTAssertEqual(try next(hosts + #","singleInstance":true"#, mine), .device, "The other computer has none yet")
        XCTAssertNil(try next(#""devices":[{"id":"local"}],"singleInstance":true"#, mine), "One for each computer, and it has one")
        let joinable = try source(#""members":["local"],"multiDeviceMode":"replicated","joinCandidates":["studio"]"#)
        XCTAssertNil(try next(hosts + #","singleInstance":true"#, joinable), "Offered by name instead")
        XCTAssertNil(try next(#""pushBased":true"#, mine), "Only its own app sets it up")
        XCTAssertEqual(try next(#""pushBased":true,"setupGuide":"browser-extension""#, mine), .device)
        XCTAssertNil(try next(hosts, source(#""archived":true"#)), "Only its history is left")
    }

    func testPushedSourceCannotBeAskedToCollectOrReadAgain() throws {
        let menu = try DesktopSourceMenu(
            source: decode(DesktopSource.self, Self.phoneSource),
            devices: decode([DesktopDevice].self, Self.devices),
            descriptor: nil
        )
        XCTAssertFalse(menu.canCollectNow)
        XCTAssertFalse(menu.canReadAgain)
        XCTAssertTrue(menu.canPause)
        XCTAssertNil(menu.historyImport)
    }

    func testPausedSourceOffersResumeOnlyWhileAComputerCanCollectIt() throws {
        let paused = try decode(
            DesktopSource.self,
            #"{"id":"notes:local","type":"notes","accountId":"local","enabled":false,"deviceId":"local","members":["local"]}"#
        )
        XCTAssertTrue(try DesktopSourceMenu(source: paused, devices: devices([("local", true)]), descriptor: nil).canResume)
        XCTAssertFalse(DesktopSourceMenu(source: paused, devices: [], descriptor: nil).canResume, "No computer left to collect it")
    }

    // MARK: - Problems

    private func interruption(
        code: Int = -1004, stamp: String? = Date(timeIntervalSinceNow: -60).ISO8601Format(), extra: String = "", withNotice: Bool = true
    ) -> String {
        let message = "Error Domain=NSURLErrorDomain Code=\(code) UserInfo={Task=PrivateTask}"
        let time = stamp.map { #","erroredAt":"\#($0)""# } ?? ""
        let notice = withNotice
            ? #","notices":[{"kind":"error","severity":"error","title":"The last sync failed","detail":"\#(message)"}]"# : ""
        return #"{"sourceId":"apple-health:phone","deviceId":"phone","state":"error","errorMessage":"\#(message)"\#(time)\#(notice)\#(extra)}"#
    }

    func testRecentConnectionFailuresWaitWithoutDisplayingNetworkDiagnostics() throws {
        let source = try decode(DesktopSource.self, Self.phoneSource)
        for code in [-1001, -1003, -1004, -1005, -1006, -1009] {
            let health = try decode(DesktopSourceHealth.self, interruption(code: code, withNotice: code != -1009))
            let status = try XCTUnwrap(DesktopSourceStatus.make(source: source, health: health, devices: []))
            XCTAssertEqual(status.kind, .working)
            XCTAssertFalse(status.needsPerson)
            XCTAssertFalse(health.needsAttention)
            XCTAssertNil(DesktopSourceProblem.of(health, source: source))
            XCTAssertEqual(health.displayNotices.first?.severity, "info")
            XCTAssertFalse(health.displayNotices.first?.detail?.contains("PrivateTask") == true)
            XCTAssertEqual(DesktopSourceStatus.summary([status], reachable: true).kind, .working)
        }
    }

    func testLegacyAndroidInterruptionHasTheSameGracePeriodWithoutExposingAddresses() throws {
        let original = "Error Domain=NSURLErrorDomain Code=-1004 UserInfo={Task=PrivateTask}"
        for message in [
            "java.net.ConnectException: Failed to connect to host.example.org/192.0.2.1:443",
            "Failed to connect to host.example.org/192.0.2.1:443",
            "java.net.UnknownHostException: host.example.org",
        ] {
            let report = interruption().replacingOccurrences(of: original, with: message)
            let recent = try decode(DesktopSourceHealth.self, report)
            XCTAssertTrue(recent.waitingForConnection)
            XCTAssertFalse(recent.needsAttention)
            XCTAssertEqual(recent.displayNotices.first?.severity, "info")
            let expired = interruption(stamp: Date(timeIntervalSinceNow: -1900).ISO8601Format())
            for failed in [
                expired.replacingOccurrences(of: original, with: message),
                report.replacingOccurrences(of: message, with: "Upload refused. " + message),
            ] {
                let health = try decode(DesktopSourceHealth.self, failed)
                XCTAssertTrue(health.needsAttention)
                XCTAssertFalse(health.displayError?.contains("host.example.org") == true)
                XCTAssertFalse(health.displayNotices.first?.detail?.contains("host.example.org") == true)
            }
        }
    }

    func testExpiredUndatedOrNonTransientReportsRemainFailuresWithoutDiagnostics() throws {
        let source = try decode(DesktopSource.self, Self.phoneSource)
        for report in [
            interruption(stamp: Date(timeIntervalSinceNow: -1900).ISO8601Format()),
            interruption(stamp: nil, withNotice: false),
            interruption(stamp: "invalid"),
            interruption(code: -1200),
            interruption(code: -1013),
            interruption(code: -10040),
            interruption().replacingOccurrences(of: "Error Domain=", with: "Upload refused. Error Domain="),
            interruption(extra: #","remediation":{"summary":"Review access","steps":["Open Settings"]}"#),
        ] {
            let health = try decode(DesktopSourceHealth.self, report)
            XCTAssertTrue(health.needsAttention)
            XCTAssertEqual(DesktopSourceStatus.make(source: source, health: health, devices: [])?.kind, .failed)
            let problem = try XCTUnwrap(DesktopSourceProblem.of(health, source: source))
            XCTAssertFalse(problem.summary(device: nil).contains("NSURLErrorDomain"))
            XCTAssertFalse(problem.summary(device: nil).contains("PrivateTask"))
        }
    }

    func testRepeatedConnectionFailureFromNewerPhonesIsImmediatelyActionable() throws {
        let report = interruption().replacingOccurrences(
            of: "Error Domain=NSURLErrorDomain Code=-1004 UserInfo={Task=PrivateTask}",
            with: "This phone still can’t reach Omnesis. Check the gateway and network. Sync will retry automatically."
        )
        let health = try decode(DesktopSourceHealth.self, report)
        XCTAssertTrue(health.needsAttention)
        XCTAssertTrue(health.displayNotices.first?.detail?.contains("Check the gateway") == true)
    }

    func testWaitingDeviceDoesNotHideAnotherMembersFailure() throws {
        let source = try decode(DesktopSource.self, Self.phoneSource)
        for state in ["synced", "needs-auth", "permission-degraded", "error"] {
            let member = #"{"sourceId":"apple-health:phone","deviceId":"other","state":"\#(state)","errorMessage":"Server refused the upload."}"#
            let report = #"{"sourceId":"apple-health:phone","state":"error","members":[\#(interruption()),\#(member)]}"#
            let health = try decode(DesktopSourceHealth.self, report)
            let status = try XCTUnwrap(DesktopSourceStatus.make(source: source, health: health, devices: []))
            XCTAssertEqual(health.needsAttention, state != "synced")
            XCTAssertEqual(status.kind, state == "synced" ? .working : state == "error" ? .failed : .attention)
            if state == "error" {
                XCTAssertEqual(DesktopSourceProblem.of(health, source: source)?.deviceId, "other")
            }
        }
    }

    func testSourcesPageShowsTemporaryConnectionLossWithoutAProblemCard() async throws {
        let library = try phoneLibrary()
        defer { library.close() }
        let store = await store(library.api)
        let health = try DesktopSourceHealthMonitor(initialStatuses: [decode(DesktopSourceHealth.self, interruption())])
        try await DesktopSnapshotRenderer.render(
            NavigationStack {
                DesktopSourcesView(initialHealth: health, observeHealth: false)
            }.environment(store),
            name: "sources-phone-retrying",
            size: CGSize(width: 1000, height: 720)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Retrying soon", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("stopped collecting", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("NSURLErrorDomain", in: hosting))
        }
    }

    func testProblemNamesTheDeviceAndItsOwnWords() throws {
        let health = try decode(DesktopSourceHealth.self, Self.phoneHealth)
        let problem = try XCTUnwrap(DesktopSourceProblem.of(health, source: decode(DesktopSource.self, Self.phoneSource)))
        XCTAssertEqual(problem.deviceId, "phone")
        XCTAssertEqual(problem.steps.count, 2)
        XCTAssertEqual(
            problem.summary(device: "Maya’s iPhone"),
            "On Maya’s iPhone: Health access was turned off."
        )
        XCTAssertEqual(problem.detail, "Turn it back on in the Health app.")
    }

    func testProblemFromAStructuredRemedyListsItsStepsProgramAndRestart() throws {
        let health = try decode(
            DesktopSourceHealth.self,
            #"{"sourceId":"files:projects","deviceId":"studio","state":"error","errorMessage":"Operation not permitted","remediation":{"summary":"Allow Omnesis to read this folder.","steps":["Open System Settings","Add the program to Full Disk Access"],"executable":"/usr/local/bin/node","restartRequired":true}}"#
        )
        let source = try decode(DesktopSource.self, #"{"id":"files:projects","type":"files","accountId":"Projects","enabled":true,"deviceId":"studio"}"#)
        let problem = try XCTUnwrap(DesktopSourceProblem.of(health, source: source))
        XCTAssertEqual(problem.title, "Allow Omnesis to read this folder.")
        XCTAssertEqual(problem.detail, "Operation not permitted")
        XCTAssertFalse(problem.summary(device: "Studio").contains("Operation not permitted"))
        XCTAssertEqual(problem.executable, "/usr/local/bin/node")
        XCTAssertEqual(problem.steps.last, "Then restart Omnesis on that computer.")
        XCTAssertEqual(problem.deviceId, "studio")
    }

    func testOneRemedyPerComputerKeepsEachSourceAndSeparateSignInActions() throws {
        func row(_ id: String, _ device: String, signIn: Bool = false) throws -> DesktopSourceRow {
            let source = try decode(
                DesktopSource.self,
                #"{"id":"\#(id)","type":"files","accountId":"work","enabled":true,"deviceId":"\#(device)"}"#
            )
            let health = try decode(
                DesktopSourceHealth.self,
                #"{"sourceId":"\#(id)","state":"error","errorMessage":"\#(id) failed","remediation":{"summary":"Grant access","steps":["Open Settings"]}}"#
            )
            return DesktopSourceRow(
                source: source, account: nil, identity: DesktopSourceIdentity(type: "files", name: "Files", art: DesktopIdentityArt()),
                status: DesktopSourceStatus(kind: .failed, label: "Error", problem: signIn ? .signIn(deviceId: device) : .failed),
                health: health
            )
        }
        let groups = try DesktopSourceProblemGroup.groups([
            row("one", "desk"), row("two", "laptop"), row("three", "desk"), row("four", "desk", signIn: true),
        ])
        XCTAssertEqual(groups.map(\.id), ["one", "two", "four"])
        XCTAssertEqual(groups.first?.others.map(\.id), ["three"])
    }

    func testOneComputerReadsAgainOnlyWhatIsItsOwn() throws {
        func ways(_ mode: String, on device: String?) throws -> [DesktopSourceResync] {
            try DesktopSourceResync.choices(decode(
                DesktopSource.self,
                #"{"id":"s","type":"t","accountId":"a","enabled":true,"deviceId":"local","multiDeviceMode":"\#(mode)","#
                    + #""resyncModes":["in-place","from-scratch"],"resyncContents":[{"content":"pictures","narrow":true}]}"#
            ), on: device)
        }
        let all: [DesktopSourceResync] = [.everything(.inPlace), .only(.pictures), .everything(.fromScratch)]
        XCTAssertEqual(try ways("replicated", on: nil), all)
        XCTAssertEqual(try ways("partitioned", on: "local"), all)
        XCTAssertEqual(try ways("replicated", on: "local"), [.everything(.inPlace)], "What the others share is not deleted")
        XCTAssertEqual(try ways("handoff", on: "local"), [], "Its computers take turns")
    }

    func testSourcesOfOneAccountShareOneSignIn() throws {
        func row(_ name: String, _ account: String?, expires: Bool = false, on device: String = "desk") throws -> DesktopSourceRow {
            let id = "\(name):\(account ?? "none")-\(device)"
            let source = try decode(
                DesktopSource.self,
                #"{"id":"\#(id)","type":"t","accountId":"a","enabled":true,"deviceId":"\#(device)"}"#
            )
            let provider = account.map { #""providerId":"\#($0)","# } ?? ""
            let state = expires ? "auth-expiring" : "needs-auth"
            return try DesktopSourceRow(
                source: source, account: nil, identity: DesktopSourceIdentity(type: "t", name: name, art: DesktopIdentityArt()),
                status: DesktopSourceStatus(
                    kind: .attention, label: "Sign in", problem: expires ? .expiring(deviceId: device) : .signIn(deviceId: device)
                ),
                health: decode(
                    DesktopSourceHealth.self, #"{"sourceId":"\#(id)",\#(provider)"deviceId":"\#(device)","state":"\#(state)"}"#
                )
            )
        }
        let groups = try DesktopSourceProblemGroup.groups([
            row("Calendar", "example:maya", expires: true), row("Mail", "example:maya"), row("Contacts", "example:maya"),
            row("Mail", "example:team"), row("Contacts", "example:maya", on: "laptop"),
            row("Files", nil), row("Photos", nil),
        ])
        XCTAssertEqual(
            groups.map(\.name), ["Mail and Contacts", "Mail", "Contacts", "Files", "Photos", "Calendar"],
            "Another account, another computer and an account nobody names keep their own, and what still works comes last"
        )
    }

    func testTheSourcesOfADeviceThatMustConnectAgainShareOneRemedy() throws {
        func row(_ name: String, _ account: String, _ device: String) throws -> DesktopSourceRow {
            let source = try decode(
                DesktopSource.self,
                #"{"id":"\#(name):\#(account)","type":"\#(name)","accountId":"\#(account)","enabled":true,"deviceId":"\#(device)"}"#
            )
            return DesktopSourceRow(
                source: source, account: nil, identity: DesktopSourceIdentity(type: name, name: name, art: DesktopIdentityArt()),
                status: DesktopSourceStatus(kind: .attention, label: "Needs reconnecting", problem: .reconnect(deviceId: device)),
                health: nil
            )
        }
        let rows = try [row("Mail", "maya", "desk"), row("Notes", "local", "laptop"), row("Mail", "team", "desk")]
        XCTAssertEqual(DesktopSourceProblemGroup.groups(rows).map(\.name), ["Mail", "Notes"])
        XCTAssertEqual(try DesktopSourceProblemGroup.groups(rows + [row("Notes", "local", "desk")]).first?.name, "Mail and Notes")
        let many = try rows + [row("Notes", "local", "desk"), row("Photos", "local", "desk")]
        XCTAssertEqual(DesktopSourceProblemGroup.groups(many).first?.name, "3 sources")
    }

    func testHealthySourceHasNoProblem() throws {
        let health = try decode(DesktopSourceHealth.self, #"{"sourceId":"apple-health:phone","deviceId":"phone","state":"synced"}"#)
        XCTAssertNil(try DesktopSourceProblem.of(health, source: decode(DesktopSource.self, Self.phoneSource)))
    }

    // MARK: - Devices

    func testComputersAreDrawnAsLaptopsUnlessTheyStayOnADesk() {
        XCTAssertEqual(DesktopDeviceIcon.symbol(kind: "collector", name: "Maya’s MacBook Air"), "laptopcomputer")
        XCTAssertEqual(DesktopDeviceIcon.symbol(kind: "collector", name: "Studio"), "laptopcomputer")
        XCTAssertEqual(DesktopDeviceIcon.symbol(kind: "collector", name: "Studio iMac"), "desktopcomputer")
        XCTAssertEqual(DesktopDeviceIcon.symbol(kind: "collector", name: "Mac mini"), "desktopcomputer")
        XCTAssertEqual(DesktopDeviceIcon.symbol(kind: "collector", name: "Mac mini", thisMac: true, laptop: true), "laptopcomputer")
        XCTAssertEqual(DesktopDeviceIcon.symbol(kind: "collector", name: "MacBook", thisMac: true, laptop: false), "desktopcomputer")
    }

    func testPhonesAndBrowsersUseThePortalsPlatformMarks() {
        XCTAssertEqual(DesktopPlatformMark(kind: "ios"), .apple)
        XCTAssertEqual(DesktopPlatformMark(kind: "android"), .android)
        XCTAssertEqual(DesktopPlatformMark(kind: "browser"), .chrome)
        XCTAssertNil(DesktopPlatformMark(kind: "collector"))
        XCTAssertTrue(DesktopPlatformMark.apple.template)
        let marks = DesktopPlatformMarks()
        marks.store(.android, svg: Data(#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>"#.utf8))
        XCTAssertTrue(marks.art(.android)?.image?.hasPrefix("data:image/svg+xml;base64,") == true)
        XCTAssertNil(marks.art(.chrome), "A mark the library never served falls back to its symbol")
    }

    // MARK: - Pages

    private func phoneLibrary() throws -> (api: DesktopAPI, close: () -> Void) {
        let revision = String(repeating: "c", count: 64)
        let snapshot = #"{"source":\#(Self.phoneSource),"revision":"\#(revision)"}"#
        let settings = #"{"sourceId":"apple-health:phone","type":"apple-health","accountId":"phone","revision":"r1","fields":[],"shared":{}}"#
        return try SourceRenderFixtures.library(
            sources: "[" + SourceRenderFixtures.source("mail:maya", "mail", account: "maya.reeves@example.com") + "," + Self.phoneSource + "]",
            devices: Self.devices,
            sourceMeta: Self.meta,
            routes: [
                "/admin/sources/apple-health:phone": snapshot,
                "/admin/sources/apple-health:phone/settings": settings,
            ]
        )
    }

    private func store(_ api: DesktopAPI) async -> DesktopStore {
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = api
        await store.refresh(reportFailure: false)
        return store
    }

    func testSourcesPageNamesThePhoneSourceAndWhereItFailed() async throws {
        let library = try phoneLibrary()
        defer { library.close() }
        let store = await store(library.api)
        XCTAssertEqual(store.sourceIdentity("apple-health:phone").name, "Apple Health")
        XCTAssertEqual(store.sourceIdentity("apple-health:phone").art.color, "#FF2D55")
        let statuses = try [decode(DesktopSourceHealth.self, Self.phoneHealth)]
        try await DesktopSnapshotRenderer.renderVisibleWindow(
            NavigationStack {
                DesktopSourcesView(initialHealth: DesktopSourceHealthMonitor(initialStatuses: statuses), observeHealth: false)
            }.environment(store).background(DesktopTheme.canvas),
            name: "sources-phone-problem",
            size: CGSize(width: 900, height: 600)
        ) { hosting in
            let card = try DesktopAccessibilityDriver.element("source-problem-apple-health:phone", in: hosting)
            XCTAssertLessThanOrEqual(card.accessibilityFrame().height, 48)
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Open Settings on the iPhone", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("On Maya’s iPhone: Health access was turned off.", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Turn it back on in the Health app.", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Apple-health", in: hosting), "No raw type is shown")
            for expanded in [true, false] {
                try DesktopAccessibilityDriver.press("source-problem-toggle", in: hosting)
                try await Task.sleep(for: .milliseconds(100))
                XCTAssertEqual(try DesktopAccessibilityDriver.contains("Open Settings on the iPhone", in: hosting), expanded)
            }
        }
    }

    func testBrowserWithCatalogGuideDoesNotRequestCollectorSettingsOrWaitForSync() async throws {
        let row = #"{"id":"web:local","type":"web","accountId":"local","enabled":true,"deviceId":"browser","pushBased":true,"config":{}}"#
        let revision = String(repeating: "a", count: 64)
        let library = try SourceRenderFixtures.library(
            sources: "[\(row)]",
            devices: #"[{"id":"browser","name":"Example browser","kind":"browser"}]"#,
            routes: ["/admin/sources/web:local": #"{"source":\#(row),"revision":"\#(revision)"}"#]
        )
        defer { library.close() }
        let host = try XCTUnwrap(library.api.connection.url.host)
        let descriptors = try decode([DesktopDescriptor].self, SourceRenderFixtures.descriptorsJSON())
        let descriptor = try XCTUnwrap(DesktopAddSourceCatalog.browserCapture(descriptors))
        let source = try decode(DesktopSource.self, row)
        let flow = DesktopSourceSettingsFlow(source: source, descriptor: descriptor, api: library.api)
        await flow.load()
        XCTAssertNil(flow.error)
        XCTAssertNotNil(flow.snapshot)
        XCTAssertFalse(flow.canEditSelectedHost)
        XCTAssertFalse(SourceRenderLibrary.received(host).contains { $0.path == "/admin/sources/descriptors" })
        let idle = try decode(DesktopSourceHealth.self, #"{"sourceId":"web:local","state":"idle"}"#)
        let status = DesktopSourceStatus.make(source: source, health: idle, devices: flow.devices)
        XCTAssertEqual(status?.label, "Automatic")
        XCTAssertEqual(status?.kind, .ready)
        let failed = try decode(DesktopSourceHealth.self, #"{"sourceId":"web:local","state":"error"}"#)
        XCTAssertEqual(DesktopSourceStatus.make(source: source, health: failed, devices: flow.devices)?.kind, .failed)
    }

    func testAnIdleCollectorStillWaitsForItsFirstSync() throws {
        let row = try source(#""members":["local"]"#)
        let idle = try decode(DesktopSourceHealth.self, #"{"sourceId":"notes:shared","state":"idle"}"#)
        XCTAssertEqual(DesktopSourceStatus.make(source: row, health: idle, devices: [])?.label, "Awaiting sync")
    }

    func testPhoneSourcePageOpensWithoutACollectorDescriptionAndEveryRequestCarriesCredentials() async throws {
        let library = try phoneLibrary()
        defer { library.close() }
        let host = try XCTUnwrap(library.api.connection.url.host)
        let store = await store(library.api)
        XCTAssertNil(store.descriptors.first { $0.id == "apple-health" }, "No collector describes a phone source")
        let source = try XCTUnwrap(store.sources.first { $0.id == "apple-health:phone" })
        let flow = DesktopSourceSettingsFlow(source: source, descriptor: nil, api: library.api)
        await flow.load()
        XCTAssertNil(flow.error)
        XCTAssertNotNil(flow.snapshot)
        let health = try DesktopSourceHealthMonitor(initialStatuses: [decode(DesktopSourceHealth.self, Self.phoneHealth)])
        try await DesktopSnapshotRenderer.render(
            NavigationStack {
                DesktopSourceSettingsView(flow: flow, health: health, live: DesktopSourcesLive())
            }.environment(store),
            name: "source-detail-phone",
            size: CGSize(width: 1000, height: 1000)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Apple Health", in: hosting))
            XCTAssertNil(
                try DesktopAccessibilityDriver.elements(in: hosting).first { $0.accessibilityIdentifier() == "source-settings-loading" },
                "An absent description never reads as loading"
            )
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-settings-problem", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("On Maya’s iPhone: Health access was turned off.", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-settings-steps", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Open Settings on the iPhone", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Turn it back on in the Health app.", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-settings-remove", in: hosting))
            XCTAssertNil(
                try DesktopAccessibilityDriver.elements(in: hosting).first { $0.accessibilityIdentifier() == "source-settings-collect" },
                "A phone pushes what it collects; the library can't ask it to collect now"
            )
        }
        flow.cancelPresentation()
        let received = SourceRenderLibrary.received(host)
        XCTAssertTrue(received.contains { $0.path == "/admin/sources/apple-health:phone" })
        XCTAssertTrue(received.contains { $0.path == "/portal/source-meta.json" })
        for request in received {
            XCTAssertEqual(request.authorization, "Bearer invented-token", "\(request.path) carries the library's credentials")
        }
    }

    // MARK: - Requests

    func testRequestsAreBuiltWithCredentialsOnTheLibrarysOwnOrigin() throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let request = try library.api.authorizedRequest("admin/config")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer invented-token")
        XCTAssertEqual(request.url?.host, library.api.connection.url.host)
        for refused in ["/admin/config", "https://elsewhere.example.org/admin/config", "//elsewhere.example.org/admin"] {
            XCTAssertThrowsError(try library.api.authorizedRequest(refused), refused)
        }
    }

    /// Every request to the library is built by `DesktopAPI.authorizedRequest`, or sets its own
    /// credentials where a page streams or steps up. A bare URL fetch would leave without them.
    func testNoSourceSendsALibraryRequestWithoutCredentials() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/OmnesisDesktop")
        let files = try FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "swift" }
        XCTAssertFalse(files.isEmpty)
        // The widget page loads in a web view that signs its own requests.
        let exempt: Set = ["DesktopAPIRequest.swift", "SourceWidgetView.swift"]
        for file in files where !exempt.contains(file.lastPathComponent) {
            let text = try String(contentsOf: file, encoding: .utf8)
            for bare in [".data(from:", ".bytes(from:", ".download(from:"] {
                XCTAssertFalse(text.contains(bare), "\(file.lastPathComponent) fetches a URL with no credentials")
            }
            if text.contains("URLRequest(url:") {
                if file.lastPathComponent == "DesktopPortalSession.swift" {
                    // Owner-only changes use the session opened with this library's token.
                    // DesktopPortalSessionTests checks the actual cookie, CSRF and login requests.
                    for credential in ["forHTTPHeaderField: \"Cookie\"", "forHTTPHeaderField: \"X-Omnesis-CSRF\"", "connection.token"] {
                        XCTAssertTrue(text.contains(credential), "The owner-session transport must retain \(credential)")
                    }
                } else {
                    XCTAssertTrue(
                        text.contains("forHTTPHeaderField: \"Authorization\""),
                        "\(file.lastPathComponent) builds a request without credentials; use DesktopAPI.authorizedRequest"
                    )
                }
            }
        }
    }
}
