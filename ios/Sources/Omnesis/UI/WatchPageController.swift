// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// What the owner can do on a watch's page.
enum WatchPageAction: Equatable {
    case pause, resume, restamp, remove, purge
    case testRoute, saveHook, rotateHook, testHook, removeHook
}

/// A 404 is a watch that is gone or a gateway without the route, and nothing on
/// the wire tells the two apart.
var watchActionNotFound: String {
    String(localized: "The gateway did not find this. The watch may be gone, or your gateway may need an update.")
}

/// What a watch action that did not go through says, or nil when there is
/// nothing to say: closing the passkey page is the owner changing their mind.
/// The gateway's own sentence wins; it names what to do.
func watchActionFailure(_ error: Error, fallback: String) -> String? {
    if error is CancellationError || (error as? GatewayStepUpError) == .cancelled { return nil }
    if let guidance = subscriptionStepUpGuidance(error) { return guidance }
    switch error as? GatewayClient.Error {
    case .serverError(_, let body)?:
        let message = GatewayClient.errorMessage(from: body)
        return message.isEmpty ? fallback : message
    case .notFound?:
        return watchActionNotFound
    case .forbidden?:
        return String(localized: """
        This gateway does not let this phone make that change. Update the gateway, then try again.
        """)
    default:
        return fallback
    }
}

/// Runs the owner's actions on one watch, one at a time, and keeps what the
/// last one said. The page reads the watch again after each; nothing here
/// states a standing the gateway did not answer.
@available(iOS 17.0, *)
@MainActor
@Observable
final class WatchPageController {
    let watchId: String
    private(set) var busy: WatchPageAction?
    /// What the last action did, or a test came back with.
    private(set) var notice: WatchDeliveryLine?
    private(set) var failure: String?
    /// The action `notice` or `failure` is about, so each page shows its own.
    private(set) var lastAction: WatchPageAction?
    /// Nil until read, and on a watch no connected app keeps.
    private(set) var hookState: WatchHookState?
    private(set) var hookFailure: String?
    /// A signing secret the gateway answers once. Held until the owner closes it.
    private(set) var secret: String?

    init(watchId: String) {
        self.watchId = watchId
    }

    /// Runs one action. True when the gateway took it.
    @discardableResult
    private func run(
        _ action: WatchPageAction,
        fallback: String,
        _ work: () async throws -> WatchDeliveryLine?
    ) async
        -> Bool {
        guard busy == nil else { return false }
        busy = action
        lastAction = action
        notice = nil
        failure = nil
        defer { busy = nil }
        do {
            notice = try await work()
            return true
        } catch {
            failure = watchActionFailure(error, fallback: fallback)
            return false
        }
    }

    /// Pause or resume. Returns the watch as the gateway now has it.
    func setPaused(_ paused: Bool, client: WatchesClient) async -> WatchPage? {
        var page: WatchPage?
        await run(
            paused ? .pause : .resume,
            fallback: paused
                ? String(localized: "The watch could not be paused.")
                : String(localized: "The watch could not be resumed.")
        ) {
            page = try await client.setWatchPaused(paused, watchId: watchId)
            return nil
        }
        return page
    }

    func restamp(client: WatchesClient) async -> Bool {
        await run(.restamp, fallback: String(localized: "The watch could not be re-stamped.")) {
            try await client.restampWatch(watchId: watchId)
            return WatchDeliveryLine(
                label: String(localized: "Re-stamped and resumed against the current ontology."),
                tone: .good
            )
        }
    }

    /// Remove the watch. One already gone is removed.
    func remove(client: WatchesClient) async -> Bool {
        await run(.remove, fallback: String(localized: "The watch could not be removed.")) {
            do {
                try await client.removeWatch(watchId: watchId)
            } catch GatewayClient.Error.notFound {
                // A gateway without the route answers the same way as one
                // without the watch.
                if try await client.listWatches().contains(where: { $0.id == watchId }) { throw GatewayClient.Error.notFound }
            }
            return nil
        }
    }

    func purge(subscriptionId: String, client: WatchesClient) async -> Bool {
        await run(.purge, fallback: String(localized: "The record could not be deleted.")) {
            do {
                try await client.purgeSubscription(id: subscriptionId)
            } catch GatewayClient.Error.notFound {
                return nil
            }
            return nil
        }
    }

    func testRoute(client: WatchesClient) async {
        await run(.testRoute, fallback: String(localized: "The test could not be sent.")) {
            try await watchRouteTestLine(client.testWatchRoute(watchId: watchId))
        }
    }

    // MARK: - The watch's own hook

    func loadHook(client: WatchesClient) async {
        do {
            hookState = try await client.watchHookState(watchId: watchId)
            hookFailure = nil
        } catch GatewayClient.Error.notFound {
            hookState = nil
            hookFailure = nil
        } catch is CancellationError {
            return
        } catch {
            hookFailure = watchActionFailure(error, fallback: String(localized: "The watch's hook could not be loaded."))
        }
    }

    func saveHook(_ destination: WatchHookDestination, client: WatchesClient, stepUp: @escaping GatewayStepUp.Confirm) async -> Bool {
        await run(.saveHook, fallback: String(localized: "The hook could not be saved.")) {
            secret = try await client.saveWatchHook(destination, watchId: watchId, stepUp: stepUp).secret
            return nil
        }
    }

    func rotateHook(client: WatchesClient, stepUp: @escaping GatewayStepUp.Confirm) async {
        await run(.rotateHook, fallback: String(localized: "The secret could not be replaced.")) {
            secret = try await client.rotateWatchHookSecret(watchId: watchId, stepUp: stepUp).secret
            return WatchDeliveryLine(
                label: String(localized: "The hook has a new signing secret. The previous one keeps signing for a day."),
                tone: .good
            )
        }
    }

    func testHook(client: WatchesClient) async {
        guard let hook = hookState?.hook else { return }
        await run(.testHook, fallback: String(localized: "The test could not be sent.")) {
            try await watchHookTestLine(client.testWatchHook(watchId: watchId), hook: hook)
        }
    }

    func removeHook(client: WatchesClient) async -> Bool {
        await run(.removeHook, fallback: String(localized: "The hook could not be removed.")) {
            try await client.removeWatchTask(watchId: watchId, awaitingHookId: nil)
            secret = nil
            return WatchDeliveryLine(
                label: String(localized: "The hook is removed. Firings take the watch's other routes again."),
                tone: .good
            )
        }
    }

    func forgetSecret() {
        secret = nil
    }
}
