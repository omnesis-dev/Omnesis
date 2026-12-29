// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// "Find photos by what they show" on this iPhone: whether small copies are
/// sent, how far that has got, and deleting them again.
///
/// Passes run one after another for as long as photos are ready, and start
/// again when a Photos sync ends, the network changes, a pause the gateway
/// asked for is over, or the setting is turned on. Nothing is sent unless the
/// gateway has Image Understanding on. Nothing here is awaited by the document
/// sync.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
public final class PhotoCopiesController {
    /// What sending needs while Photos is on and paired.
    public struct Runtime {
        let scope: PhotoCopyUploader.Scope
        let gateway: any PhotoCopyGateway
        let assetIndex: AnalyzedAssetStore

        public init(scope: PhotoCopyUploader.Scope, gateway: any PhotoCopyGateway, assetIndex: AnalyzedAssetStore) {
            self.scope = scope
            self.gateway = gateway
            self.assetIndex = assetIndex
        }
    }

    public private(set) var isOn: Bool
    /// The copies are to be deleted and the gateway has not confirmed it yet.
    public private(set) var isDeletionPending: Bool
    /// The gateway may hold copies this iPhone sent.
    public private(set) var mayHaveCopies: Bool
    /// Nil until the library was looked through once.
    public private(set) var tally: PhotoCopyTally?
    public private(set) var hold: PhotoCopyHold?
    public private(set) var network: PhotoCopyNetwork = .offline

    @ObservationIgnored public let store: PhotoCopyStore
    @ObservationIgnored private let settings: PhotosSettings
    @ObservationIgnored private let makeLibrary: () -> any PhotoCopyLibrary
    /// The paired gateway, whether or not Photos is on: a deletion the owner
    /// asked for is still owed after Photos is turned off.
    @ObservationIgnored private let pairedGateway: () -> (any PhotoCopyGateway)?
    /// Set in tests and previews; the app watches the real network.
    @ObservationIgnored private let fixedNetwork: PhotoCopyNetwork?

    /// The gateway has the feature the copies are for. Off until it says so.
    @ObservationIgnored private var gatewayWantsCopies = false
    @ObservationIgnored private var runtime: Runtime?
    @ObservationIgnored private var uploader: PhotoCopyUploader?
    @ObservationIgnored private var monitor: PhotoCopyNetworkMonitor?
    @ObservationIgnored private var passes: Task<Void, Never>?
    @ObservationIgnored private var launchCount = 0
    @ObservationIgnored private var runAgain = false
    @ObservationIgnored private var wake: Task<Void, Never>?
    @ObservationIgnored private var deletion: Task<Void, Never>?

    public init(
        settings: PhotosSettings,
        store: PhotoCopyStore = PhotoCopyStore(),
        fixedNetwork: PhotoCopyNetwork? = nil,
        makeLibrary: @escaping () -> any PhotoCopyLibrary,
        pairedGateway: @escaping () -> (any PhotoCopyGateway)?
    ) {
        self.settings = settings
        self.store = store
        self.fixedNetwork = fixedNetwork
        self.makeLibrary = makeLibrary
        self.pairedGateway = pairedGateway
        isOn = settings.copiesEnabled
        isDeletionPending = settings.copiesDeletionPending
        mayHaveCopies = settings.copiesMayExist
        network = fixedNetwork ?? .offline
    }

    // MARK: - Following Photos

    /// Photos is on and paired, or its pairing or access changed.
    public func start(_ runtime: Runtime) {
        self.runtime = runtime
        readSettings()
        restart()
    }

    /// Photos is off, or the pairing is gone.
    public func stop() {
        runtime = nil
        readSettings()
        endSending()
    }

    /// The gateway's feature was turned on or off, or is not known. The owner's
    /// setting, the copies already sent and a deletion still owed are kept.
    public func follow(gatewayWantsCopies wanted: Bool) {
        guard wanted != gatewayWantsCopies else { return }
        gatewayWantsCopies = wanted
        restart()
    }

    /// Something may be ready to send: a sync ended or the app came forward.
    public func resume() {
        retryDeletion()
        guard let uploader, isOn else { return }
        guard passes == nil else {
            runAgain = true
            return
        }
        launch(uploader)
    }

    /// Send until nothing is ready, for a background task that ends when this
    /// returns. Cancelling the caller lets the photo in hand finish.
    public func resumeAndWait() async {
        resume()
        guard let passes else { return }
        let uploader = uploader
        await withTaskCancellationHandler {
            await passes.value
        } onCancel: {
            Task { await uploader?.stop() }
        }
        // A stopped uploader is spent; the next resume needs a fresh one.
        if Task.isCancelled { restart(sending: false) }
    }

    // MARK: - The setting

    public func turnOn() async {
        isOn = true
        settings.copiesEnabled = true
        setDeletionPending(false)
        await deletion?.value
        guard isOn else { return }
        setMayHaveCopies(true)
        try? await store.releaseHold()
        restart()
    }

    /// Stop sending, and delete the copies already on the gateway if asked.
    /// The switch goes off at once; a deletion the gateway cannot take now is
    /// kept and retried. Already off, it deletes the copies that were kept.
    public func turnOff(deleteCopies: Bool) async {
        isOn = false
        settings.copiesEnabled = false
        let ending = passes
        let spent = uploader
        endSending()
        guard deleteCopies else { return }
        setDeletionPending(true)
        await spent?.stop()
        // A copy still on its way would land after the deletion.
        await ending?.value
        retryDeletion()
        await deletion?.value
    }

    private func setDeletionPending(_ pending: Bool) {
        isDeletionPending = pending
        settings.copiesDeletionPending = pending
    }

    private func setMayHaveCopies(_ mayHave: Bool) {
        mayHaveCopies = mayHave
        settings.copiesMayExist = mayHave
    }

    private func retryDeletion() {
        guard isDeletionPending, deletion == nil, let gateway = pairedGateway() else { return }
        deletion = Task {
            defer { deletion = nil }
            do {
                // Forget first: if the answer is lost, copies are sent again
                // rather than believed to be there.
                try await store.forgetAll()
                try await gateway.deleteDocumentPreviews(sourceId: PhotoCopyUploader.sourceId)
            } catch GatewayClient.Error.notFound {
                // The source is not on the gateway, and neither are its copies.
            } catch {
                return
            }
            setDeletionPending(false)
            setMayHaveCopies(false)
        }
    }

    // MARK: - Passes

    private func readSettings() {
        isOn = settings.copiesEnabled
        isDeletionPending = settings.copiesDeletionPending
        mayHaveCopies = settings.copiesMayExist
    }

    private func endSending() {
        wake?.cancel()
        wake = nil
        if let uploader { Task { await uploader.stop() } }
        uploader = nil
        monitor = nil
        tally = nil
        hold = nil
    }

    private func restart(sending: Bool = true) {
        let ending = passes
        endSending()
        guard isOn, gatewayWantsCopies, let runtime else { return }
        watchNetwork()
        let fixedNetwork = fixedNetwork
        let monitor = monitor
        let next = PhotoCopyUploader(
            scope: runtime.scope,
            library: makeLibrary(),
            gateway: runtime.gateway,
            assetIndex: runtime.assetIndex,
            store: store,
            network: { fixedNetwork ?? monitor?.current ?? .offline }
        )
        uploader = next
        launch(next, after: ending, sending: sending)
    }

    /// One photo is sent at a time, across restarts too: passes begin once
    /// `ending` is over. Without `sending` they begin only if asked meanwhile.
    private func launch(_ uploader: PhotoCopyUploader, after ending: Task<Void, Never>? = nil, sending: Bool = true) {
        launchCount += 1
        let number = launchCount
        runAgain = false
        passes = Task {
            await ending?.value
            if sending || runAgain { await run(uploader) }
            if launchCount == number { passes = nil }
        }
    }

    private func watchNetwork() {
        guard fixedNetwork == nil else { return }
        monitor = PhotoCopyNetworkMonitor { [weak self] network in
            Task { @MainActor [weak self] in
                self?.network = network
                if network != .offline { self?.resume() }
            }
        }
    }

    private func run(_ uploader: PhotoCopyUploader) async {
        var result = PhotoCopyUploader.PassResult.idle
        repeat {
            runAgain = false
            result = await uploader.runPass { [weak self] tally in
                await self?.show(tally, from: uploader)
            }
        } while self.uploader === uploader && (result == .more || runAgain)
        guard self.uploader === uploader else {
            return
        }
        hold = nil
        if case .held(let hold) = result {
            self.hold = hold
            wakeUp(at: hold.until)
        }
    }

    private func show(_ tally: PhotoCopyTally, from uploader: PhotoCopyUploader) {
        guard self.uploader === uploader else { return }
        // A copy that got through ends the wait, long before a big library is done.
        if let last = self.tally, tally.sent > last.sent { hold = nil }
        self.tally = tally
    }

    private func wakeUp(at date: Date) {
        wake?.cancel()
        wake = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(1, date.timeIntervalSinceNow)))
            guard !Task.isCancelled else { return }
            self?.resume()
        }
    }

    #if DEBUG
    /// Stands in for a running controller in previews and snapshot tests.
    func installPreviewState(
        isOn: Bool,
        tally: PhotoCopyTally? = nil,
        hold: PhotoCopyHold? = nil,
        isDeletionPending: Bool = false,
        mayHaveCopies: Bool? = nil,
        network: PhotoCopyNetwork = .unmetered
    ) {
        self.isOn = isOn
        self.tally = tally
        self.hold = hold
        self.isDeletionPending = isDeletionPending
        self.mayHaveCopies = mayHaveCopies ?? isOn
        self.network = network
    }
    #endif
}
