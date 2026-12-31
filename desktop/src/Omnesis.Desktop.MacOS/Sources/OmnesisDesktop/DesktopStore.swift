// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Observation
import Omnesis
import SwiftUI

@MainActor @Observable
final class DesktopStore {
    enum Destination: String, CaseIterable, Identifiable {
        /// Everything that waits for the owner. The sidebar lists it only while something does.
        case approvals = "Approvals waiting"
        case ask = "Ask", search = "Search", sources = "Sources", people = "People", notes = "Tell Omnesis",
             devices = "Devices", assistants = "Assistants", audit = "Audit", setup = "Setup", settings = "Settings"
        var id: Self {
            self
        }

        var symbol: String {
            switch self {
            case .approvals: "tray"
            case .ask: "square.and.pencil"
            case .search: "magnifyingglass"
            case .sources: "square.grid.2x2"
            case .devices: "laptopcomputer.and.iphone"
            case .assistants: "link"
            case .people: "person.2"
            case .notes: "mic"
            case .audit: "checkmark.shield"
            case .setup: "checklist"
            case .settings: "gearshape"
            }
        }
    }

    var state = DesktopState(phase: .welcome) {
        didSet {
            stateReported = true
            if state.canOpenLibrary { setupMemory.markCompleted() }
            let identityChanged = oldValue.installationId != nil && oldValue.installationId != state.installationId
            let roleChanged = oldValue.mode != nil && oldValue.mode != state.mode
            if let sourceCatalog, !sourceCatalog.follows(state, from: oldValue) { self.sourceCatalog = nil }
            if showCollecting, !state.keepsCollectingPage(from: oldValue) { showCollecting = false }
            if roleChanged, state.mode != nil { resetUpdateObservation() }
            if let identity = state.installationId {
                if let previous = updateInstallationId, previous != identity { resetUpdateObservation() }
                updateInstallationId = identity
            }
            if let api, identityChanged || roleChanged || api.connection != state.connection {
                let connection = oldValue.canOpenLibrary && state.canOpenLibrary && installationIdentityReady &&
                    oldValue.installationId == state.installationId && !roleChanged &&
                    oldValue.connection == api.connection ? state.connection : nil
                if let connection, api.refresh(connection) {
                    // Registration finishes, and a joined Mac learns its library's direct addresses,
                    // after the library can open. Keep the window, drafts and outstanding writes
                    // in this same authenticated context.
                    configuredConnection = connection
                    safariCapture.follow(api)
                } else if let connection, state.mode == "home", connection.replacesFirstCredential(of: api.connection),
                          takeOwnCredential(connection) {
                    // The pages open again on the new client with the source that was being set up.
                } else {
                    configuredConnection = nil
                    self.api = nil
                }
            }
            homeServices.receive(state)
            refreshApplicationInstallation()
            prerequisiteMonitor?.reconcile()
        }
    }

    /// Whether the background service has said what state the library is in since this window opened.
    private(set) var stateReported = false
    /// Whether this Mac finished setup before, so a later launch opens on a short starting screen.
    let setupMemory: DesktopSetupMemory
    let homeServices = DesktopHomeServiceReadiness()
    var destination: Destination? = .ask {
        didSet {
            if destination != .settings { showCollecting = false }
            if destination != .sources {
                sourceCatalog = nil
                startingSource = nil
            }
        }
    }
    var settingsTab = "general" {
        didSet {
            if settingsTab != oldValue { showCollecting = false }
        }
    }

    /// A refreshed API rebuilds the library window. Keep only the route, never the
    /// impact review or the owner's deletion choice, which belong to the old page.
    var showCollecting = false
    var sourceCatalog: DesktopSourceCatalogSelection?
    var findingSources: Bool { descriptors.allSatisfy { $0.gatewayHosted == true } }
    /// Settings shown over setup, before the library opens and the sidebar exists.
    var presentSettings = false
    private(set) var nativeOwnerReady = false
    private(set) var applicationOwnership: DesktopBackgroundApplicationOrigin.Evidence?
    private(set) var applicationInstallationCurrent = false
    private var injectedNativeOwner = false
    var backgroundStartupBlock: DesktopBackgroundObserver.StartupBlock? {
        didSet {
            guard backgroundStartupBlock != nil else { return }
            nativeOwnerReady = false
            automaticStartupTask?.cancel()
            automaticStartupTask = nil
            startupInstallation = nil
            if !canRetainVerifiedReads() {
                automaticStartup.bindInstallation(nil)
                invalidateVerifiedReads()
            }
        }
    }

    var presentAccess = false
    var accessFocus: DesktopAccessTarget?
    var sourceSettingsFocus: DesktopAccessTarget?
    let automaticStartup: DesktopAutomaticStartup
    let serverPower: DesktopMacServerPowerFlow
    let collectionAccess = DesktopCollectionAccessRegistry()
    let accessSettingsVisit: DesktopAccessSettingsVisit
    let collectionHealth = DesktopSourceHealthMonitor()
    /// Answers, assistants, watches and devices waiting for the owner's decision.
    let approvals = DesktopApprovalCenter()
    /// Safari capture: the extension's state and the credential this Mac's background service holds.
    let safariCapture: DesktopSafariCapture
    /// How every page names and draws a source, for the current library.
    let sourceArtwork = DesktopSourceArtwork()
    /// The Ask conversation for one library connection. The store owns it rather than the page: SwiftUI can build
    /// the Ask page while a new window is still settling and then replace it, and a question placed by Ask Omnesis
    /// or New Conversation must reach the composer the person actually sees. It is held with its context, so a later
    /// context can never be mistaken for it.
    @ObservationIgnored private var askChatSlot: (context: DesktopAPIContext?, chat: DesktopChat)?

    func askChat(for context: DesktopAPIContext?) -> DesktopChat {
        if let slot = askChatSlot, slot.context === context { return slot.chat }
        let chat = DesktopChat()
        if context != nil, let question = unsent?.question {
            chat.resumeAfterBinding(question)
            unsent?.question = nil
        }
        askChatSlot = (context, chat)
        return chat
    }

    private(set) var sourceContextRevision = 0 {
        didSet { prerequisiteMonitor?.reconcile() }
    }

    private var prerequisiteMonitor: DesktopPrerequisiteMonitor?
    private var sourceDrafts: [String: DesktopSourceFlow] = [:]
    /// The source type whose setup is open over the Sources page.
    var startingSource: DesktopDescriptor?
    private let allowsAutomaticStartup: Bool
    private var automaticStartupTask: Task<Void, Never>?
    private var startupInstallation: String?
    private var metadataGeneration = UUID()
    private var sourceScopeDigest: String?
    private var metadataTask: Task<Void, Never>?
    private var metadataTaskID = UUID()
    private(set) var sourceMetadataFailure: String?
    /// The last read of the library got no answer at all, rather than one that could not be used.
    private var libraryUnanswered = false
    private(set) var retryingInitialMetadata = false
    // Applying a restore retires the API and its navigation stack before the runtime can reply.
    var activeRestore: DesktopRestoreBackupFlow? {
        didSet { if activeRestore != nil { presentRestore = false } }
    }

    var reviewModelsAfterRestore = false
    var interaction: RuntimeInteraction?
    /// The setup operation whose question the person answered last.
    private var answeredSetup: String?
    /// The person answered a question of the running setup, which now finishes on its own.
    var finishingSetup: Bool { answeredSetup != nil && answeredSetup == pendingSetup }
    private var pendingSetup: String? {
        ["connect", "prepare", "setCollecting"].compactMap { requests.pendingID(for: $0) }.first
    }
    /// Connecting an Omnesis account, shown as steps on the setup screen until the runtime ends it.
    private(set) var accountProgress: DesktopAccountProgress?
    private var cancelledSignIn: (request: String, progress: String)?
    /// The setup request the person stopped; its own refusal is no news to them.
    private var cancelledSetup: String?
    /// Which stage of preparing the library runs now, while the runtime reports it.
    private(set) var setupProgress: DesktopSetupProgress?
    /// This session's finished account connection, so later screens can confirm it.
    private(set) var accountConnected: DesktopAccountProgress?
    /// Pages already opened for a connection: each is opened once, then on request.
    private var openedAccountPages: Set<URL> = []
    /// Hands a page to the app that opens it, and says whether one did. Tests record it instead.
    var openURL: (URL) -> Bool = { NSWorkspace.shared.open($0) }
    /// Whether a page's connection is safe enough to sign in on. A test admits its own provider too.
    var trustsPage: (URL) -> Bool = { url in
        let local = ["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host?.lowercased() ?? "")
        return url.scheme == "https" || (url.scheme == "http" && local)
    }
    /// Account pages open in the system's sign-in sheet over the window, not in a browser tab.
    var openAccountPage: (URL) -> Void = { DesktopAccountSheet.shared.open($0) }
    var closeAccountPage: () -> Void = { DesktopAccountSheet.shared.close() }
    var failure: String?
    /// Why the setup step the person asked for was refused. It stays above the page they asked from,
    /// where the next status check finds setup as it was.
    private var refusedStep: String?
    var stepWasRefused: Bool { refusedStep != nil && refusedStep == failure }
    var restartGeneration = 0
    var update: DesktopUpdatePresentation?
    private let allowsScheduledUpdates: Bool
    var updateSchedule: DesktopUpdateSchedule?
    private var scheduledCheck: (id: String, schedule: DesktopUpdateSchedule, context: DesktopAPIContext)?
    private(set) var installingAutomatically = false
    private(set) var awaitingUpdateRelaunch = false
    private(set) var reopeningUpdate = false
    private(set) var releaseChecked = false
    var applyingUpdate: Bool {
        reopeningUpdate || requests.pendingID(for: "updateApply") != nil || requests.pendingID(for: "updateApplyCurrent") != nil
    }

    var checkingForUpdates: Bool { requests.pendingID(for: "updateCheck") != nil }
    /// Only a check initiated while startup is held can switch to an installed replacement.
    private var heldUpdateCheckID: String?
    private var replacementAttempted = false
    private var postUpdateStatusID: String?
    var checkingHeldUpdate: Bool {
        if heldUpdateCheckID != nil || postUpdateStatusID != nil { return true }
        return failure == nil && !updateStatusRequested && update == nil && (launchingRuntime || requests.pendingID(for: "status") != nil)
    }
    var applyingReplacement: Bool { requests.pendingID(for: "updateApplyCurrent") != nil }
    /// The step the running update last reported.
    var updateProgress: DesktopUpdateProgress?
    /// Set when the app's own platform step failed, so its reason outlives the runtime's cancellation.
    private var updatePlatformFailure: String?
    /// This app was replaced by the new version and reopens as it once the runtime records the switch.
    private var relaunchAfterUpdate = false
    private var updateStatusRequested = false
    private var updateStatusAttempts = 0
    private var updateStatusNeedsRetry = false
    private var updateStatusFailure: String?
    /// Waiting projections may omit identity while the same installation changes versions.
    private var updateInstallationId: String?
    private var automaticUpdateFinish: String?
    private var updateInstaller: DesktopUpdateInstaller?
    private var updateInteractionTask: Task<Void, Never>?
    private var cleaningUpdateInstaller = false
    var presentRecovery = false
    var recoveryImportOutcome: DesktopRecoveryImportOutcome?
    /// Why the last recovery file did not work. A status check must not replace it.
    var recoveryImportFailure: String?
    var recoveryStatus: DesktopRecoveryStatus?
    var recoveryDraft: DesktopRecoveryDraft?
    var recoverySaved = false
    /// Restoring a backup from the setup screen, for a library that cannot start.
    var presentRestore = false
    var presentRemoval = false
    var removalPlan: DesktopRemovalPlan?
    var removalOutcome: DesktopRemovalOutcome?
    private(set) var launchingRuntime = false
    /// What startup is doing now, shown while `launchingRuntime` is true.
    private(set) var startupStep: DesktopStartupStep?
    private(set) var cancellingStartup = false
    private(set) var shuttingDownRuntime = false
    private(set) var runtimeCleanupFailure: String?
    private(set) var startupCancelled = false
    var busy: Bool {
        requests.busy || launchingRuntime || cancellingStartup || shuttingDownRuntime || cleaningUpdateInstaller || automaticStartup.working
    }

    private var requests = BridgeCommandTracker()
    private var statusTask: Task<Void, Never>?
    private(set) var apiContext: DesktopAPIContext?
    private(set) var apiContextEpoch: UInt64 = 0
    private var drainingAPIContext: DesktopAPIContext?
    /// What the person was writing, held for the library it was written for.
    @ObservationIgnored private var unsent: DesktopUnsent?
    /// Standing instructions written and not saved, kept while their page is closed.
    @ObservationIgnored var unsentInstructions: DesktopUnsent.Instructions?
    /// The library `api` belongs to.
    @ObservationIgnored private var apiOwner: String?
    /// Since when the open library's computer has not answered.
    @ObservationIgnored private var outageSince: SuspendingClock.Instant?
    /// Stands still while this Mac sleeps: the library had no chance to answer then.
    @ObservationIgnored var outageClock: () -> SuspendingClock.Instant = { SuspendingClock.now }

    @ObservationIgnored var makeAPI: (DesktopConnection) throws -> DesktopAPI = { try DesktopAPI(connection: $0) }

    var api: DesktopAPI? {
        didSet {
            if oldValue !== api {
                let previousContext = apiContext ?? drainingAPIContext
                if oldValue != nil, let owner = apiOwner, let context = apiContext {
                    unsent = DesktopUnsent(
                        owner: owner,
                        question: askChatSlot?.context === context ? askChatSlot?.chat.unsent : unsent?.question,
                        note: context.notes.unsent,
                        instructions: unsentInstructions
                    )
                }
                apiOwner = api == nil ? nil : state.libraryIdentity
                if api != nil, unsent?.owner != apiOwner { unsent = nil }
                if api != nil { unsentInstructions = unsent?.instructions }
                previousContext?.invalidate()
                apiContextEpoch += 1
                apiContext = api.map { DesktopAPIContext(api: $0, id: apiContextEpoch, predecessor: previousContext) }
                if let note = unsent?.note, let apiContext {
                    apiContext.notes.resume(note)
                    unsent?.note = nil
                }
                approvals.follow(apiContext)
                safariCapture.follow(api)
                drainingAPIContext = api == nil ? previousContext : nil
                verifiedReadScope = nil
                sources = []
                sourceRemovals = []
                devices = []
                descriptors = []
                sourceArtwork.reset()
                collectionHealth.invalidate(clear: true)
                sourcesLoaded = false
                collectorPairingStarted = nil
                collectorPairingDelayed = false
                for draft in sourceDrafts.values {
                    draft.invalidatePresentation()
                }
                sourceDrafts = [:]
                startingSource = nil
                sourceCatalog?.chosen = nil
                sourceSettingsFocus = nil
                accessFocus = nil
                presentAccess = false
                metadataGeneration = UUID()
                sourceScopeDigest = nil
                metadataTask?.cancel()
                metadataTask = nil
                metadataTaskID = UUID()
                sourceMetadataFailure = nil
                libraryUnanswered = false
                retryingInitialMetadata = false
                localDescriptors = []
            }
            rememberVerifiedReads()
            prerequisiteMonitor?.reconcile()
        }
    }

    var localCollectionSources: [DesktopSource] {
        guard let local = api?.connection.collectorDeviceId else { return [] }
        return sources.filter { $0.enabled && DesktopSourceActionPolicy(source: $0, devices: devices).members.contains(local) }
    }

    var requiredAccessTargets: [DesktopAccessTarget] {
        guard let local = api?.connection.collectorDeviceId else { return [] }
        return localCollectionSources
            .filter { source in localDescriptors.first(where: { $0.id == source.type })?.permissionRequirements?.isEmpty != true }
            .map { DesktopAccessTarget(descriptorId: $0.type, deviceId: local, sourceId: $0.id, accountId: $0.accountId, params: [:]) }
    }

    var permissionContext: String {
        String(describing: api.map(ObjectIdentifier.init)) +
            ":\(apiContextEpoch):\(state.installationId ?? ""):\(state.mode ?? ""):\(state.retired == true):\(sourceContextRevision):" +
            requiredAccessTargets
            .map(\.id).sorted()
            .joined(separator: ":")
    }

    var sourceAccessReady: Bool {
        guard sourcesLoaded, sources.isEmpty || state.usesLibraryOnly || api?.connection.collectorDeviceId != nil else { return false }
        guard localSourceDescriptorsReady else { return false }
        // Shown readiness: a routine recheck of allowed access does not turn Setup back to checking.
        return requiredAccessTargets.isEmpty || (collectionAccess.context == permissionContext && collectionAccess.shownReady)
    }

    var localSourceDescriptorsReady: Bool {
        sourcesLoaded && localCollectionSources.allSatisfy { source in localDescriptors.contains { $0.id == source.type } }
    }

    var installationIdentityReady: Bool {
        state.installationId?.range(of: "^desktop-[a-f0-9]{16}$", options: .regularExpression) != nil
    }

    /// The protected library opens before its local collector finishes pairing, even with no sources.
    var awaitingCollectorIdentity: Bool {
        !state.usesLibraryOnly && api?.connection.collectorDeviceId == nil
    }

    private var collectorPairingStarted: SuspendingClock.Instant?
    private(set) var collectorPairingDelayed = false

    /// Give first pairing the same three minutes as the shared desktop checklist. Keep checking
    /// on every metadata refresh so the warning clears as soon as the connection is identified.
    func observeCollectorPairing(at now: SuspendingClock.Instant = SuspendingClock.now) {
        if awaitingCollectorIdentity {
            let start = collectorPairingStarted ?? now
            collectorPairingStarted = start
            collectorPairingDelayed = now - start >= .seconds(180)
        } else {
            collectorPairingStarted = nil
            collectorPairingDelayed = false
        }
    }

    /// The library no longer accepts what this Mac collects: it was removed there, or has to pair again.
    /// Where the library lives, its own collector connects again by itself.
    var collectorRefused: Bool {
        guard state.mode != "home", !state.usesLibraryOnly, let local = api?.connection.collectorDeviceId else { return false }
        return devices.contains { $0.id == local && ($0.needsPairing == true || $0.revokedAt != nil) }
    }

    var localCollectionIdentityReady: Bool {
        guard sourcesLoaded else { return false }
        guard !state.usesLibraryOnly else { return true }
        guard api?.connection.collectorDeviceId != nil, !collectorRefused else { return false }
        guard !localCollectionSources.isEmpty else { return true }
        return devices
            .contains { $0.id == api?.connection.collectorDeviceId && $0.revokedAt == nil && $0.needsPairing != true && $0.online == true }
    }

    var startupRepairRequired: Bool {
        !state.canOpenLibrary && state.retired != true && failure != nil &&
            [.disabled, .approvalRequired].contains(automaticStartup.status)
    }

    var requiredSetupReady: Bool {
        state.canOpenLibrary && state
            .encrypted == true && installationIdentityReady && nativeOwnerReady && applicationInstallationCurrent &&
            backgroundStartupBlock ==
            nil && automaticStartup
            .ready &&
            (state.mode != "home" || (serverPower.satisfied && homeServices.storage == .ready && homeServices.route == .ready)) &&
            sourceAccessReady && localCollectionIdentityReady && sourceConnectionsReady
    }

    var requiredSetupNeedsAction: Bool {
        backgroundStartupBlock != nil || applicationOwnership?.installation == .recoveredVersionInstallNeeded ||
            [.disabled, .approvalRequired, .unavailable].contains(automaticStartup.status) ||
            (state.mode == "home" && serverPower.needsPerson) ||
            (state.mode == "home" && (homeServices.storage == .blocked || homeServices.storage == .unavailable ||
                    homeServices.route == .unavailable)) ||
            collectionAccess.flows.values
            .contains { $0.memberAccessProblem || $0.unresolvedDenial || [.denied, .unavailable, .unsupported].contains($0.shownState) } ||
            (sourcesLoaded && !localSourceDescriptorsReady) ||
            sourceConnections == .needsAction ||
            (sourcesLoaded && collectorPairingDelayed && awaitingCollectorIdentity) ||
            collectorRefused ||
            (sourcesLoaded && collectionHealth.loaded && !awaitingCollectorIdentity && !localCollectionIdentityReady) ||
            sourceCheckFailed
    }

    var sourceCheckFailed: Bool {
        sourceMetadataFailure != nil || (sourcesLoaded && !localCollectionSources.isEmpty && collectionHealth.failure != nil)
    }

    /// The library, kept on another computer, does not answer. Nothing on this Mac can put that right.
    var awaitsOtherComputer: Bool {
        state.mode == "joined" && sourceMetadataFailure != nil && libraryUnanswered
    }

    enum SourceConnections: Equatable { case checking, ready, needsAction }
    var sourceConnectionsReady: Bool { sourceConnections == .ready }

    var sourceConnections: SourceConnections { sourceCheck.connections }

    /// What the banner and the checklist say about the sources that need the person.
    var sourcesNeedingYou: String {
        sourceCheck.needing > 1 ? "\(sourceCheck.needing) sources need you" : "A source needs you"
    }

    private var sourceCheck: (connections: SourceConnections, needing: Int) {
        let sources = localCollectionSources
        guard !sources.isEmpty else { return (.ready, 0) }
        guard collectionHealth.loaded, collectionHealth.failure == nil,
              let local = api?.connection.collectorDeviceId else { return (.checking, 0) }
        var result = SourceConnections.ready
        var needing = 0
        for source in sources {
            let report = collectionHealth.statuses[source.id]
            let members = report?.members ?? []
            let own = members.isEmpty ? report : members.first(where: { $0.deviceId == local })
            if collectionHealth.awaitingActivation.contains(source.id), own?.needsAttention != true,
               own == nil || own?.state == "paused" {
                // Keep checking other members: a pending activation must not mask a known failure.
                result = .checking
                continue
            }
            guard let own,
                  own.deviceId == local || DesktopSourceActionPolicy(source: source, devices: devices).members == [local],
                  !own.needsAttention, ["idle", "syncing", "synced", "completed", "auth-expiring"].contains(own.state)
            else {
                needing += 1
                continue
            }
        }
        return (needing > 0 ? .needsAction : result, needing)
    }

    private(set) var sourcesLoaded = false
    var sources: [DesktopSource] = []
    /// Documents deleted here, which lists read before that leave out at once.
    private(set) var deletedDocuments: Set<String> = []
    var sourceRemovals: [DesktopPendingSourceRemoval] = []
    var devices: [DesktopDevice] = []
    var descriptors: [DesktopDescriptor] = []
    private(set) var localDescriptors: [DesktopDescriptor] = []
    private(set) var modelConfigurationRevision = 0
    private var observedAnswerAssignment: ResolvedAssignment?
    private var observedAnswerDisplay: ModelDisplay?
    private let runtime: RuntimeBridge
    private var startupTask: Task<Void, Never>?
    private var startupGeneration = UUID()
    private var startupCancellationTask: Task<Void, Never>?
    private var shutdownTask: Task<Void, Error>?
    private struct VerifiedReadScope {
        let installationId: String
        let connection: DesktopConnection
    }

    private var verifiedReadScope: VerifiedReadScope?
    private var configuredConnection: DesktopConnection?
    private var replyWaiter: DesktopBridgeReplyWaiter?

    init(
        startRuntime: Bool = true,
        runtimeBridge: RuntimeBridge? = nil,
        automaticStartup: DesktopAutomaticStartup? = nil,
        serverPower: DesktopMacServerPowerFlow? = nil,
        nativeOwnerVerified: Bool = false,
        monitorPrerequisites: Bool? = nil,
        monitoringIntervals: DesktopPrerequisiteMonitor.Intervals = .init(),
        monitoringNotifications: NotificationCenter = .default,
        setupMemory: DesktopSetupMemory? = nil,
        safariCapture: DesktopSafariCapture? = nil
    ) {
        // Only the app's own store remembers setup across launches; tests and previews start clean.
        allowsScheduledUpdates = startRuntime && runtimeBridge == nil && !nativeOwnerVerified && DesktopUpdateSchedule.enabled
        accessSettingsVisit = DesktopAccessSettingsVisit(defaults: startRuntime && runtimeBridge == nil ? .standard : nil)
        self.setupMemory = setupMemory ?? DesktopSetupMemory(defaults: startRuntime ? .standard : nil)
        self.allowsAutomaticStartup = startRuntime && automaticStartup == nil
        recoversRuntime = startRuntime
        self.automaticStartup = automaticStartup ?? DesktopAutomaticStartup()
        self.serverPower = serverPower ?? DesktopMacServerPowerFlow()
        self.safariCapture = safariCapture ?? DesktopSafariCapture()
        runtime = runtimeBridge ?? RuntimeBridge()
        nativeOwnerReady = nativeOwnerVerified
        injectedNativeOwner = nativeOwnerVerified
        applicationInstallationCurrent = nativeOwnerVerified
        replyWaiter = DesktopBridgeReplyWaiter { [weak self] name, params in
            guard let self else { throw DesktopBridgeReplyWaiter.Failure("Reopen Omnesis to continue.") }
            if let blocked = self.runtimeCleanupFailure { throw DesktopBridgeReplyWaiter.Failure(blocked) }
            guard self.requests.canSubmit(name), !self.cleaningUpdateInstaller, !self.cancellingStartup, !self.shuttingDownRuntime else {
                throw DesktopBridgeReplyWaiter.Failure("Wait for the current operation to finish, then try again.")
            }
            let id = try self.runtime.send(name, params: params)
            self.requests.submitted(id: id, command: name)
            return id
        }
        runtime.onEnvelope = { [weak self] in self?.receive($0) }
        runtime.onApplicationOwnership = { [weak self] evidence in
            guard let self else { return }
            applicationOwnership = evidence
            refreshApplicationInstallation()
            if !applicationInstallationCurrent {
                automaticStartupTask?.cancel()
                automaticStartupTask = nil
                startupInstallation = nil
                self.automaticStartup.bindInstallation(nil)
            }
        }
        runtime.onStartupBlocked = { [weak self] block in
            self?.backgroundStartupBlock = block
            self?.nativeOwnerReady = block == nil
            self?.automaticStartup.refresh()
        }
        runtime.onStartupStep = { [weak self] step in
            guard let self, launchingRuntime else { return }
            startupStep = step
        }
        runtime.onFailure = { [weak self] message in self?.runtimeLost(message) }
        runtime.onOrderlyEnd = { [weak self] in self?.handOverRuntime() == true }
        collectionHealth.onUpdate = { [weak self] in self?.applyCollectionHealthEvidence() }
        if monitorPrerequisites ?? startRuntime {
            prerequisiteMonitor = DesktopPrerequisiteMonitor(
                store: self,
                intervals: monitoringIntervals,
                notifications: monitoringNotifications
            )
        }
        approvals.pollsAutomatically = startRuntime
        approvals.showDestination = { [weak self] in self?.destination = $0 }
        self.safariCapture.isLive = startRuntime
        if startRuntime { start() }
    }

    // MARK: A lost background service

    /// The background service ended by itself and has not come back yet.
    private(set) var runtimeIsLost = false
    /// How long to wait before each attempt to bring it back. A service that keeps ending is left for the person.
    @ObservationIgnored var recoveryDelays: [Duration] = [.seconds(1), .seconds(5), .seconds(15)]
    @ObservationIgnored var recoversRuntime: Bool
    @ObservationIgnored private var recoveries: [Date] = []
    @ObservationIgnored private var recoveryTask: Task<Void, Never>?
    private static let recoveryPeriod: TimeInterval = 10 * 60

    var canReopenRuntime: Bool {
        runtimeIsLost && !launchingRuntime && !cancellingStartup && !shuttingDownRuntime && runtimeCleanupFailure == nil
    }

    private func runtimeLost(_ message: String) {
        // A connection that ends while it is being opened is reported by the start that opened it.
        guard !launchingRuntime else { return runtimeControlClosed(message, reportFailure: true) }
        runtimeIsLost = true
        let recovers = scheduleRecovery()
        runtimeControlClosed(message, reportFailure: !recovers)
    }

    /// Between two services that take over in a row, when the reason does not go away.
    @ObservationIgnored var handOverPause: Duration = .seconds(60)
    @ObservationIgnored private var handedOverAt: ContinuousClock.Instant?

    /// A service that could not start says why, and ends in good order once it could. Another one takes
    /// over, and the reason stays on screen until that one has answered.
    private func handOverRuntime() -> Bool {
        guard !launchingRuntime, !cancellingStartup, !shuttingDownRuntime, runtimeCleanupFailure == nil,
              state.phase == .error, state.connection == nil else { return false }
        let reason = state
        runtimeIsLost = true
        runtimeControlClosed("Omnesis is starting again. Try again in a moment.", reportFailure: false)
        state = reason
        let now = ContinuousClock.now
        let next = handedOverAt.map { max($0.advanced(by: handOverPause), now) } ?? now
        handedOverAt = next
        recoveryTask?.cancel()
        recoveryTask = Task { [weak self] in
            do { try await Task.sleep(until: next, clock: .continuous) } catch { return }
            guard let self, canReopenRuntime else { return }
            start()
        }
        return true
    }

    /// Asks again whether what stopped Omnesis is gone.
    func checkAgain() {
        if canReopenRuntime {
            failure = nil
            start()
        } else { command("status") }
    }

    /// Asks which folder holds a new library, starting at the current choice; nil when cancelled.
    @ObservationIgnored var chooseLibraryParent: @MainActor (URL?) -> URL? = { current in
        let panel = NSOpenPanel()
        panel.message = "Choose a folder on a local APFS disk. Keep the disk connected while Omnesis is running."
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.directoryURL = current
        return panel.runModal() == .OK ? panel.url : nil
    }

    // MARK: A library whose disk is gone

    @ObservationIgnored var missingLibrary: () -> URL? = { DesktopLibraryLocation.missing() }
    @ObservationIgnored var missingLibraryChecks: Duration = .seconds(5)
    @ObservationIgnored var leaveLibrary: @MainActor () async throws -> Void = {
        try await DesktopBackgroundObserver.quitHelper()
        try DesktopLibraryLocation.leaveMissing()
    }

    /// The service can't start without the library's folder, so this Mac says so itself and starts it
    /// as soon as the disk is back.
    private func waitForMissingLibrary(_ folder: URL) {
        runtimeIsLost = true
        state = DesktopState(
            phase: .error,
            message: "Omnesis can’t find your library. If it is on an external disk, connect that disk, then try again.",
            folder: folder.path,
            libraryMissing: true
        )
        recoveryTask?.cancel()
        recoveryTask = Task { [weak self] in
            while let self, missingLibrary() != nil {
                do { try await Task.sleep(for: missingLibraryChecks) } catch { return }
            }
            guard !Task.isCancelled, let self, canReopenRuntime else { return }
            start()
        }
    }

    /// Starts again on a Mac whose library was on a disk that is lost.
    func leaveMissingLibrary() {
        guard state.libraryMissing == true, !busy else { return }
        failure = nil
        start(leavingLibrary: true)
    }

    private func scheduleRecovery() -> Bool {
        // The end of a removal or an update is not something to undo by starting again.
        let expected = state.retired == true || presentRemoval || removalPlan != nil || state.pending != nil ||
            applyingUpdate || applyingReplacement || relaunchAfterUpdate || awaitingUpdateRelaunch
        let now = Date()
        recoveries.removeAll { now.timeIntervalSince($0) > Self.recoveryPeriod }
        guard recoversRuntime, !expected, !cancellingStartup, !shuttingDownRuntime, runtimeCleanupFailure == nil,
              recoveries.count < recoveryDelays.count else { return false }
        let delay = recoveryDelays[recoveries.count]
        recoveries.append(now)
        recoveryTask?.cancel()
        recoveryTask = Task { [weak self] in
            do { try await Task.sleep(for: delay) } catch { return }
            guard let self, canReopenRuntime else { return }
            start()
        }
        return true
    }

    /// Answers the strip above an open library: brings a lost background service back, or just closes the strip.
    func dismissFailure() {
        let reopens = canReopenRuntime
        failure = nil
        if reopens { start() }
    }

    private func runtimeControlClosed(_ message: String, reportFailure: Bool) {
        nativeOwnerReady = false
        applicationOwnership = nil
        applicationInstallationCurrent = false
        automaticStartupTask?.cancel()
        automaticStartupTask = nil
        startupInstallation = nil
        self.automaticStartup.bindInstallation(nil)
        recoveryDraft = nil
        interaction = nil
        if accountProgress?.waitsOnBrowser == true { closeAccountPage() }
        accountProgress = nil
        cancelledSignIn = nil
        cancelledSetup = nil
        setupProgress = nil
        replyWaiter?.failAll(message)
        resetUpdateObservation()
        if reportFailure { failure = message }
        requests = BridgeCommandTracker()
        statusTask?.cancel()
        statusTask = nil
        if canRetainVerifiedReads() {
            // A stopped control channel does not revoke this already verified HTTP read connection.
            backgroundStartupBlock = backgroundStartupBlock ?? .helperUnavailable
            return
        }
        configuredConnection = nil
        api = nil
        sources = []
        sourceRemovals = []
        devices = []
        descriptors = []
        state = DesktopState(
            phase: .waiting,
            mode: state.mode,
            message: message,
            homeName: state.homeName,
            retired: state.retired,
            retirement: state.retirement
        )
        stateReported = false
    }

    private func recordRuntimeCleanupFailure() {
        let message = BridgeLaunchError.cleanupUnconfirmed.localizedDescription
        runtimeCleanupFailure = message
        failure = message
        if !canRetainVerifiedReads() {
            state = DesktopState(
                phase: .error,
                mode: state.mode,
                message: message,
                homeName: state.homeName,
                retired: state.retired,
                retirement: state.retirement
            )
        }
    }

    func stopPrerequisiteMonitoring() async {
        let monitor = prerequisiteMonitor
        prerequisiteMonitor = nil
        await monitor?.stop()
    }

    func cancelPrerequisiteMetadata() {
        metadataGeneration = UUID()
        metadataTask?.cancel()
        metadataTask = nil
        metadataTaskID = UUID()
        sourcesLoaded = false
    }

    func applyCollectionHealthEvidence() {
        guard collectionHealth.loaded, collectionHealth.failure == nil else { return }
        for report in collectionHealth.statuses.values {
            let members = report.members ?? []
            for member in members.isEmpty ? [report] : members {
                if !collectionHealth.awaitingActivation.contains(member.sourceId),
                   ["synced", "completed"].contains(member.state), !member.needsAccessRecovery {
                    for flow in collectionAccess.flows.values
                        where flow.target?.sourceId == member.sourceId && flow.target?.deviceId == member.deviceId {
                        flow.observeSuccessfulCollection()
                    }
                }
                guard let evidence = member.remediation?.access, evidence.status == "denied",
                      evidence.target == "unverified" else { continue }
                for flow in collectionAccess.flows.values
                    where flow.target?.sourceId == member.sourceId && flow.target?.deviceId == member.deviceId {
                    flow.observeDenial(scopeDigest: evidence.scopeDigest, checkedAt: evidence.checkedAt)
                }
            }
        }
    }

    func releaseErasedHelper() async throws {
        guard state.retired == true, let selected = runtime.selectedRuntime else {
            throw DesktopDataUsageLease.Failure.blocked
        }
        // Unregistering the login item may already have stopped the helper. Establish a
        // verified idle owner in either case, then release it through the signed channel.
        try await DesktopBackgroundObserver.ensureRunning(appBundle: Bundle.main.bundleURL, runtime: selected)
        try await DesktopBackgroundRebind.releaseAfterErase(epoch: selected.lastPathComponent)
    }

    func prepareHome(in parent: URL?) {
        guard !busy, state.phase == .welcome || state.phase == .chooseHome else { return }
        guard let parent else { createHome()
            return
        }
        guard let epoch = runtime.runtimeEpoch else { return }
        start(selecting: parent, epoch: epoch)
    }

    private func createHome() {
        command("prepare", params: ["mode": .string("home"), "name": .string(Host.current().localizedName ?? "My Mac")])
    }

    func start() { start(selecting: nil) }

    private func start(selecting parent: URL? = nil, epoch: String? = nil, leavingLibrary: Bool = false) {
        if let blocked = runtimeCleanupFailure { failure = blocked
            return
        }
        guard !launchingRuntime, !cancellingStartup, !shuttingDownRuntime else { return }
        let reopening = runtimeIsLost
        recoveryTask?.cancel()
        recoveryTask = nil
        let generation = UUID()
        startupGeneration = generation
        launchingRuntime = true
        startupStep = nil
        startupCancelled = false
        startupTask = Task {
            defer {
                if startupGeneration == generation { launchingRuntime = false
                    startupStep = nil
                    startupTask = nil
                }
            }
            do {
                var selectionFailed = false
                if let parent, let epoch {
                    statusTask?.cancel()
                    statusTask = nil
                    try await runtime.disconnectAndJoin()
                    try Task.checkCancellation()
                    requests = BridgeCommandTracker()
                    do {
                        try await DesktopBackgroundRebind.releaseForLocationChange(epoch: epoch)
                        try Task.checkCancellation()
                        try DesktopLibraryLocation.select(parent: parent)
                    } catch {
                        try Task.checkCancellation()
                        selectionFailed = true
                    }
                }
                if leavingLibrary {
                    statusTask?.cancel()
                    statusTask = nil
                    // The service holds on to the library it was started for.
                    try await runtime.disconnectAndJoin()
                    try Task.checkCancellation()
                    requests = BridgeCommandTracker()
                    try await leaveLibrary()
                    try Task.checkCancellation()
                    setupMemory.clear()
                    state = DesktopState(phase: .welcome)
                }
                if let folder = missingLibrary() {
                    guard startupGeneration == generation else { return }
                    return waitForMissingLibrary(folder)
                }
                // The connection that ended is still closing; a new one waits for it.
                if reopening { try await runtime.disconnectAndJoin() }
                _ = try DesktopLibraryLocation.selectedParent()
                try await runtime.start()
                try Task.checkCancellation()
                guard startupGeneration == generation, !cancellingStartup, !shuttingDownRuntime else { return }
                runtimeIsLost = false
                if parent != nil, !selectionFailed { createHome() }
                else { command("status") }
                if selectionFailed {
                    failure = "Choose a writable folder without an existing Omnesis Library, then try again."
                }
                startStatusUpdates()
            } catch is CancellationError {
                guard startupGeneration == generation, !cancellingStartup, !shuttingDownRuntime else { return }
                failure = "Startup was cancelled. Choose Try Again when you’re ready."
            } catch {
                guard startupGeneration == generation, !cancellingStartup, !shuttingDownRuntime else { return }
                automaticStartup.refresh()
                if leavingLibrary, state.libraryMissing == true {
                    runtimeIsLost = true
                    failure = error.localizedDescription
                    return
                }
                if reopening, scheduleRecovery() { return }
                failure = error.localizedDescription
            }
        }
    }

    func cancelStartup() async {
        if let pending = startupCancellationTask { await pending.value
            return
        }
        guard launchingRuntime, !shuttingDownRuntime else { return }
        let generation = startupGeneration
        let starting = startupTask
        let status = statusTask
        cancellingStartup = true
        automaticStartupTask?.cancel()
        automaticStartupTask = nil
        startupInstallation = nil
        automaticStartup.bindInstallation(nil)
        statusTask = nil
        status?.cancel()
        starting?.cancel()
        runtime.disconnect()
        runtimeControlClosed("Omnesis is closing its background connection.", reportFailure: false)
        let cancellation = Task { [self] in
            defer {
                if startupGeneration == generation { cancellingStartup = false
                    startupCancellationTask = nil
                }
            }
            await starting?.value
            await status?.value
            do { try await runtime.disconnectAndJoin() }
            catch {
                if startupGeneration == generation { recordRuntimeCleanupFailure() }
                return
            }
            guard startupGeneration == generation, !shuttingDownRuntime else { return }
            requests = BridgeCommandTracker()
            configuredConnection = nil
            api = nil
            sources = []
            sourceRemovals = []
            devices = []
            descriptors = []
            interaction = nil
            state = DesktopState(phase: .welcome)
            startupCancelled = true
        }
        startupCancellationTask = cancellation
        await cancellation.value
    }

    /// Joins this presentation's control channel and monitors, not the independent daemon.
    func shutdownRuntime() async throws {
        if let blocked = runtimeCleanupFailure { throw DesktopBridgeReplyWaiter.Failure(blocked) }
        if let shutdownTask { try await shutdownTask.value
            return
        }
        shuttingDownRuntime = true
        let generation = startupGeneration
        let starting = startupTask
        let cancelling = startupCancellationTask
        let status = statusTask
        statusTask = nil
        status?.cancel()
        starting?.cancel()
        runtime.disconnect()
        runtimeControlClosed("Omnesis is closing its background connection.", reportFailure: false)
        let shutdown = Task { [self] in
            do {
                await starting?.value
                await cancelling?.value
                await status?.value
                try await runtime.disconnectAndJoin()
                guard startupGeneration == generation else { throw CancellationError() }
                await stopPrerequisiteMonitoring()
            } catch {
                if startupGeneration == generation {
                    recordRuntimeCleanupFailure()
                    shuttingDownRuntime = false
                    shutdownTask = nil
                }
                throw error
            }
        }
        shutdownTask = shutdown
        try await shutdown.value
    }

    /// Stops setting up the library or getting search ready. What was already done stays done.
    func cancelSetup() {
        guard busy else { return }
        let request = pendingSetup
        command("cancel")
        if failure == nil { cancelledSetup = request }
    }

    func command(_ name: String, params: [String: BridgeValue] = [:]) {
        if let blocked = runtimeCleanupFailure { failure = blocked
            return
        }
        guard !cancellingStartup, !shuttingDownRuntime, requests.canSubmit(name) else { return }
        if name == "cancel" { updateInteractionTask?.cancel() }
        if name.hasPrefix("update") { updateProgress = nil
            updatePlatformFailure = nil
        }
        failure = nil
        refusedStep = nil
        do {
            let id = try runtime.send(name, params: params)
            requests.submitted(id: id, command: name)
        } catch { failure = error.localizedDescription }
    }

    /// Removes Omnesis from this Mac as the person agreed. Throws when opening at login cannot be turned
    /// off; a removal that does not go ahead turns it on again.
    func remove(erase: Bool, confirmation: String) throws {
        try automaticStartup.turnOffForRemoval()
        command("remove", params: ["eraseData": .bool(erase), "confirmationId": .string(confirmation)])
        if requests.pendingID(for: "remove") == nil { restoreStartupAfterFailedRemoval() }
    }

    private func restoreStartupAfterFailedRemoval() {
        Task { await automaticStartup.restoreAfterFailedRemoval() }
    }

    /// Repeats a request on the person's behalf while a screen waits by itself. Nothing is sent while
    /// another request, a question or startup is in progress, and a background service that is not
    /// running yet is not a failure: waiting is the expected state, and the next attempt asks again.
    /// A broken control channel still reports itself through the runtime's own failure callback.
    @discardableResult func commandAutomatically(_ name: String) -> Bool {
        guard runtimeCleanupFailure == nil, !busy, interaction == nil, requests.canPoll else { return false }
        do {
            let id = try runtime.send(name)
            requests.submitted(id: id, command: name)
            return true
        } catch BridgeLaunchError.notRunning {
            return false
        } catch { failure = error.localizedDescription
            return false
        }
    }

    private func startStatusUpdates() {
        guard statusTask == nil, runtimeCleanupFailure == nil, !cancellingStartup, !shuttingDownRuntime else { return }
        statusTask = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                guard let self else { return }
                guard self.runtimeCleanupFailure == nil, !self.cancellingStartup, !self.shuttingDownRuntime, self.interaction == nil,
                      self.requests.canPoll else { continue }
                do {
                    let id = try self.runtime.send("status")
                    self.requests.submitted(id: id, command: "status")
                } catch { self.failure = error.localizedDescription }
            }
        }
    }

    private func rememberVerifiedReads() {
        guard nativeOwnerReady, backgroundStartupBlock == nil, originAllowsReads(state), state.canOpenLibrary, installationIdentityReady,
              let identity = state.installationId, let connection = state.connection, api?.connection == connection else { return }
        verifiedReadScope = VerifiedReadScope(installationId: identity, connection: connection)
    }

    private func originAllowsReads(_ proposed: DesktopState) -> Bool {
        guard let evidence = applicationOwnership else { return injectedNativeOwner }
        return evidence.state == .verified && evidence.installationId != nil && evidence.installationId == proposed.installationId
    }

    private func refreshApplicationInstallation() {
        guard let evidence = applicationOwnership else { applicationInstallationCurrent = injectedNativeOwner
            return
        }
        applicationInstallationCurrent = originAllowsReads(state) && evidence.installation == .current &&
            evidence.presentation == .installedOrigin && evidence.originEpoch == evidence.codeEpoch
    }

    private func canRetainVerifiedReads(proposed: DesktopState? = nil) -> Bool {
        guard let scope = verifiedReadScope, state.canOpenLibrary,
              state.installationId == scope.installationId, state.connection == scope.connection,
              api?.connection == scope.connection else { return false }
        guard let proposed else { return true }
        return proposed.retired != true && proposed.installationId == scope.installationId && proposed.connection == scope.connection
    }

    private func invalidateVerifiedReads(proposed: DesktopState? = nil) {
        verifiedReadScope = nil
        configuredConnection = nil
        api = nil
        state = DesktopState(
            phase: .waiting,
            mode: proposed?.mode ?? state.mode,
            homeName: state.homeName,
            retired: proposed?.retired ?? state.retired,
            retirement: proposed?.retirement ?? state.retirement
        )
        // This placeholder revokes reads. It is not a status report from a remote library.
        stateReported = false
    }

    private func receive(_ envelope: BridgeEnvelope) {
        if let id = postUpdateStatusID, id == envelope.id { postUpdateStatusID = nil }
        // The progress end and the Cancel acknowledgement can both precede the original connect reply.
        let cancelled = envelope.id != nil && envelope.id == cancelledSignIn?.request
        if cancelled { cancelledSignIn = nil }
        let stoppedSetup = envelope.id != nil && envelope.id == cancelledSetup
        if stoppedSetup {
            cancelledSetup = nil
            setupProgress = nil
        }
        if let next = envelope.state ?? envelope.result, next.canOpenLibrary,
           backgroundStartupBlock != nil || !nativeOwnerReady || !originAllowsReads(next) {
            let message = "Finish the required background connection or recovery before confirming this Mac’s setup."
            if !canRetainVerifiedReads(proposed: next) { invalidateVerifiedReads(proposed: next) }
            if let id = envelope.id { requests.completed(id: id) }
            replyWaiter?.failAll(message)
            failure = message
            return // A blocked new projection cannot open a different library or certify setup.
        }
        let delivered = replyWaiter?.receive(envelope) == true
        let command = envelope.id.flatMap { requests.command(for: $0) }
        // The restore page presents a rejected file or recovery code inline. Leave unrelated
        // failures intact, including any apply, recovery or cleanup failure.
        let rejectedBackup = delivered && envelope.ok == false &&
            ((command == "restoreImport" && envelope.error?.code == "RESTORE_SELECTION_REFUSED") ||
                (command == "restorePreview" &&
                    ["RESTORE_PREVIEW_REFUSED", "RESTORE_BACKUP_DAMAGED"].contains(envelope.error?.code)))
        // The reset says beside its button that it could not be prepared.
        let unpreparedReset = delivered && command == "removePreview"
        let scheduled = command == "updateCheck" && envelope.id == scheduledCheck?.id ? scheduledCheck : nil
        if let scheduled {
            scheduledCheck = nil
            guard scheduled.schedule === updateSchedule, scheduled.context === apiContext, readyForScheduledUpdates else {
                scheduled.schedule.record(nil, now: Date())
                requests.completed(id: scheduled.id)
                return
            }
        }
        if command == "updateCheck" {
            releaseChecked = envelope.ok == true && envelope.update?.verified == true
            updateSchedule?.record(releaseChecked ? envelope.update : nil, now: Date())
        }
        let expectedCancellation = envelope.ok == false && envelope.error?.code == "CANCELLED" &&
            (stoppedSetup || cancelled && command == "connect")
        let automaticCancellation = installingAutomatically && command == "updateApply" &&
            envelope.error?.code == "CANCELLED" && updatePlatformFailure == nil
        if let error = envelope.error, !expectedCancellation, !automaticCancellation, !rejectedBackup, !unpreparedReset, scheduled == nil {
            // A refused platform step says why; the runtime only reports that it was cancelled.
            failure = command?.hasPrefix("update") == true ? updatePlatformFailure ?? error.message : error.message
            // The page that offers to sign in again keeps its button, and says why this sign-in did not work.
            if command == "connect", state.needsPairingRepair { refusedStep = failure }
            if command == "updateStatus" {
                updateStatusNeedsRetry = true
                updateStatusFailure = failure
            }
        }
        if let id = envelope.id { requests.completed(id: id) }
        let automaticApply = command == "updateApply" && installingAutomatically
        if automaticApply { installingAutomatically = false }
        if command == "updateApplyCurrent" { replacementAttempted = true }
        if envelope.ok == false, command == "updateApply" || command == "updateApplyCurrent" {
            // Cancellation or a failed switch may already have advanced the journal.
            // Read the new action without replaying the switch or losing its error.
            update = nil
            updateStatusRequested = false
            updateStatusAttempts = 0
            updateStatusNeedsRetry = false
            relaunchAfterUpdate = false
        }
        if envelope.ok == true, command == "restart", envelope.result?.canOpenLibrary == true {
            restartGeneration += 1
        }
        if envelope.ok == true, let command, command.hasPrefix("recovery") {
            switch command {
            case "recoveryImport":
                guard let outcome = envelope.recoveryImportOutcome, outcome.verified else {
                    failure = "Omnesis could not verify recovery. Keep your recovery file and try again."
                    recoveryImportFailure = failure
                    return
                }
                recoveryImportOutcome = outcome
            case "recoveryStatus":
                recoveryStatus = envelope.recoveryStatus
                if recoveryStatus == nil { failure = "Omnesis could not check recovery protection." }
            case "recoveryPrepare":
                recoveryDraft = envelope.recoveryDraft
                recoverySaved = false
                if recoveryDraft == nil { failure = "Omnesis could not prepare recovery protection." }
            case "recoveryCommit":
                recoverySaved = envelope.recoveryCommit?.saved == true
                if recoverySaved { recoveryDraft = nil }
                else { failure = "Omnesis could not confirm that recovery protection was saved." }
            case "recoveryCancel": recoveryDraft = nil
            default: break
            }
        }
        if command == "recoveryImport", envelope.ok == false {
            failure = "Recovery was not completed. Unlock your Mac, check that the recovery file and code belong to this library, and try again. Keep your recovery file and code."
            recoveryImportFailure = failure
        }
        if command == "remove", envelope.ok == false {
            removalPlan = nil
            restoreStartupAfterFailedRemoval()
        }
        if envelope.ok == true, command == "removePreview" {
            guard let plan = envelope.removalPlan else { failure = "Omnesis could not review this removal. Try again."
                return
            }
            removalPlan = plan
        }
        if envelope.ok == true, command == "remove" {
            guard let outcome = envelope.removalOutcome else { failure = "Omnesis could not confirm the removal outcome. Keep the app and try again."
                return
            }
            automaticStartupTask?.cancel()
            automaticStartupTask = nil
            startupInstallation = nil
            automaticStartup.bindInstallation(nil)
            automaticStartup.removalFinished()
            removalOutcome = outcome
            removalPlan = nil
            configuredConnection = nil
            api = nil
            sources = []
            sourceRemovals = []
            devices = []
            descriptors = []
            unsent = nil
            safariCapture.forget()
            state = DesktopState(phase: .waiting, message: outcome.message, retired: true)
        }
        if let command, command.hasPrefix("update"), envelope.ok == true {
            if let update = envelope.update, update.verified {
                self.update = update
                if update.phase == .resumed, let version = update.targetVersion { updateSchedule?.preventRetry(version) }
                if command == "updateStatus" {
                    updateStatusNeedsRetry = false
                    if failure == updateStatusFailure { failure = nil }
                    updateStatusFailure = nil
                }
                if update.phase == .installerOpened, relaunchAfterUpdate { reopenAsNewVersion(automatic: automaticApply) }
            } else { update = nil
                if command == "updateStatus" { updateStatusNeedsRetry = true }
                failure = "Omnesis could not verify the update response. Check its status again before continuing."
                if command == "updateStatus" { updateStatusFailure = failure }
            }
        }
        if let prompt = envelope.interaction {
            if prompt.kind == "desktopUpdateProgress" {
                if let progress = DesktopUpdateProgress(prompt.payload) {
                    updateProgress = progress
                    if installingAutomatically, [.download, .verify, .prepare, .pause, .backup].contains(progress.stage),
                       !readyForScheduledUpdates || !DesktopUpdateSchedule.unattended ||
                       ([.pause, .backup].contains(progress.stage) && !canInstallUnattended) {
                        self.command("cancel", params: ["interactionId": .string(prompt.id)])
                        return
                    }
                }
                self.command("respond", params: ["interactionId": .string(prompt.id), "value": .string("continue")])
            } else if DesktopUpdateInteraction.supported.contains(prompt.kind) {
                handleUpdateInteraction(prompt)
            } else if prompt.kind == "ended" {
                // A finished connection stays up until setup moves past the account step.
                if accountProgress?.id == prompt.id, accountProgress?.finished != true {
                    accountProgress = nil
                    closeAccountPage()
                }
                if interaction?.id == prompt.id { interaction = nil }
                if setupProgress?.id == prompt.id { setupProgress = nil }
            } else if prompt.kind == "setupProgress" {
                // A malformed report leaves the last one shown rather than a question with no answer.
                if let progress = DesktopSetupProgress(prompt) { setupProgress = progress }
            } else if prompt.kind == "accountConnect" {
                showAccountProgress(prompt)
            } else if prompt.kind == "openBrowser" {
                // A page to look at, not a question: open it and let the operation go on.
                if let url = prompt.url, openBrowser(url) {
                    self.command("respond", params: ["interactionId": .string(prompt.id), "value": .string("continue")])
                } else {
                    let refusal = failure
                    self.command("cancel", params: ["interactionId": .string(prompt.id)])
                    failure = refusal ?? "Omnesis received an invalid link. Try again."
                }
            } else { interaction = prompt }
        }
        if let next = envelope.state ?? envelope.result, !((command ?? "status") == "status" && outlasts(next)) {
            outageSince = nil
            // A recovered status must not leave its old error above the library.
            // A refused step is still news on the page it was asked from.
            if state.phase == .error, next.phase != .error, failure == state.message,
               !stepWasRefused || ![.welcome, .chooseHome, .accountRequired].contains(next.phase) {
                failure = nil
                refusedStep = nil
            }
            // The library has its key again, so the page that asked for the recovery key is done.
            if state.libraryKeyMissing, next.phase != .error { presentRecovery = false }
            state = next.keepingCollecting(from: state)
            if accountProgress?.finished == true, next.phase != .accountRequired { accountProgress = nil }
            let identity = next.canOpenLibrary && next.encrypted == true ? next.installationId : nil
            automaticStartup.bindInstallation(identity)
            if startupInstallation != identity {
                automaticStartupTask?.cancel()
                automaticStartupTask = nil
                startupInstallation = identity
            }
            // A verified owned ready profile is durable evidence of the earlier explicit setup,
            // including an interrupted first launch. The receipt precedes the OS request.
            if allowsAutomaticStartup, applicationInstallationCurrent, automaticStartupTask == nil, let identity {
                automaticStartupTask = Task {
                    await automaticStartup.ensureForExplicitSetup(installationId: identity)
                    if !Task.isCancelled, startupInstallation == identity { automaticStartupTask = nil }
                }
            }
            if requests.canPoll { interaction = nil }
            if next.phase == .error {
                failure = next.message
                if let command, ["connect", "prepare"].contains(command) { refusedStep = next.message }
            }
            if next.canOpenLibrary, let connection = next.connection, connection != configuredConnection {
                configuredConnection = connection
                do {
                    api = try makeAPI(connection)
                    // The prerequisite monitor already starts a read when the API changes.
                    if prerequisiteMonitor == nil { Task { await refreshPrerequisiteMetadata() } }
                } catch { failure = error.localizedDescription
                    configuredConnection = nil
                    api = nil
                }
            } else if !next.canOpenLibrary {
                verifiedReadScope = nil
                configuredConnection = nil
                api = nil
                sources = []
                sourceRemovals = []
                devices = []
                descriptors = []
            }
            rememberVerifiedReads()
        }
        if command == "status", envelope.ok == true, envelope.result != nil { considerScheduledCheck() }
        if let scheduled, envelope.ok == true, let update {
            considerInstallation(update, schedule: scheduled.schedule, context: scheduled.context)
        }
        if let id = heldUpdateCheckID, id == envelope.id {
            heldUpdateCheckID = nil
            // Consume this check once. After a cancellation or failure only a user retry
            // can start another handoff. The runtime verifies the signed app before switching.
            if command == "updateStatus", envelope.ok == true, update?.phase == .applicationReplaced,
               heldForReplacement, !replacementAttempted, failure == nil, !busy, interaction == nil {
                self.command("updateApplyCurrent")
                return
            }
        }
        if command == "updateApplyCurrent", envelope.ok == true, commandAutomatically("status") {
            postUpdateStatusID = requests.pendingID(for: "status")
        }
        continueUpdateAutomatically(after: envelope.ok == true ? command : nil)
    }

    /// Whether the open library stays, with every page as it is, while the computer that keeps it answers
    /// late. A routine check decides this; the outcome of something the person did always applies.
    private func outlasts(_ next: DesktopState) -> Bool {
        guard state.canOpenLibrary, api != nil, next.answersLate, next.mode == nil || next.mode == state.mode,
              next.installationId == nil || next.installationId == state.installationId else { return false }
        let since = outageSince ?? outageClock()
        outageSince = since
        return outageClock() - since < Self.outageAllowance
    }

    static let outageAllowance: Duration = .seconds(45)

    private var readyForScheduledUpdates: Bool {
        allowsScheduledUpdates && nativeOwnerReady && applicationInstallationCurrent && installationIdentityReady &&
            backgroundStartupBlock == nil && runtime.selectedRuntime != nil &&
            askChatSlot?.chat.busy != true && askChatSlot?.chat.opening != true && !sourceDrafts.values.contains(where: { $0.busy }) &&
            updateSchedule?.accepts(state) == true &&
            failure == nil && interaction == nil && accountProgress == nil && setupProgress == nil &&
            activeRestore == nil && !reviewModelsAfterRestore && !presentRecovery && recoveryDraft == nil &&
            !presentRemoval && removalPlan == nil && !presentAccess && !awaitingUpdateRelaunch
    }

    private var canInstallUnattended: Bool {
        guard requiredSetupReady, updateSchedule?.installs == true, DesktopUpdateSchedule.unattended, DesktopUpdateSchedule.writable,
              approvals.waiting.isEmpty, DesktopActionRouter.shared.pending == nil,
              !sourceDrafts.values.contains(where: { !$0.complete }), apiContext?.idleForUpdate == true else { return false }
        if let chat = askChatSlot?.chat, !chat.input.isEmpty || chat.editingRestore != nil { return false }
        return true
    }

    private func considerScheduledCheck() {
        guard allowsScheduledUpdates, applicationInstallationCurrent, installationIdentityReady, state.canOpenLibrary,
              let identity = state.installationId else { return }
        if updateSchedule?.installation != identity {
            updateSchedule = DesktopUpdateSchedule(installation: identity, defaults: .standard)
            if update?.phase == .resumed, let version = update?.targetVersion { updateSchedule?.preventRetry(version) }
        }
        // Discovery occupies the lifecycle bridge while the network replies. Wait until
        // the user switches away. Installation has stricter checks including closed windows.
        guard !NSApp.isActive, !busy, requests.canPoll, readyForScheduledUpdates, let context = apiContext, context.idleForUpdate,
              let schedule = updateSchedule, let update, schedule.due(update, idle: canInstallUnattended, now: Date()),
              commandAutomatically("updateCheck"), let id = requests.pendingID(for: "updateCheck") else { return }
        scheduledCheck = (id, schedule, context)
    }

    private func considerInstallation(_ offer: DesktopUpdatePresentation, schedule: DesktopUpdateSchedule, context: DesktopAPIContext) {
        guard let token = schedule.candidate(offer), let version = offer.targetVersion, DesktopUpdateSchedule.unattended else { return }
        schedule.deferInstallation(now: Date())
        guard !busy, requests.canPoll, canInstallUnattended else { return }
        // Backup and export jobs can outlive the settings page that started them.
        Task {
            struct Job: Decodable { let running: Bool }
            do {
                for path in ["admin/backup/status", "admin/export/status"] {
                    let status: Job = try await context.request("GET", path)
                    guard !status.running else { return }
                }
            } catch { return }
            guard !busy, requests.canPoll, context === apiContext, schedule === updateSchedule, update == offer,
                  readyForScheduledUpdates, canInstallUnattended, schedule.candidate(offer) == token else { return }
            schedule.preventRetry(version)
            command("updateApply", params: ["confirmationId": .string(token)])
            installingAutomatically = requests.pendingID(for: "updateApply") != nil
        }
    }

    private func resetUpdateObservation() {
        scheduledCheck = nil
        releaseChecked = false
        updateSchedule = nil
        installingAutomatically = false
        awaitingUpdateRelaunch = false
        updateInteractionTask?.cancel()
        update = nil
        updateProgress = nil
        updatePlatformFailure = nil
        relaunchAfterUpdate = false
        heldUpdateCheckID = nil
        replacementAttempted = false
        postUpdateStatusID = nil
        updateStatusRequested = false
        updateStatusAttempts = 0
        updateStatusNeedsRetry = false
        if failure == updateStatusFailure { failure = nil }
        updateStatusFailure = nil
        updateInstallationId = nil
        automaticUpdateFinish = nil
    }

    private var heldForReplacement: Bool {
        guard !state.canOpenLibrary, state.retired != true, state.stopped != true,
              state.pending != "restore", activeRestore == nil, !presentRemoval, removalPlan == nil,
              !presentRecovery, accountProgress == nil, setupProgress == nil else { return false }
        return state.pending == "update" || backgroundStartupBlock == .ownerMismatch || backgroundStartupBlock == .originRequired
    }

    /// Failed observations retry on ordinary successful status polls, at most three times per
    /// control-channel lifetime. A reply cannot trigger its own immediate retry loop.
    private func continueUpdateAutomatically(after command: String?) {
        // A restore opens the library and then asks what became of it; a request in between would refuse that question.
        guard activeRestore == nil else { return }
        let ready = state.canOpenLibrary && state.encrypted == true && backgroundStartupBlock == nil
        let held = backgroundStartupBlock == .ownerMismatch || backgroundStartupBlock == .originRequired ||
            (state.pending != nil && state.pending != "restore")
        let retry = command == "status" && updateStatusNeedsRetry && updateStatusAttempts < 3
        if update == nil, !updateStatusRequested || retry, ready || held {
            if commandAutomatically("updateStatus") {
                if heldForReplacement { heldUpdateCheckID = requests.pendingID(for: "updateStatus") }
                updateStatusRequested = true
                updateStatusAttempts += 1
                updateStatusNeedsRetry = false
            }
            return
        }
        guard !busy, interaction == nil,
              let token = DesktopUpdateAutomation.finishConfirmation(update, libraryReady: ready, attempted: automaticUpdateFinish)
        else { return }
        automaticUpdateFinish = token
        Task { await performUpdateCommand("updateFinish", params: ["confirmationId": .string(token)]) }
    }

    func reopenAsNewVersion(automatic: Bool = false) {
        guard !reopeningUpdate else { return }
        relaunchAfterUpdate = false
        reopeningUpdate = true
        Task {
            guard !automatic || DesktopUpdateSchedule.unattended else {
                awaitingUpdateRelaunch = true
                reopeningUpdate = false
                return
            }
            do {
                try await DesktopUpdateInstaller.openReplacedApplication(Bundle.main.bundleURL, activate: !automatic)
                DesktopApplicationTermination.request()
            } catch {
                reopeningUpdate = false
                awaitingUpdateRelaunch = true
                failure = "Omnesis was updated. Quit Omnesis and open it again to finish."
            }
        }
    }

    private func showAccountProgress(_ prompt: RuntimeInteraction) {
        guard let progress = DesktopAccountProgress(prompt, previous: accountProgress) else {
            command("cancel")
            failure = "Omnesis received an invalid sign-in step. Try connecting again."
            return
        }
        // A progress update already in the pipe must not reopen a dismissed sign-in page.
        if cancelledSignIn?.progress == prompt.id { return }
        let leftBrowser = accountProgress?.waitsOnBrowser == true && !progress.waitsOnBrowser
        let changedPage = accountProgress?.waitsOnBrowser == true &&
            (accountProgress?.id != progress.id || accountProgress?.stage.browserURL != progress.stage.browserURL)
        if accountProgress?.id != progress.id { openedAccountPages = [] }
        accountProgress = progress
        if changedPage || progress.finished { closeAccountPage() }
        // macOS can leave its permission question up after the session ends. A person using
        // another device should never have to answer that question just to see their code.
        if !progress.offersOtherDevice, let url = progress.stage.browserURL, openedAccountPages.insert(url).inserted {
            openAccountPageChecked(url)
        }
        if progress.finished { accountConnected = progress }
        // Back from the browser: bring Omnesis forward to show what happens next.
        if leftBrowser || progress.finished { NSApplication.shared.activate() }
    }

    /// A button from a finished step must never open the next step's page.
    func showAccountPage(_ progress: DesktopAccountProgress) {
        guard accountProgress == progress, let url = progress.stage.browserURL else { return }
        openAccountPageChecked(url)
    }

    func cancelAccountConnection(_ progressID: String) {
        guard !cancellingStartup, !shuttingDownRuntime else { return }
        guard let progress = accountProgress, progress.id == progressID, !progress.finished else { return }
        let connection = requests.pendingID(for: "connect")
        guard connection != nil || (progress.intent == .find && requests.pendingID(for: "setCollecting") != nil) else { return }
        // A displayed step has no answer pending. Only its owning operation can end it.
        command("cancel")
        if let connection, failure == nil { cancelledSignIn = (connection, progressID) }
        closeAccountPage()
        accountProgress = nil
    }

    /// An account page must be HTTPS, like any page the app opens.
    private func openAccountPageChecked(_ url: URL) {
        guard url.scheme == "https", url.user == nil, url.password == nil else {
            failure = "Omnesis received an invalid sign-in link. Try starting sign-in again."
            return
        }
        openAccountPage(url)
    }

    func respond(_ value: String, interactionID: String) {
        guard let prompt = interaction, prompt.id == interactionID else { return }
        command("respond", params: ["interactionId": .string(prompt.id), "value": .string(value)])
        answeredSetup = pendingSetup
        interaction = nil
    }

    /// The open question as its page shows it. Going back from the page declines the question, so the
    /// operation that asked ends instead of waiting for an answer that no page can give any more. An
    /// answer clears `interaction` first, so it is never declined here.
    var questionOnPage: RuntimeInteraction? {
        get { interaction }
        set {
            if let newValue { interaction = newValue }
            else if let interaction { cancelInteraction(interaction.id) }
        }
    }

    func cancelInteraction(_ interactionID: String) {
        guard interaction?.id == interactionID else { return }
        command("cancel")
        interaction = nil
    }

    /// Turns collecting on or off for a Mac joined to a library elsewhere. Turning it on may sign this
    /// Mac's collector in; turning it off expects the library's record of the collector already settled.
    /// `reconnect` signs in again a Mac that collects already, under the identity it has.
    func setCollecting(_ collect: Bool, reconnect: Bool = false) async throws {
        // The reply is the new state, which `receive` applies like any other.
        var params: [String: BridgeValue] = ["collect": .bool(collect)]
        if reconnect { params["reconnect"] = .bool(true) }
        _ = try await request("setCollecting", params: params)
    }

    func request(_ name: String, params: [String: BridgeValue] = [:]) async throws -> BridgeValue {
        try Task.checkCancellation()
        if let blocked = runtimeCleanupFailure { throw DesktopBridgeReplyWaiter.Failure(blocked) }
        guard requests.canSubmit(name), !launchingRuntime, !cleaningUpdateInstaller, !cancellingStartup, !shuttingDownRuntime else {
            throw DesktopBridgeReplyWaiter.Failure("Wait for the current operation to finish, then try again.")
        }
        guard let replyWaiter else { throw DesktopBridgeReplyWaiter.Failure("Reopen Omnesis to continue.") }
        if name == "restoreApply" || name == "restoreRecover" {
            configuredConnection = nil
            api = nil
            sources = []
            devices = []
            descriptors = []
            state = DesktopState(phase: .waiting, mode: state.mode, message: "Restoring your library…", homeName: state.homeName)
        }
        return try await replyWaiter.request(name, params: params)
    }

    private func handleUpdateInteraction(_ prompt: RuntimeInteraction) {
        guard let selected = runtime.selectedRuntime else {
            command("cancel", params: ["interactionId": .string(prompt.id)])
            return
        }
        if updateInstaller == nil { updateInstaller = DesktopUpdateInstaller(application: Bundle.main.bundleURL, runtime: selected) }
        guard let installer = updateInstaller else { return }
        updateInteractionTask?.cancel()
        updateInteractionTask = Task {
            do {
                let reply = try await DesktopUpdateInteraction.respond(to: prompt, installer: installer, allowFinder: !installingAutomatically)
                try Task.checkCancellation()
                if reply.relaunch { relaunchAfterUpdate = true }
                command("respond", params: ["interactionId": .string(prompt.id), "value": reply.value])
                if prompt.kind == "openPreviousDesktopApplication" { DesktopApplicationTermination.request() }
            } catch {
                guard !Task.isCancelled else { return }
                updatePlatformFailure = error.localizedDescription
                command("cancel", params: ["interactionId": .string(prompt.id)])
                failure = error.localizedDescription
            }
        }
    }

    func cleanUpUpdateInstaller() async throws {
        if updateInstaller == nil, let selected = runtime.selectedRuntime {
            updateInstaller = DesktopUpdateInstaller(application: Bundle.main.bundleURL, runtime: selected)
        }
        try await updateInstaller?.cleanup()
    }

    func performUpdateCommand(_ name: String, params: [String: BridgeValue] = [:]) async {
        guard !busy else { return }
        if name == "updateFinish" {
            cleaningUpdateInstaller = true
            do { try await cleanUpUpdateInstaller() }
            catch {
                cleaningUpdateInstaller = false
                failure = error.localizedDescription
                return
            }
            cleaningUpdateInstaller = false
        }
        command(name, params: params)
    }

    func forgetDocument(_ id: String) {
        deletedDocuments.insert(id)
    }

    /// Opens a web page after checking it is HTTPS (or plain HTTP on this Mac); false if refused.
    @discardableResult func openBrowser(_ url: URL) -> Bool {
        guard trustsPage(url), url.user == nil, url.password == nil else {
            failure = "Omnesis received an invalid sign-in link. Try starting sign-in again."
            return false
        }
        return open(url)
    }

    /// Opens a link in the browser, or in the app it belongs to, and says so when nothing opened.
    @discardableResult func open(_ url: URL) -> Bool {
        if openURL(url) { return true }
        failure = ["http", "https"].contains(url.scheme?.lowercased())
            ? "Omnesis couldn’t open the page. Check that this Mac has a web browser."
            : "Omnesis couldn’t open this link. Check that the app it belongs to is on this Mac."
        return false
    }

    func observeModelOverview(_ overview: ModelsOverview) {
        let assignment = overview.inference.assignments["agent"]
        let display = overview.assignmentDisplays["agent"]
        guard assignment != observedAnswerAssignment || display != observedAnswerDisplay else { return }
        observedAnswerAssignment = assignment
        observedAnswerDisplay = display
        modelConfigurationRevision += 1
    }

    func sourceDraft(_ descriptor: DesktopDescriptor, api: DesktopAPI) -> DesktopSourceFlow {
        if let draft = sourceDrafts[descriptor.id], draft.api === api, !draft.complete { return draft }
        let draft = DesktopSourceFlow(descriptor: descriptor, api: api)
        draft.isCurrentAPI = isCurrent(draft)
        sourceDrafts[descriptor.id] = draft
        return draft
    }

    /// Whether a source's setup still belongs to the open library.
    func isCurrent(_ draft: DesktopSourceFlow) -> () -> Bool {
        { [weak self, weak draft, weak context = apiContext] in
            guard let self, let draft else { return false }
            return api === draft.api && context?.isCurrent == true
        }
    }

    /// Whether the Sources page still means to show this setup.
    func isChosen(_ draft: DesktopSourceFlow) -> Bool {
        let id = draft.descriptor.id
        return sourceDrafts[id] === draft && (startingSource?.id == id || sourceCatalog?.chosen?.id == id)
    }

    /// Goes on with the same library through the credential it gave this application, keeping the
    /// source that is being set up.
    private func takeOwnCredential(_ connection: DesktopConnection) -> Bool {
        guard let next = try? makeAPI(connection) else { return false }
        let drafts = sourceDrafts, starting = startingSource, chosen = sourceCatalog?.chosen
        sourceDrafts = [:]
        configuredConnection = connection
        api = next
        for draft in drafts.values {
            draft.follow(next)
            draft.isCurrentAPI = isCurrent(draft)
        }
        sourceDrafts = drafts
        startingSource = starting
        sourceCatalog?.chosen = chosen
        // The prerequisite monitor already starts a read when the API changes.
        if prerequisiteMonitor == nil { Task { await refreshPrerequisiteMetadata() } }
        return true
    }

    func refreshPrerequisiteMetadata() async {
        if let metadataTask { await metadataTask.value
            return
        }
        let operation = UUID()
        metadataTaskID = operation
        let task = Task { await refresh(reportFailure: false) }
        metadataTask = task
        await task.value
        if metadataTaskID == operation { metadataTask = nil }
    }

    func refresh(reportFailure: Bool = true) async {
        guard let api else { return }
        let operation = UUID()
        metadataGeneration = operation
        // The current lists stay shown while they are read again; a failed read clears them below.
        do {
            async let sourceRows = api.sourcePage()
            async let deviceRows = api.devices()
            async let sourceTypes = api.descriptors()
            // What the library's sources pushed about themselves names the ones no collector describes;
            // a library that can't say keeps the names it last gave.
            async let pushedMeta = try? api.admin.fetchSourceMeta()
            let result = try await (sourceRows, deviceRows, sourceTypes)
            let meta = await pushedMeta
            guard !Task.isCancelled, self.api === api, metadataGeneration == operation else { return }
            let localSources = result.0.items.filter { source in
                guard let local = api.connection.collectorDeviceId else { return false }
                return source.enabled && DesktopSourceActionPolicy(source: source, devices: result.1).members.contains(local)
            }
            let selectedTypes: [DesktopDescriptor]
            if let local = api.connection.collectorDeviceId, !localSources.isEmpty {
                guard result.1.contains(where: { $0.id == local && $0.revokedAt == nil && $0.needsPairing != true }) else {
                    throw DesktopAPIError.message("Repair this Mac’s collection connection before checking its source settings.")
                }
                selectedTypes = try await api.descriptors(deviceId: local)
                guard !Task.isCancelled, self.api === api, metadataGeneration == operation else { return }
            } else { selectedTypes = [] }
            let scope = try DesktopSourcePermissionContext.digest(sources: result.0.items, devices: result.1, descriptors: selectedTypes)
            sources = result.0.items
            sourceRemovals = result.0.pendingRemovals ?? []
            devices = result.1
            descriptors = result.2
            sourceArtwork.update(descriptors: result.2, sources: result.0.items)
            if let meta { sourceArtwork.apply(meta: meta, for: api) }
            localDescriptors = selectedTypes
            observeCollectorPairing()
            sourcesLoaded = true
            if sourceScopeDigest != scope { sourceScopeDigest = scope
                sourceContextRevision += 1
            }
            sourceMetadataFailure = nil
            libraryUnanswered = false
            retryingInitialMetadata = false
        } catch {
            guard !Task.isCancelled, self.api === api, metadataGeneration == operation else { return }
            // A joined Mac can reach the library before its collector is ready to describe
            // sources. Keep Setup unverified while the monitor retries the first failed read.
            retryingInitialMetadata = !reportFailure && !sourcesLoaded && sourceMetadataFailure == nil && !retryingInitialMetadata
            sourcesLoaded = false
            if retryingInitialMetadata { return }
            libraryUnanswered = error is URLError
            sourceMetadataFailure = "The current source and computer settings could not be checked. Check the library connection and try again."
            if reportFailure { failure = error.localizedDescription }
        }
    }

    /// Reads everything in view again, as it does by itself in a while.
    func refreshLibrary() {
        guard let api, let context = apiContext else { return }
        Task { await refreshPrerequisiteMetadata() }
        Task { await collectionHealth.refresh(api: api) }
        Task { await approvals.refresh(context: context) }
        Task { await askChat(for: context).engine.refreshConversations() }
    }

    /// Shows Settings inside the one window, on `tab` when given.
    func openSettings(_ tab: String? = nil) {
        if let tab { settingsTab = tab }
        if state.canOpenLibrary { destination = .settings } else { presentSettings = true }
    }

    /// Whether this Mac collects, in Settings › General.
    func openCollecting() {
        openSettings("general")
        showCollecting = true
    }

    func openPortal() {
        command("openPortal")
    }

    static func preview(phase: DesktopPhase = .welcome) -> DesktopStore {
        let store = DesktopStore(
            startRuntime: false,
            automaticStartup: DesktopAutomaticStartup(read: { .enabled }, register: {}, unregister: {}),
            serverPower: DesktopMacServerPowerFlow(probe: { DesktopMacServerPowerObservation(status: .ready) }),
            nativeOwnerVerified: true
        )
        store.state = DesktopState(phase: phase, message: phase == .waiting ? "Start Omnesis on your library server, then try again." : nil)
        return store
    }
}

extension DesktopState {
    fileprivate func keepsCollectingPage(from previous: DesktopState) -> Bool {
        guard canOpenLibrary, previous.canOpenLibrary, mode == "joined", previous.mode == mode,
              stopped != true, installationId == previous.installationId, usesLibraryOnly == previous.usesLibraryOnly,
              let connection, let old = previous.connection else { return false }
        // The local transport and direct addresses can change without changing the
        // paired library. Registration may also fill previously missing device IDs.
        return connection.token == old.token &&
            (connection.capture?.url ?? connection.url) == (old.capture?.url ?? old.url) &&
            connection.capture?.fingerprint == old.capture?.fingerprint &&
            (old.deviceId == nil || connection.deviceId == old.deviceId) &&
            (old.collectorDeviceId == nil || connection.collectorDeviceId == old.collectorDeviceId)
    }
}
