// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

private actor RecoveryRequestSession: URLSessionLike {
    private(set) var requestCount = 0

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        requestCount += 1
        throw URLError(.cannotConnectToHost)
    }
}

@MainActor
final class NotesCoordinatorRecoveryTests: XCTestCase {
    func testManualAskRecoveryDoesNotBecomeATellNoteEvenForTheSamePairing() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let base = try XCTUnwrap(URL(string: "https://gateway.example.test"))
        let store = PendingNoteStore(directory: directory)
        let owner = try XCTUnwrap(NotePairingOwner(baseURL: base, deviceId: "dev_1"))
        let note = PendingNote(
            owner: owner,
            text: "Where is the bicycle?",
            surface: NoteSurface.watch.rawValue,
            deliveryDiagnostics: PendingNoteDeliveryDiagnostics(
                attemptCount: 0,
                lastAttemptAt: nil,
                lastFailure: PendingNoteDeliveryFailure(kind: .manualRecovery),
                redeliveryFailed: true
            )
        )
        try await store.enqueue(note)
        let session = RecoveryRequestSession()
        let coordinator = NotesCoordinator(store: store)
        coordinator.rebuild(baseURL: base, token: "owner-token", deviceId: "dev_1", session: session)
        await coordinator.drainPending()
        await coordinator.drainPending()
        let requests = await session.requestCount
        XCTAssertEqual(requests, 0)
        let retained = await store.list()
        XCTAssertEqual(retained.map(\.id), [note.id])
        XCTAssertEqual(retained.first?.text, "Where is the bicycle?")
    }
}
