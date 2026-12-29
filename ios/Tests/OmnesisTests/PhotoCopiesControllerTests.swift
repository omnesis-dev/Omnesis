// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

@available(iOS 17.0, macOS 14.0, *)
@MainActor
final class PhotoCopiesControllerTests: XCTestCase {
    private let directory = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("omnesis-photo-copies-\(UUID().uuidString)")
    private let gateway = FakePhotoCopyGateway()
    private let settings = PhotosSettings(defaults: DictionaryDefaults())
    private let library = FakePhotoCopyLibrary([
        .copyFixture("a", created: Date(timeIntervalSince1970: 1_780_000_000)),
        .copyFixture("b", created: Date(timeIntervalSince1970: 1_770_000_000)),
    ])

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: directory)
        try await super.tearDown()
    }

    private func controller(network: PhotoCopyNetwork = .unmetered, gatewayWantsCopies: Bool = true) -> PhotoCopiesController {
        let controller = PhotoCopiesController(
            settings: settings,
            store: PhotoCopyStore(directory: directory),
            fixedNetwork: network,
            makeLibrary: { [library] in library },
            pairedGateway: { [gateway] in gateway }
        )
        controller.follow(gatewayWantsCopies: gatewayWantsCopies)
        return controller
    }

    private func start(_ controller: PhotoCopiesController) async throws {
        let index = AnalyzedAssetStore(directory: directory)
        for asset in library.assets {
            await index.record(localIdentifier: asset.localIdentifier, richlyAnalyzed: true, epoch: 0)
        }
        try await index.flush()
        controller.start(.init(scope: .init(deviceId: "phone-1", accessEpoch: 0), gateway: gateway, assetIndex: index))
    }

    func testOffByDefaultAndNothingIsSent() async throws {
        let controller = controller()
        XCTAssertFalse(controller.isOn)
        try await start(controller)
        await controller.resumeAndWait()
        XCTAssertTrue(gateway.uploads.isEmpty)
        XCTAssertTrue(library.renders.isEmpty)
    }

    /// The owner's setting outlives the gateway's feature, and neither sends alone.
    func testCopiesAreSentOnlyWhileTheGatewayHasTheFeature() async throws {
        settings.copiesEnabled = true
        let controller = controller(gatewayWantsCopies: false)
        try await start(controller)
        await controller.resumeAndWait()
        XCTAssertTrue(gateway.uploads.isEmpty)
        XCTAssertTrue(library.renders.isEmpty)

        controller.follow(gatewayWantsCopies: true)
        await controller.resumeAndWait()
        XCTAssertEqual(gateway.uploads.count, 2, "the feature takes effect without a restart")

        controller.follow(gatewayWantsCopies: false)
        await controller.resumeAndWait()
        XCTAssertNil(controller.tally)
        XCTAssertTrue(controller.isOn)
        XCTAssertTrue(settings.copiesEnabled)
        XCTAssertTrue(gateway.deletions.isEmpty)

        controller.follow(gatewayWantsCopies: true)
        await controller.resumeAndWait()
        XCTAssertEqual(gateway.uploads.count, 2, "copies the gateway still has are not sent twice")
    }

    func testADeletionStillOwedIsDeliveredWithoutTheFeature() async throws {
        settings.copiesDeletionPending = true
        let controller = controller(gatewayWantsCopies: false)
        controller.resume()
        for _ in 0 ..< 200 where controller.isDeletionPending {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(gateway.deletions, ["photos:local"])
        XCTAssertFalse(settings.copiesDeletionPending)
    }

    func testTurningOnSendsWhatIsAlreadySynced() async throws {
        let controller = controller()
        try await start(controller)
        await controller.turnOn()
        await controller.resumeAndWait()
        XCTAssertTrue(settings.copiesEnabled)
        XCTAssertEqual(gateway.uploads.map(\.id), ["ext-a", "ext-b"])
        XCTAssertEqual(controller.tally, PhotoCopyTally(sent: 2))
    }

    func testKeepingTheCopiesOnlyStopsSending() async throws {
        let controller = controller()
        try await start(controller)
        await controller.turnOn()
        await controller.resumeAndWait()
        await controller.turnOff(deleteCopies: false)
        XCTAssertFalse(settings.copiesEnabled)
        XCTAssertTrue(gateway.deletions.isEmpty)
        await controller.turnOn()
        await controller.resumeAndWait()
        XCTAssertEqual(gateway.uploads.count, 2, "copies the gateway still has are not sent twice")
    }

    func testDeletingTheCopiesForgetsThemSoTurningOnSendsThemAgain() async throws {
        let controller = controller()
        try await start(controller)
        await controller.turnOn()
        await controller.resumeAndWait()
        await controller.turnOff(deleteCopies: true)
        XCTAssertEqual(gateway.deletions, ["photos:local"])
        XCTAssertFalse(controller.isDeletionPending)
        await controller.turnOn()
        await controller.resumeAndWait()
        XCTAssertEqual(gateway.uploads.count, 4)
    }

    func testKeptCopiesCanBeDeletedWhileOffAndAfterPhotosIsTurnedOff() async throws {
        let first = controller()
        XCTAssertFalse(first.mayHaveCopies)
        try await start(first)
        await first.turnOn()
        await first.resumeAndWait()
        await first.turnOff(deleteCopies: false)
        settings.disable()
        first.stop()

        let second = controller()
        XCTAssertFalse(second.isOn)
        XCTAssertTrue(second.mayHaveCopies)
        await second.turnOff(deleteCopies: true)
        XCTAssertEqual(gateway.deletions, ["photos:local"])
        XCTAssertFalse(second.mayHaveCopies)
        XCTAssertFalse(settings.copiesMayExist)
    }

    func testACopyOnItsWayLandsBeforeTheDeletion() async throws {
        let controller = controller()
        let order = Order()
        gateway.beforeAnswer = { [gateway] _ in
            await order.arrived()
            try? await Task.sleep(for: .milliseconds(100))
            await order.note(deletions: gateway.deletions.count)
        }
        try await start(controller)
        await controller.turnOn()
        await order.waitForArrival()
        await controller.turnOff(deleteCopies: true)
        let deletionsSeen = await order.deletions
        XCTAssertEqual(deletionsSeen, [0])
        XCTAssertEqual(gateway.uploads.count, 1)
        XCTAssertEqual(gateway.deletions.count, 1)
    }

    func testADeletionTheGatewayCouldNotTakeIsKeptAndRetried() async throws {
        gateway.deletionError = URLError(.notConnectedToInternet)
        let first = controller()
        try await start(first)
        await first.turnOff(deleteCopies: true)
        XCTAssertTrue(first.isDeletionPending)
        XCTAssertFalse(settings.copiesEnabled)

        gateway.deletionError = nil
        let second = controller()
        XCTAssertTrue(second.isDeletionPending)
        second.resume()
        for _ in 0 ..< 200 where second.isDeletionPending {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertFalse(second.isDeletionPending)
        XCTAssertFalse(settings.copiesDeletionPending)
        XCTAssertEqual(gateway.deletions, ["photos:local"])
    }

    func testAGatewayWithoutTheSourceHasNothingToDelete() async {
        gateway.deletionError = GatewayClient.Error.notFound
        let controller = controller()
        await controller.turnOff(deleteCopies: true)
        XCTAssertFalse(controller.isDeletionPending)
    }

    func testAPauseIsShownAndTurningOnAsksAgain() async throws {
        gateway.answers = ["ext-a": .notKept]
        let controller = controller()
        try await start(controller)
        await controller.turnOn()
        await controller.resumeAndWait()
        XCTAssertEqual(controller.hold?.reason, .notKept)
        gateway.answers = [:]
        await controller.turnOn()
        await controller.resumeAndWait()
        XCTAssertNil(controller.hold)
        XCTAssertEqual(controller.tally?.sent, 2)
    }

    func testAPauseIsNoLongerShownOnceCopiesGoThroughAgain() async throws {
        gateway.answers = ["ext-a": .outOfSpace(retryAfter: 1)]
        let controller = controller()
        try await start(controller)
        await controller.turnOn()
        await controller.resumeAndWait()
        XCTAssertEqual(controller.hold?.reason, .outOfSpace)

        gateway.answers = [:]
        let seen = SeenHolds()
        gateway.beforeAnswer = { [weak controller] id in
            await seen.add(id, controller?.hold?.reason)
        }
        try await Task.sleep(for: .seconds(1.1))
        await controller.resumeAndWait()
        let holds = await seen.holds
        XCTAssertEqual(holds["ext-a"], .some(.outOfSpace), "nothing has gone through yet")
        XCTAssertEqual(holds["ext-b"], .some(nil), "one copy has, and the run goes on")
        XCTAssertNil(controller.hold)
    }

    func testABackgroundRunCutShortLeavesSendingAbleToContinue() async throws {
        let controller = controller()
        settings.copiesEnabled = true
        let order = Order()
        gateway.beforeAnswer = { _ in
            await order.arrived()
            try? await Task.sleep(for: .milliseconds(50))
        }
        try await start(controller)
        let background = Task { await controller.resumeAndWait() }
        await order.waitForArrival()
        background.cancel()
        await background.value
        await controller.resumeAndWait()
        XCTAssertEqual(Set(gateway.uploads.map(\.id)), ["ext-a", "ext-b"])
        XCTAssertEqual(controller.tally?.sent, 2)
    }

    func testTurningPhotosOffTakesBackTheConsent() {
        settings.copiesEnabled = true
        settings.copiesDeletionPending = true
        settings.disable()
        XCTAssertFalse(settings.copiesEnabled)
        XCTAssertTrue(settings.copiesDeletionPending, "a deletion the owner asked for is still owed")
        settings.reset()
        XCTAssertFalse(settings.copiesDeletionPending)
    }

    private actor Order {
        private var hasArrived = false
        private(set) var deletions: [Int] = []

        func arrived() {
            hasArrived = true
        }

        func note(deletions count: Int) {
            deletions.append(count)
        }

        func waitForArrival() async {
            while !hasArrived {
                try? await Task.sleep(for: .milliseconds(5))
            }
        }
    }
}

/// What the page would have said of the wait as each copy was on its way.
private actor SeenHolds {
    private(set) var holds: [String: PhotoCopyHold.Reason?] = [:]

    func add(_ id: String, _ reason: PhotoCopyHold.Reason?) {
        holds.updateValue(reason, forKey: id)
    }
}
