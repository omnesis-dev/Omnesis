// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class PhotoCopyUploaderTests: XCTestCase {
    private var directory: URL!
    private let clock = PhotoCopyClock()
    private let gateway = FakePhotoCopyGateway()
    private let day: TimeInterval = 86400

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("omnesis-photo-copies-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func photo(_ id: String, daysOld: Double, editedDaysAgo: Double? = nil) -> PhotoAssetRef {
        .copyFixture(
            id,
            created: clock.now.addingTimeInterval(-daysOld * day),
            modified: editedDaysAgo.map { clock.now.addingTimeInterval(-$0 * day) }
        )
    }

    /// Record `ids` as photos whose documents the gateway accepted.
    private func index(_ ids: [String], epoch: Int = 0) async throws -> AnalyzedAssetStore {
        let index = AnalyzedAssetStore(directory: directory)
        for id in ids {
            await index.record(localIdentifier: id, richlyAnalyzed: true, epoch: epoch, externalId: "ext-\(id)")
        }
        try await index.flush()
        return index
    }

    private func store() -> PhotoCopyStore {
        PhotoCopyStore(directory: directory, now: { [clock] in clock.now })
    }

    private func uploader(
        _ library: FakePhotoCopyLibrary,
        index: AnalyzedAssetStore,
        store: PhotoCopyStore? = nil,
        network: PhotoCopyNetwork = .unmetered,
        device: String = "phone-1",
        epoch: Int = 0
    )
        -> PhotoCopyUploader {
        PhotoCopyUploader(
            scope: .init(deviceId: device, accessEpoch: epoch),
            library: library,
            gateway: gateway,
            assetIndex: index,
            store: store ?? self.store(),
            network: { network },
            now: { [clock] in clock.now }
        )
    }

    private var sentIds: [String] {
        gateway.uploads.map { $0.id.replacingOccurrences(of: "ext-", with: "") }
    }

    // MARK: - Which photos

    func testSendsOnlyPhotosWhoseDocumentIsOnTheGatewayNewestFirst() async throws {
        let library = FakePhotoCopyLibrary([photo("old", daysOld: 30), photo("new", daysOld: 1), photo("unsent", daysOld: 2)])
        let result = try await uploader(library, index: index(["old", "new"])).runPass()
        XCTAssertEqual(result, .idle)
        XCTAssertEqual(sentIds, ["new", "old"])
    }

    func testAPhotoOutsideTheCurrentAccessIsNeverSent() async throws {
        // Three were synced under full access; Limited access now shows two,
        // and one of those is removed while its picture loads.
        let index = try await index(["kept", "removed", "leaving"])
        let library = FakePhotoCopyLibrary([photo("kept", daysOld: 1), photo("leaving", daysOld: 2)])
        library.hiddenWhileLoading = ["leaving"]
        _ = await uploader(library, index: index).runPass()
        XCTAssertEqual(sentIds, ["kept"])
        XCTAssertFalse(library.renders.contains { $0.id == "removed" })
    }

    func testDocumentsOfAnEarlierAccessEpochDoNotCount() async throws {
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        _ = try await uploader(library, index: index(["a"], epoch: 1), epoch: 2).runPass()
        XCTAssertTrue(sentIds.isEmpty)
    }

    func testAPassIsBoundedAndSaysWhetherMoreIsReady() async throws {
        let ids = (0 ..< 5).map { "p\($0)" }
        let library = FakePhotoCopyLibrary(ids.enumerated().map { photo($1, daysOld: Double($0)) })
        let uploader = try await uploader(library, index: index(ids))
        let first = await uploader.runPass(limit: 2)
        XCTAssertEqual(first, .more)
        XCTAssertEqual(sentIds, ["p0", "p1"])
        let second = await uploader.runPass(limit: 2)
        XCTAssertEqual(second, .more)
        let third = await uploader.runPass(limit: 2)
        XCTAssertEqual(third, .idle)
        XCTAssertEqual(sentIds, ids)
    }

    // MARK: - Continuing

    func testANewLaunchContinuesWhereTheLastOneStopped() async throws {
        let index = try await index(["a", "b", "c"])
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1), photo("b", daysOld: 2), photo("c", daysOld: 3)])
        _ = await uploader(library, index: index, store: store()).runPass(limit: 2)
        _ = await uploader(library, index: index, store: store()).runPass()
        XCTAssertEqual(sentIds, ["a", "b", "c"])
    }

    func testAnEditedPhotoIsSentAgainAndTheRestAreNot() async throws {
        let index = try await index(["a", "b"])
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 3), photo("b", daysOld: 4)])
        _ = await uploader(library, index: index).runPass()
        library.assets = [photo("a", daysOld: 3, editedDaysAgo: 0), photo("b", daysOld: 4)]
        _ = await uploader(library, index: index).runPass()
        XCTAssertEqual(sentIds, ["a", "b", "a"])
    }

    func testAnotherPairingOrAccessEpochStartsAgain() async throws {
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        _ = try await uploader(library, index: index(["a"])).runPass()
        _ = try await uploader(library, index: index(["a"]), device: "phone-2").runPass()
        _ = try await uploader(library, index: index(["a"], epoch: 1), device: "phone-2", epoch: 1).runPass()
        XCTAssertEqual(sentIds, ["a", "a", "a"])
    }

    func testForgettingTheCopiesSendsThemAgain() async throws {
        let index = try await index(["a"])
        let store = store()
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        _ = await uploader(library, index: index, store: store).runPass()
        try await store.forgetAll()
        _ = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(sentIds, ["a", "a"])
    }

    func testACopyOnItsWayWhenTheRecordIsForgottenIsNotRemembered() async throws {
        let index = try await index(["a"])
        let store = store()
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        gateway.beforeAnswer = { _ in try? await store.forgetAll() }
        _ = await uploader(library, index: index, store: store).runPass()
        let after = try await store.open(scope: "phone-1#0")
        XCTAssertTrue(after.records.isEmpty)
    }

    func testAnUnreadableRecordSendsNothing() async throws {
        let index = try await index(["a"])
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        _ = await uploader(library, index: index).runPass()
        let file = directory.appendingPathComponent("photos-copies.json")
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: file.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.path) }
        let result = await uploader(library, index: index).runPass()
        XCTAssertEqual(result, .stopped)
        XCTAssertEqual(sentIds, ["a"])
    }

    // MARK: - Networks

    func testTheBacklogWaitsForAnUnmeteredNetwork() async throws {
        let index = try await index(["old", "new"])
        let store = store()
        // The record starts now, so "old" is backlog and "new" is not.
        _ = try await store.open(scope: "phone-1#0")
        clock.advance(by: day)
        let library = FakePhotoCopyLibrary([photo("old", daysOld: 30), photo("new", daysOld: 0.5)])
        let tallies = Tallies()
        _ = await uploader(library, index: index, store: store, network: .metered).runPass { await tallies.add($0) }
        XCTAssertEqual(sentIds, ["new"])
        XCTAssertEqual(gateway.uploads.map(\.unmeteredOnly), [false])
        XCTAssertEqual(library.renders.map(\.allowDownload), [false])
        let last = await tallies.last
        XCTAssertEqual(last, PhotoCopyTally(sent: 1, waiting: 1))

        _ = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(sentIds, ["new", "old"])
        XCTAssertEqual(gateway.uploads.last?.unmeteredOnly, true)
    }

    func testNothingIsSentOffline() async throws {
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        let result = try await uploader(library, index: index(["a"]), network: .offline).runPass()
        XCTAssertEqual(result, .idle)
        XCTAssertTrue(library.renders.isEmpty)
    }

    func testANewPhotoSendsWhatIsOnThePhoneAndTheFullPictureLater() async throws {
        let index = try await index(["tiny", "reduced", "cloud"])
        let store = store()
        _ = try await store.open(scope: "phone-1#0")
        clock.advance(by: day)
        let library = FakePhotoCopyLibrary([
            photo("tiny", daysOld: 0.1), photo("reduced", daysOld: 0.2), photo("cloud", daysOld: 0.3),
        ])
        library.reducedSides = ["tiny": 120, "reduced": 480]
        library.onlyInCloud = ["cloud"]
        _ = await uploader(library, index: index, store: store, network: .metered).runPass()
        XCTAssertEqual(sentIds, ["reduced"])

        clock.advance(by: 2 * 3600)
        _ = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(Set(sentIds.dropFirst()), ["tiny", "reduced", "cloud"])
        _ = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(sentIds.count, 4, "a full copy is never replaced")
    }

    // MARK: - What the gateway answers

    func testADocumentTheGatewayDoesNotHaveYetIsTriedLater() async throws {
        let index = try await index(["a", "b"])
        let store = store()
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1), photo("b", daysOld: 2)])
        gateway.answers = ["ext-a": .documentMissing]
        _ = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(sentIds, ["a", "b"], "one missing document does not hold up the rest")
        _ = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(sentIds.count, 2)
        gateway.answers = [:]
        clock.advance(by: 61)
        _ = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(sentIds, ["a", "b", "a"])
    }

    func testEachMissWaitsLonger() async throws {
        let index = try await index(["a"])
        let store = store()
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        gateway.answers = ["ext-a": .documentMissing]
        for (attempt, delay) in PhotoCopyUploader.retryDelays.enumerated() {
            _ = await uploader(library, index: index, store: store).runPass()
            XCTAssertEqual(sentIds.count, attempt + 1)
            clock.advance(by: delay - 1)
            _ = await uploader(library, index: index, store: store).runPass()
            XCTAssertEqual(sentIds.count, attempt + 1)
            clock.advance(by: 2)
        }
    }

    func testAPhotoDeletedForGoodIsNeverSentAgainEvenEdited() async throws {
        let index = try await index(["a"])
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        gateway.answers = ["ext-a": .documentDeleted]
        _ = await uploader(library, index: index).runPass()
        gateway.answers = [:]
        clock.advance(by: 30 * day)
        library.assets = [photo("a", daysOld: 31, editedDaysAgo: 0)]
        _ = await uploader(library, index: index).runPass()
        XCTAssertEqual(sentIds, ["a"])
    }

    func testARefusedPictureIsSentAgainOnlyOnceEdited() async throws {
        let index = try await index(["a"])
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        gateway.answers = ["ext-a": .refused]
        _ = await uploader(library, index: index).runPass()
        gateway.answers = [:]
        _ = await uploader(library, index: index).runPass()
        XCTAssertEqual(sentIds.count, 1)
        library.assets = [photo("a", daysOld: 1, editedDaysAgo: 0)]
        _ = await uploader(library, index: index).runPass()
        XCTAssertEqual(sentIds.count, 2)
    }

    func testABusyGatewayPausesEveryPhotoForAsLongAsItAsks() async throws {
        let index = try await index(["a", "b"])
        let store = store()
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1), photo("b", daysOld: 2)])
        gateway.answers = ["ext-a": .busy(retryAfter: 300)]
        let hold = PhotoCopyHold(reason: .busy, until: clock.now.addingTimeInterval(300))
        let first = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(first, .held(hold))
        clock.advance(by: 299)
        // The pause outlives the launch it began in.
        let second = await uploader(library, index: index).runPass()
        XCTAssertEqual(second, .held(hold))
        XCTAssertEqual(sentIds, ["a"])
        clock.advance(by: 2)
        gateway.answers = [:]
        _ = await uploader(library, index: index).runPass()
        XCTAssertEqual(sentIds, ["a", "a", "b"])
    }

    func testAGatewayShortOfSpacePausesEveryPhotoAndSaysWhy() async throws {
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1), photo("b", daysOld: 2)])
        gateway.answers = ["ext-a": .outOfSpace(retryAfter: 120)]
        let result = try await uploader(library, index: index(["a", "b"])).runPass()
        XCTAssertEqual(result, .held(PhotoCopyHold(reason: .outOfSpace, until: clock.now.addingTimeInterval(120))))
        XCTAssertEqual(sentIds, ["a"])
    }

    func testAGatewayThatKeepsNoCopiesStopsThePass() async throws {
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1), photo("b", daysOld: 2)])
        gateway.answers = ["ext-a": .notKept]
        let result = try await uploader(library, index: index(["a", "b"])).runPass()
        guard case .held(let hold) = result else { return XCTFail("\(result)") }
        XCTAssertEqual(hold.reason, .notKept)
        XCTAssertEqual(sentIds, ["a"])
    }

    func testAPhotoTheGatewayStumblesOverDoesNotBlockTheNextPass() async throws {
        let index = try await index(["a", "b"])
        let store = store()
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1), photo("b", daysOld: 2)])
        gateway.answers = ["ext-a": .failed]
        let first = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(first, .stopped)
        _ = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(sentIds, ["a", "b"])
    }

    func testAnUnreachableGatewayStopsWithoutCountingAgainstThePhoto() async throws {
        let index = try await index(["a"])
        let store = store()
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1)])
        gateway.isOffline = true
        let result = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(result, .stopped)
        gateway.isOffline = false
        _ = await uploader(library, index: index, store: store).runPass()
        XCTAssertEqual(sentIds, ["a"])
    }

    func testStoppingLetsThePhotoInHandFinishAndStartsNoOther() async throws {
        let library = FakePhotoCopyLibrary([photo("a", daysOld: 1), photo("b", daysOld: 2)])
        let uploader = try await uploader(library, index: index(["a", "b"]))
        gateway.beforeAnswer = { _ in await uploader.stop() }
        let result = await uploader.runPass()
        XCTAssertEqual(result, .stopped)
        XCTAssertEqual(sentIds, ["a"])
    }

    private actor Tallies {
        private(set) var last: PhotoCopyTally?
        func add(_ tally: PhotoCopyTally) {
            last = tally
        }
    }
}
