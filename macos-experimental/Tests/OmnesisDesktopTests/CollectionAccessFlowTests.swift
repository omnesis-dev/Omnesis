// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class CollectionAccessFlowTests: XCTestCase {
    private func api() throws -> DesktopAPI {
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"http://localhost","token":"fixture-token","collectorDeviceId":"fixture-device"}"#.utf8)
        )
        return try DesktopAPI(connection: connection)
    }

    private let target = DesktopAccessTarget(
        descriptorId: "invented",
        deviceId: "fixture-device",
        sourceId: "fictional-source",
        accountId: "Fictional notebook",
        params: [:]
    )
    private func evidence(
        _ status: String,
        digest: String = String(repeating: "a", count: 64),
        date: String = "2030-01-01T12:00:00Z",
        publicationGuard: String? = nil,
        deviceId: String = "fixture-device",
        category: String = "privacy-security"
    ) throws
        -> DesktopPermissionObservation {
        try JSONDecoder().decode(DesktopPermissionObservation.self, from: JSONSerialization.data(withJSONObject: [
            "deviceId": deviceId, "descriptorId": "invented", "sourceId": "fictional-source", "scopeDigest": digest,
            "checkedAt": date, "status": status, "target": "unverified",
            "publicationGuard": publicationGuard as Any? ?? NSNull(),
            "requirements": [[
                "id": "chosen-information",
                "kind": "protected-files",
                "summary": "Read the chosen information",
                "scope": "Only the selected notebook",
                "blocking": true,
                "actions": [
                    ["kind": "open-system-settings", "category": category],
                    ["kind": "retry-access"],
                    ["kind": "restart-collector"],
                ],
            ]],
        ]))
    }

    private func wait(_ condition: () -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < end {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw URLError(.timedOut)
    }

    func testConcurrentChecksCoalesceAndCancelledOldSuccessCannotClearNewDenial() async throws {
        var continuations: [CheckedContinuation<DesktopPermissionObservation, Error>] = []
        let flow = DesktopCollectionAccessFlow { _, _ in try await withCheckedThrowingContinuation { continuations.append($0) } }
        defer { for continuation in continuations {
            continuation.resume(throwing: CancellationError())
        }
        flow.cancel()
        }
        let api = try api()
        flow.configure(target, api: api)
        let first = Task { await flow.check(api: api) }
        try await wait { continuations.count == 1 }
        var duplicateCompleted = false
        var duplicateEntered = false
        let duplicate = Task { duplicateEntered = true
            await flow.check(api: api)
            duplicateCompleted = true
        }
        try await wait { duplicateEntered }
        XCTAssertFalse(duplicateCompleted, "A joined check must await the applied result")
        XCTAssertEqual(continuations.count, 1)
        let replacement = DesktopAccessTarget(
            descriptorId: target.descriptorId,
            deviceId: target.deviceId,
            sourceId: target.sourceId,
            accountId: "Another fictional notebook",
            params: [:]
        )
        flow.configure(replacement, api: api)
        let second = Task { await flow.check(api: api) }
        try await wait { continuations.count == 2 }
        try continuations.removeLast().resume(returning: evidence("denied"))
        await second.value
        try continuations.removeFirst().resume(returning: evidence("readable"))
        await first.value
        await duplicate.value
        XCTAssertEqual(flow.state, .denied)
        XCTAssertTrue(flow.unresolvedDenial)
        XCTAssertFalse(flow.allowsCollection)
    }

    func testJoinedCheckReturnsOnlyAfterFreshAllowedEvidenceWasApplied() async throws {
        var pending: CheckedContinuation<DesktopPermissionObservation, Error>?
        let flow = DesktopCollectionAccessFlow { _, _ in try await withCheckedThrowingContinuation { pending = $0 } }
        let api = try api()
        flow.configure(target, api: api)
        let first = Task { await flow.check(api: api) }
        defer {
            first.cancel()
            if let remaining = pending { pending = nil
                remaining.resume(throwing: CancellationError())
            }
        }
        try await wait { pending != nil }
        var joinedEntered = false
        let joined = Task { joinedEntered = true
            await flow.check(api: api)
            return flow.allowsCollection
        }
        try await wait { joinedEntered }
        let allowed = try evidence("readable")
        let reply = try XCTUnwrap(pending)
        pending = nil
        reply.resume(returning: allowed)
        let applied = await joined.value
        await first.value
        XCTAssertTrue(applied, "A source gate joining foreground verification must observe its applied result")
    }

    func testImmediateSecondForegroundCheckCanObserveARealPermissionChange() async throws {
        var next = try evidence("readable")
        let flow = DesktopCollectionAccessFlow { _, _ in next }
        let api = try api()
        flow.configure(target, api: api)
        await flow.foreground(api: api)
        XCTAssertTrue(flow.allowsCollection)
        next = try evidence("denied", date: "2030-01-01T12:01:00Z")
        await flow.foreground(api: api)
        XCTAssertEqual(flow.state, .denied)
        XCTAssertFalse(flow.allowsCollection)
    }

    func testPriorDenialCannotBeClearedByUnavailableOrSettingsNavigation() async throws {
        var next = try evidence("denied")
        let flow = DesktopCollectionAccessFlow { _, _ in next }
        let api = try api()
        flow.configure(target, api: api)
        await flow.check(api: api)
        flow.navigationMessage = "Settings opened"
        XCTAssertFalse(flow.allowsCollection)
        next = try evidence("unavailable")
        await flow.check(api: api)
        XCTAssertTrue(flow.unresolvedDenial)
        XCTAssertFalse(flow.allowsCollection)
        next = try evidence("readable", date: "2030-01-01T12:02:00Z")
        await flow.check(api: api)
        XCTAssertFalse(flow.unresolvedDenial)
        XCTAssertTrue(flow.allowsCollection)
    }

    func testChangedSourceContextDropsPositiveEvidenceWhileKeepingAnUnresolvedDenial() async throws {
        var next = try evidence("readable")
        let flow = DesktopCollectionAccessFlow { _, _ in next }
        let api = try api()
        flow.configure(target, api: api)
        await flow.check(api: api)
        XCTAssertTrue(flow.allowsCollection)
        flow.invalidateEvidenceKeepingDenial()
        XCTAssertFalse(flow.allowsCollection, "An actual configuration change cannot retain an earlier scope approval")
        XCTAssertNil(flow.observation)
        next = try evidence("denied")
        await flow.check(api: api)
        XCTAssertTrue(flow.unresolvedDenial)
        flow.invalidateEvidenceKeepingDenial()
        XCTAssertTrue(flow.unresolvedDenial, "A monitoring restart must not erase known negative evidence")
        XCTAssertFalse(flow.allowsCollection)
    }

    func testRecoveryOnlyRequestsAfterGrantAndRequiresExplicitRetryOnFailure() async throws {
        let api = try api()
        var status = "readable"
        let flow = DesktopCollectionAccessFlow { _, _ in try self.evidence(status) }
        flow.configure(target, api: api)
        await flow.check(api: api)
        await flow.requestRecovery(api: api) { _ in XCTFail("Viewing access must leave a healthy source alone") }
        status = "denied"
        await flow.check(api: api)
        await flow.requestRecovery(api: api) { _ in XCTFail("A denial cannot authorize a sync") }
        status = "readable"
        await flow.check(api: api)
        let other = try self.api()
        await flow.requestRecovery(api: other) { _ in XCTFail("A different library cannot resume this source") }
        await flow.requestRecovery(api: api) { selected in
            XCTAssertEqual(selected, self.target)
            throw URLError(.timedOut)
        }
        XCTAssertEqual(flow.recovery, .failed)
        await flow.check(api: api)
        await flow.requestRecovery(api: api) { _ in XCTFail("A periodic recheck must not retry a failed request") }
        var requests = 0
        await flow.requestRecovery(api: api, retry: true) { _ in
            requests += 1
            await flow.requestRecovery(api: api, retry: true) { _ in XCTFail("Overlapping retry") }
        }
        XCTAssertEqual(requests, 1)
        XCTAssertEqual(flow.recovery, .idle)
        await flow.requestRecovery(api: api) { _ in XCTFail("Already requested") }
    }

    func testLateRecoveryCannotReplaceANewDenial() async throws {
        let api = try api()
        var status = "denied"
        let flow = DesktopCollectionAccessFlow { _, _ in try self.evidence(status) }
        flow.configure(target, api: api)
        await flow.check(api: api)
        status = "readable"
        await flow.check(api: api)
        await flow.requestRecovery(api: api) { _ in
            status = "denied"
            await flow.check(api: api)
            throw URLError(.timedOut)
        }
        XCTAssertEqual(flow.recovery, .waiting)
        XCTAssertEqual(flow.shownState, .denied)
    }

    func testRepairCannotSyncThroughAnUnrelatedRemainingMember() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let context = DesktopAPIContext(api: library.api, id: 1)
        do {
            try await context.mutateSourceCollection("messages:local", sync: true, repairDeviceId: "former-member")
            XCTFail("The removed member should not be able to start a sync")
        } catch DesktopAPIError.message(let message) {
            XCTAssertEqual(message, "This computer no longer collects this source.")
        }
    }

    func testAccessPageReportsOnlyWhatWasVerifiedAndOffersFailedSyncRetry() async throws {
        let library = try SourceRenderFixtures.library(permission: "readable")
        defer { library.close() }
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = library.api
        await store.refresh(reportFailure: false)
        let selected = DesktopAccessTarget(
            descriptorId: "messages", deviceId: "local", sourceId: "messages:local", accountId: "local", params: [:]
        )
        store.accessFocus = selected
        store.collectionAccess.configure(targets: [selected], api: library.api, context: store.permissionContext)
        let flow = try XCTUnwrap(store.collectionAccess.flows[selected.id])
        await flow.check(api: library.api)
        XCTAssertTrue(flow.allowsCollection)
        for failed in [false, true] {
            if failed {
                let host = try XCTUnwrap(library.api.connection.url.host)
                let denied = SourceRenderFixtures.permission("denied")
                let readable = SourceRenderFixtures.permission("readable")
                SourceRenderLibrary.register(host) { _ in denied }
                await flow.check(api: library.api)
                SourceRenderLibrary.register(host) { _ in readable }
                await flow.check(api: library.api)
                await flow.requestRecovery(api: library.api) { _ in throw URLError(.timedOut) }
                XCTAssertEqual(flow.recovery, .failed)
            }
            try await DesktopSnapshotRenderer.render(
                NavigationStack { DesktopAccessCoach() }.environment(store),
                name: failed ? "access-failed-sync" : "access-verified",
                size: CGSize(width: 1000, height: 520)
            ) { hosting in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis can read Messages", in: hosting))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("collecting again", in: hosting))
                XCTAssertEqual(try DesktopAccessibilityDriver.contains("Retry sync", in: hosting), failed)
            }
        }
    }

    func testFreshScopedLossInvalidatesApprovalButOldLossCannotOverrideFreshRegrant() async throws {
        let readable = try evidence("readable")
        let flow = DesktopCollectionAccessFlow { _, _ in readable }
        let api = try api()
        flow.configure(target, api: api)
        await flow.check(api: api)
        flow.observeDenial(scopeDigest: readable.scopeDigest, checkedAt: "2030-01-01T12:01:00Z")
        XCTAssertEqual(flow.state, .denied)
        XCTAssertFalse(flow.allowsCollection)
        let refreshed = DesktopCollectionAccessFlow { _, _ in try self.evidence("readable", date: "2030-01-01T12:02:00Z") }
        refreshed.configure(target, api: api)
        await refreshed.check(api: api)
        refreshed.observeDenial(scopeDigest: readable.scopeDigest, checkedAt: "2030-01-01T12:01:00Z")
        XCTAssertTrue(refreshed.allowsCollection)
        XCTAssertTrue(refreshed.memberAccessProblem, "A root-level check cannot clear a known nested collection failure")
        refreshed.observeSuccessfulCollection()
        XCTAssertFalse(refreshed.memberAccessProblem, "Only the affected member’s successful collection clears its retained problem")
    }

    func testMetadataRefreshRetainsKnownMemberFailureUntilSuccessfulCollection() throws {
        let api = try api()
        let registry = DesktopCollectionAccessRegistry()
        registry.configure(targets: [target], api: api, context: "first-roster")
        let original = try XCTUnwrap(registry.flows[target.id])
        original.observeDenial(scopeDigest: String(repeating: "a", count: 64), checkedAt: "2030-01-01T12:01:00Z")
        registry.configure(targets: [target], api: api, context: "refreshed-roster")
        XCTAssertTrue(registry.flows[target.id] === original)
        XCTAssertTrue(original.memberAccessProblem)
        XCTAssertFalse(registry.ready)
        original.observeSuccessfulCollection()
        XCTAssertFalse(original.memberAccessProblem)
        try registry.configure(targets: [target], api: self.api(), context: "different-library")
        XCTAssertFalse(registry.flows[target.id] === original)
    }

    /// A real registry, connection and descriptor response with all traffic confined to the fixture.
    private func localAccess(_ api: DesktopAPI) async throws -> (DesktopStore, DesktopCollectionAccessFlow) {
        let store = DesktopStore(startRuntime: false, nativeOwnerVerified: true)
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": api.connection.url.absoluteString, "token": api.connection.token,
            "deviceId": "fixture-app", "collectorDeviceId": "local",
        ]))
        XCTAssertTrue(api.completeRegistration(connection))
        store.state = DesktopState(
            phase: .ready, mode: "home", connection: connection, encrypted: true, installationId: "desktop-0000000000000001"
        )
        store.api = api
        await store.refresh()
        let targets = store.requiredAccessTargets
        store.collectionAccess.configure(targets: targets, api: api, context: store.permissionContext)
        let chosen = try XCTUnwrap(targets.first { $0.sourceId == "messages:local" })
        let flow = try XCTUnwrap(store.collectionAccess.flows[chosen.id])
        return (store, flow)
    }

    func testFullDiskSettingsVisitSurvivesOneLaunchAndRequiresAnotherProbe() async throws {
        let suite = "access-tests-\(UUID())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let initial = try SourceRenderFixtures.library()
        defer { initial.close() }
        let (first, original) = try await localAccess(initial.api)
        let visit = DesktopAccessSettingsVisit(defaults: defaults)
        _ = visit.opened(store: first, fullDiskTarget: original.target)

        let next = try SourceRenderFixtures.library()
        defer { next.close() }
        let (store, flow) = try await localAccess(next.api)
        let resumed = DesktopAccessSettingsVisit(defaults: defaults)
        var restarts = 0
        func recover(_ visit: DesktopAccessSettingsVisit) async {
            await visit.recover(store: store, api: next.api, flow: flow) {
                restarts += 1
                XCTAssertFalse(flow.allowsCollection)
                return .object([
                    "kind": .string("desktopCollectorRestart"), "status": .string("ready"),
                    "deviceId": .string("local"), "permissionRecheckRequired": .bool(true),
                ])
            }
        }
        await recover(resumed)
        XCTAssertEqual(restarts, 0, "Wait for a new probe of this source")
        await flow.check(api: next.api)
        XCTAssertEqual(flow.state, .denied)
        await recover(resumed)
        XCTAssertEqual(restarts, 1)
        XCTAssertEqual(flow.state, .denied, "Restarting collection must check again, never assume a grant")
        await recover(resumed)
        await recover(DesktopAccessSettingsVisit(defaults: defaults))
        XCTAssertEqual(restarts, 1, "Neither the next check nor another app launch can restart again")
    }

    func testUnavailableAtStartupWaitsAndAFailedRestartIsNotRepeated() async throws {
        let suite = "access-tests-\(UUID())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let library = try SourceRenderFixtures.library(permission: "unavailable")
        defer { library.close() }
        let (store, flow) = try await localAccess(library.api)
        _ = DesktopAccessSettingsVisit(defaults: defaults).opened(store: store, fullDiskTarget: flow.target)
        let resumed = DesktopAccessSettingsVisit(defaults: defaults)
        var restarts = 0
        func recover() async {
            await resumed.recover(store: store, api: library.api, flow: flow) {
                restarts += 1
                throw CancellationError()
            }
        }
        await flow.check(api: library.api)
        XCTAssertTrue(flow.waitingForStartup)
        await recover()
        XCTAssertEqual(restarts, 0)
        // A real denial ends the startup grace period. Wait for a fresh answer to the probe.
        flow.observeDenial(scopeDigest: String(repeating: "b", count: 64), checkedAt: "2030-01-01T12:00:00Z")
        await recover()
        XCTAssertEqual(restarts, 0)
        await flow.check(api: library.api)
        XCTAssertEqual(flow.state, .unavailable)
        await recover()
        await recover()
        XCTAssertEqual(restarts, 1)
        XCTAssertFalse(flow.allowsCollection)
    }

    func testSettingsVisitIsLocalBoundedAndConsumedByAnOrdinaryReturn() async throws {
        let suite = "access-tests-\(UUID())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let (store, flow) = try await localAccess(library.api)
        await flow.check(api: library.api)
        let now = Date()
        let visit = DesktopAccessSettingsVisit(defaults: defaults)
        func assertNoRestart() async {
            let resumed = DesktopAccessSettingsVisit(defaults: defaults)
            await resumed.recover(store: store, api: library.api, flow: flow, now: now) {
                XCTFail("Unexpected restart")
                throw CancellationError()
            }
        }
        await assertNoRestart()
        let id = visit.opened(store: store, fullDiskTarget: flow.target)
        XCTAssertTrue(visit.returned(id))
        XCTAssertFalse(visit.returned(id))
        await assertNoRestart()
        _ = visit.opened(store: store, fullDiskTarget: flow.target, now: now.addingTimeInterval(-601))
        await assertNoRestart()
        _ = visit.opened(store: store, fullDiskTarget: target, now: now)
        await assertNoRestart()
        _ = visit.opened(store: store, fullDiskTarget: flow.target, now: now)
        store.state = DesktopState(
            phase: .ready, mode: "home", connection: library.api.connection, encrypted: true, installationId: "desktop-0000000000000002"
        )
        await assertNoRestart()
    }

    func testAReadableSourceAfterLaunchConsumesTheVisitWithoutRestarting() async throws {
        let suite = "access-tests-\(UUID())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let library = try SourceRenderFixtures.library(permission: "readable")
        defer { library.close() }
        let (store, flow) = try await localAccess(library.api)
        _ = DesktopAccessSettingsVisit(defaults: defaults).opened(store: store, fullDiskTarget: flow.target)
        let resumed = DesktopAccessSettingsVisit(defaults: defaults)
        await flow.check(api: library.api)
        XCTAssertTrue(flow.allowsCollection)
        await resumed.recover(store: store, api: library.api, flow: flow) {
            XCTFail("A readable source needs no restart")
            throw CancellationError()
        }
    }

    func testRestartAcknowledgementAlwaysNeedsFreshCollectorEvidence() async throws {
        var probes = 0
        let flow = DesktopCollectionAccessFlow { _, _ in probes += 1
            return try self.evidence("denied")
        }
        let api = try api()
        flow.configure(target, api: api)
        await flow.restartCollector(api: api) {
            .object([
                "kind": .string("desktopCollectorRestart"),
                "status": .string("ready"),
                "deviceId": .string("fixture-device"),
                "permissionRecheckRequired": .bool(true),
            ])
        }
        XCTAssertEqual(probes, 1)
        XCTAssertEqual(flow.state, .denied)
        XCTAssertFalse(flow.allowsCollection)
    }

    func testDeniedAccessOffersOneSettingsActionHereAndNoneForAnotherComputer() async throws {
        let api = try api()
        let store = DesktopStore(startRuntime: false)
        store.api = api
        defer { store.api = nil }
        for local in [true, false] {
            let computer = local ? "This Mac" : "Example Linux computer"
            let selected = DesktopAccessTarget(
                descriptorId: target.descriptorId,
                deviceId: local ? target.deviceId : "fixture-remote-device",
                sourceId: target.sourceId,
                accountId: target.accountId,
                params: [:]
            )
            let observation = try evidence("denied", deviceId: selected.deviceId)
            let flow = DesktopCollectionAccessFlow { _, _ in observation }
            flow.configure(selected, api: api)
            await flow.check(api: api)
            var navigations: [DesktopPermissionSettings.Category] = []
            var appearances = 0
            defer { flow.cancel() }
            try await DesktopSnapshotRenderer.render(
                DesktopCollectionAccessCard(
                    flow: flow, requirements: observation.requirements, sourceName: "Fictional source", computer: computer, local: local,
                    navigate: { navigations.append($0)
                        return .requestedCategoryOpened
                    }
                ).environment(store).padding(24),
                name: local ? "access-copy-local-denied-component" : "access-copy-remote-denied-component",
                size: CGSize(width: 700, height: 260)
            ) { hosting in
                appearances += 1
                let elements = try DesktopAccessibilityDriver.elements(in: hosting)
                // The window's own title-bar buttons carry no identifier; every control the card offers does.
                let buttons = elements.filter { $0.accessibilityRole() == .button && !($0.accessibilityIdentifier() ?? "").isEmpty }
                if local {
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis needs your permission to read Fictional source", in: hosting))
                    XCTAssertEqual(buttons.map { $0.accessibilityIdentifier() }, ["collection-access-settings"], "One action, nothing else")
                    try DesktopAccessibilityDriver.press("collection-access-settings", in: hosting)
                    XCTAssertEqual(navigations.last, .privacySecurity)
                } else {
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains(
                        "Allow Omnesis to read Fictional source on Example Linux computer", in: hosting
                    ))
                    XCTAssertTrue(buttons.isEmpty, "Settings on this Mac can’t grant access on another computer")
                }
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Waiting for access", in: hosting))
                for gone in ["Check access", "Restart collection", "Continue", "Open advanced setup", "Check again"] {
                    XCTAssertFalse(buttons.contains { ($0.accessibilityTextValue() ?? $0.accessibilityLabel() ?? "").hasPrefix(gone) })
                }
                XCTAssertEqual(flow.state, .denied, "Opening Settings is navigation, never a grant")
                XCTAssertTrue(store.sources.isEmpty)
            }
            XCTAssertEqual(appearances, 2)
            XCTAssertEqual(navigations.count, local ? 2 : 0)
        }
    }

    func testStartupRetriesDoNotGrantAccessOrHideADenial() async throws {
        let api = try api()
        var result = try evidence("unavailable")
        let flow = DesktopCollectionAccessFlow { _, _ in result }
        flow.configure(target, api: api, startupWindow: DesktopCollectionAccessFlow.startupWindow)
        await flow.check(api: api)
        XCTAssertEqual(flow.state, .unavailable)
        XCTAssertEqual(flow.shownState, .checking)
        XCTAssertFalse(flow.allowsCollection)
        result = try evidence("denied")
        await flow.check(api: api)
        XCTAssertEqual(flow.shownState, .denied)
        result = try evidence("readable")
        await flow.check(api: api)
        XCTAssertTrue(flow.allowsCollection)
        result = try evidence("unavailable")
        await flow.check(api: api)
        XCTAssertEqual(flow.shownState, .unavailable)
        XCTAssertFalse(flow.allowsCollection)
    }

    func testUnavailableCheckSurfacesAfterStartupWindow() async throws {
        let api = try api()
        let flow = DesktopCollectionAccessFlow { _, _ in throw URLError(.timedOut) }
        flow.configure(target, api: api, startupWindow: .nanoseconds(1))
        await flow.check(api: api)
        XCTAssertEqual(flow.shownState, .unavailable)
        XCTAssertFalse(flow.waitingForStartup)
    }

    func testUnavailableCheckOffersDeclaredSettingsOnlyOnThisMac() async throws {
        let api = try api()
        let store = DesktopStore(startRuntime: false)
        store.api = api
        defer { store.api = nil }
        let descriptor = try evidence("unavailable", category: "full-disk-access")
        for local in [true, false] {
            let flow = DesktopCollectionAccessFlow { _, _ in throw URLError(.timedOut) }
            flow.configure(target, api: api)
            defer { flow.cancel() }
            await flow.check(api: api)
            var navigations: [DesktopPermissionSettings.Category] = []
            try await DesktopSnapshotRenderer.render(
                DesktopCollectionAccessCard(
                    flow: flow, requirements: descriptor.requirements, sourceName: "Fictional source",
                    computer: local ? "This Mac" : "Example computer", local: local,
                    navigate: { navigations.append($0)
                        return .requestedCategoryOpened
                    }
                ).environment(store).padding(24),
                name: local ? "access-local-unavailable-component" : "access-remote-unavailable-component",
                size: CGSize(width: 700, height: 260)
            ) { hosting in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Can’t check access to Fictional source", in: hosting))
                let elements = try DesktopAccessibilityDriver.elements(in: hosting)
                XCTAssertEqual(elements.contains { $0.accessibilityIdentifier() == "collection-access-settings" }, local)
                if local {
                    try DesktopAccessibilityDriver.press("collection-access-settings", in: hosting)
                    XCTAssertEqual(navigations.last, .fullDiskAccess)
                }
                XCTAssertEqual(flow.state, .unavailable)
                XCTAssertFalse(flow.allowsCollection)
            }
            XCTAssertEqual(navigations.count, local ? 2 : 0)
        }
    }

    func testTrialControlRequiresActualRecognizedCollectorPublicationGuard() async throws {
        let api = try api()
        let store = DesktopStore(startRuntime: false)
        store.api = api
        for guardValue in [nil, "future-v2", "managed-v1"] as [String?] {
            let observation = try evidence("unavailable", publicationGuard: guardValue)
            let flow = DesktopCollectionAccessFlow { _, _ in observation }
            flow.configure(target, api: api)
            await flow.check(api: api)
            let hosting = NSHostingView(rootView: DesktopCollectionAccessCard(
                flow: flow, requirements: observation.requirements, computer: "Example Mac", local: true,
                continueUnverified: {}
            ).environment(store).omnesisTheme())
            hosting.frame = NSRect(x: 0, y: 0, width: 700, height: 600)
            let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = hosting
            window.makeKeyAndOrderFront(nil)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            let end = ContinuousClock.now + .seconds(2)
            while hosting.accessibilityChildren()?.isEmpty != false, ContinuousClock.now < end {
                hosting.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(10))
            }
            let controls = try DesktopAccessibilityDriver.elements(in: hosting)
            XCTAssertEqual(controls.contains { $0.accessibilityIdentifier() == "collection-access-try" }, guardValue == "managed-v1")
            flow.cancel()
            window.close()
        }
    }

    func testGuardWithoutActualBlockingRequirementsCannotAuthorizeATrial() async throws {
        let api = try api()
        for requirements in [
            "null",
            "[]",
            #"[{"id":"optional","kind":"selected-folder","summary":"Optional files","scope":"Selected root","blocking":false,"actions":[]}]"#,
        ] {
            let observation = try JSONDecoder().decode(DesktopPermissionObservation.self, from: Data(
                #"{"deviceId":"fixture-device","descriptorId":"invented","sourceId":"fictional-source","scopeDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","checkedAt":"2030-01-01T12:00:00Z","status":"unavailable","target":"unverified","publicationGuard":"managed-v1","requirements":\#(requirements)}"#
                    .utf8
            ))
            let flow = DesktopCollectionAccessFlow { _, _ in observation }
            flow.configure(target, api: api)
            await flow.check(api: api)
            XCTAssertFalse(flow.hasManagedPublicationGuard)
            XCTAssertFalse(flow.allowsCollection)
        }
    }

    func testMountedCardForegroundLossAndFreshRegrantPreserveTheDraftAndNeverGrantFromSettingsOpened() async throws {
        var next = try evidence("readable")
        var probes = 0
        let flow = DesktopCollectionAccessFlow { _, _ in probes += 1
            return next
        }
        let api = try api()
        flow.configure(target, api: api)
        await flow.check(api: api)
        let store = DesktopStore(startRuntime: false)
        store.api = api
        let descriptor = try JSONDecoder().decode(
            DesktopDescriptor.self,
            from: Data(
                #"{"id":"invented","name":"Fictional source","description":"A chosen notebook","hasAuthFlow":false,"hasDiscover":false,"permissionRequirements":[]}"#
                    .utf8
            )
        )
        let draft = store.sourceDraft(descriptor, api: api)
        draft.params = ["chosenFolder": "/tmp/fictional-notebook"]
        draft.accounts = ["Fictional notebook"]
        let hosting = NSHostingView(rootView: DesktopCollectionAccessCard(
            flow: flow,
            requirements: next.requirements,
            computer: "This Mac",
            local: true,
            navigate: { _ in .requestedCategoryOpened }
        ).environment(store).omnesisTheme())
        hosting.frame = NSRect(x: 0, y: 0, width: 640, height: 580)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { flow.cancel()
            window.close()
        }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        hosting.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        try await wait {
            (try? DesktopAccessibilityDriver.elements(in: hosting).contains {
                $0.accessibilityIdentifier() == "collection-access-granted"
            }) == true
        }
        let initialProbes = probes
        next = try evidence("denied", date: "2030-01-01T12:01:00Z")
        NotificationCenter.default.post(name: NSApplication.didBecomeActiveNotification, object: NSApp)
        do {
            try await wait { flow.state == .denied }
        } catch {
            let evidence = "stage=foreground-loss probes=\(probes) initialProbes=\(initialProbes) state=\(flow.state) sameAPI=\(store.api === api)"
            try evidence.write(
                to: URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots/access-foreground-state.txt"),
                atomically: true,
                encoding: .utf8
            )
            XCTFail(evidence)
            throw error
        }
        XCTAssertGreaterThan(probes, initialProbes, "A mounted return from Settings must check current collector access")
        XCTAssertFalse(flow.allowsCollection)
        try DesktopAccessibilityDriver.press("collection-access-settings", in: hosting)
        XCTAssertEqual(flow.state, .denied, "Opening Settings is navigation, never a grant")
        XCTAssertTrue(store.sourceDraft(descriptor, api: api) === draft)
        XCTAssertEqual(draft.params["chosenFolder"], "/tmp/fictional-notebook")
        XCTAssertEqual(draft.accounts, ["Fictional notebook"])
        next = try evidence("readable", date: "2030-01-01T12:02:00Z")
        NotificationCenter.default.post(name: NSApplication.didBecomeActiveNotification, object: NSApp)
        try await wait { flow.allowsCollection }
        try await wait {
            (try? DesktopAccessibilityDriver.elements(in: hosting).contains {
                $0.accessibilityIdentifier() == "collection-access-granted"
            }) == true
        }
        XCTAssertEqual(store.sources.count, 0, "Checking access must not register, erase or replace indexed sources")
    }

    func testNeededCheckingAndPartialAccessRendersDoNotPromiseSetupCompletion() async throws {
        let api = try api()
        var pending: CheckedContinuation<DesktopPermissionObservation, Error>?
        let checking = DesktopCollectionAccessFlow { _, _ in try await withCheckedThrowingContinuation { pending = $0 } }
        checking.configure(target, api: api)
        try await DesktopSnapshotRenderer.render(
            DesktopCollectionAccessCard(flow: checking, requirements: nil, sourceName: "Fictional source", computer: "This Mac", local: true)
                .environment(DesktopStore.preview()),
            name: "access-needed",
            size: CGSize(width: 700, height: 460)
        )
        let request = Task { await checking.check(api: api) }
        defer { request.cancel()
            if let continuation = pending { continuation.resume(throwing: CancellationError()) }
        }
        try await wait { pending != nil }
        try await DesktopSnapshotRenderer.render(
            DesktopCollectionAccessCard(flow: checking, requirements: nil, sourceName: "Fictional source", computer: "This Mac", local: true)
                .environment(DesktopStore.preview()),
            name: "access-checking",
            size: CGSize(width: 700, height: 460)
        )
        let denied = try evidence("denied")
        let continuation = try XCTUnwrap(pending)
        pending = nil
        continuation.resume(returning: denied)
        await request.value
        let available = DesktopCollectionAccessFlow { _, _ in try self.evidence("readable") }
        available.configure(target, api: api)
        await available.check(api: api)
        try await DesktopSnapshotRenderer.render(ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Text("Some chosen sources need attention").font(.title2)
                DesktopCollectionAccessCard(flow: available, requirements: nil, sourceName: "Fictional source", computer: "This Mac", local: true)
                DesktopCollectionAccessCard(flow: checking, requirements: nil, sourceName: "Fictional source", computer: "This Mac", local: true)
            }.padding(24)
        }.environment(DesktopStore.preview()), name: "access-partial", size: CGSize(width: 740, height: 760))
        XCTAssertTrue(available.allowsCollection)
        XCTAssertFalse(checking.allowsCollection)
    }

    func testPermissionStateRendersAndPartialSourceReadiness() async throws {
        let api = try api()
        for status in ["readable", "denied", "unavailable", "unsupported"] {
            let observation = try evidence(status)
            let flow = DesktopCollectionAccessFlow { _, _ in observation }
            flow.configure(target, api: api)
            await flow.check(api: api)
            try await DesktopSnapshotRenderer.render(
                DesktopCollectionAccessCard(
                    flow: flow,
                    requirements: observation.requirements,
                    sourceName: "Fictional source",
                    computer: status == "unavailable" ? "Fictional library Mac" : "This Mac",
                    local: status != "unavailable"
                ).environment(DesktopStore.preview()).padding(24),
                name: "access-" + status,
                size: CGSize(width: 700, height: 240)
            )
        }
    }
}
