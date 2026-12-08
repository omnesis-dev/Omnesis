// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// Settings overview with connection controls and local source status.
/// Source configuration and explanations live one level deeper.
@available(iOS 17.0, *)
struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.appearanceStore) private var appearance
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    @State private var urlString: String = ""
    @State private var saveError: String?
    @State private var showUnpairConfirm = false
    @State private var showRepairConfirm = false
    @State private var showGatewayRecovery = false
    @State private var editingURL = false
    @State private var observedClaimReason: NotificationClaimDiagnostic.Reason?
    /// Why a switch just snapped back: its source can't be turned on here.
    @State private var turnOnNotices: [String: String] = [:]
    @State private var departure = LocalSourceDepartureRequest()
    @State private var pendingDepartureAction: (() async -> Void)?
    @State private var showMoodConsentAlert: Bool
    @State private var showAccessAuthorization = false
    @State private var path: [SettingsDestination]
    @State private var omnesisAccount = OmnesisAccountModel.live()
    private let destinationMode: DestinationMode
    #if DEBUG
    private let previewClaimReason: NotificationClaimDiagnostic.Reason?
    #endif

    private enum DestinationMode: Equatable {
        case live
        #if DEBUG
        case preview
        #endif
    }

    /// `previewMoodConsentAlertPresented` exists only so a `#Preview`
    /// can render the consent alert without a user tap — production
    /// call sites all use the default.
    init(
        initialDestination: SettingsDestination = .root,
        previewMoodConsentAlertPresented: Bool = false
    ) {
        _showMoodConsentAlert = State(initialValue: previewMoodConsentAlertPresented)
        _path = State(initialValue: initialDestination == .root ? [] : [initialDestination])
        destinationMode = .live
        #if DEBUG
        previewClaimReason = nil
        #endif
    }

    #if DEBUG
    /// Runs the production Settings navigation stack with deterministic child
    /// data, allowing pushed Models / Devices chrome to be snapshotted without
    /// making gateway requests.
    init(
        initialDestination: SettingsDestination,
        previewData: Bool,
        previewMoodConsentAlertPresented: Bool = false,
        previewClaimReason: NotificationClaimDiagnostic.Reason? = nil
    ) {
        _showMoodConsentAlert = State(initialValue: previewMoodConsentAlertPresented)
        _path = State(initialValue: initialDestination == .root ? [] : [initialDestination])
        destinationMode = previewData ? .preview : .live
        self.previewClaimReason = previewClaimReason
    }
    #endif

    var body: some View {
        NavigationStack(path: $path) {
            Form {
                permissionHealthSection
                pushHealthSection

                gatewaySection

                sourcesSection

                appearanceSection

                if !store.pendingLocalSourceDepartures.isEmpty {
                    Section("Departure pending") {
                        ForEach(store.pendingLocalSourceDepartures.sorted(), id: \.self) { sourceId in
                            Text(pushHealthLabel(for: sourceId)).font(.headline)
                        }
                        Text("Uploads are stopped on this iPhone. The gateway has not confirmed the departure. "
                            + "The queued request retries on reconnect and may delete this device's partition. "
                            +
                            "Turning the source back on replaces a request that has not started; it cannot undo deletion already underway.")
                    }
                }

                if !store.pendingLocalSourceResumes.isEmpty {
                    Section("Activation pending") {
                        ForEach(store.pendingLocalSourceResumes.sorted(), id: \.self) { sourceId in
                            Text(pushHealthLabel(for: sourceId)).font(.headline)
                        }
                        Text("This iPhone is waiting for the gateway to enable its contribution. "
                            + "The stored request retries on reconnect, including after source removal cleanup finishes.")
                    }
                }

                Section {
                    NavigationLink(value: SettingsDestination.notifications) {
                        Label("Notifications", systemImage: "bell")
                    }
                }
                .listRowBackground(Theme.bgSecondary)

                if let dictation = store.dictationStatus, dictation.visible {
                    VoiceSettingsSection(status: dictation)
                }

                if store.pairing != nil {
                    WatchCaptureSettingsSection(status: store.statusSnapshot?.watchCapture
                        ?? WatchCaptureStatus(supported: false, enabled: false, active: false))
                }

                aboutSection

                if let err = store.lastError {
                    Section {
                        Label(err, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(Theme.danger)
                    }
                    .listRowBackground(Theme.bgSecondary)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bgPrimary)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            #if DEBUG
                // Scrolled store artwork needs opaque chrome: otherwise Form
                // text beneath the translucent status bar can visually erase
                // parts of the iPad clock in the captured bitmap.
                .toolbarBackground(
                    Self.storeArtworkMode ? Theme.bgPrimary : Color.clear,
                    for: .navigationBar
                )
                .toolbarBackground(Self.storeArtworkMode ? .visible : .automatic, for: .navigationBar)
            #endif
                .toolbar {
                    if path.isEmpty {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Done") { dismiss() }
                                .tint(Theme.accent)
                        }
                    }
                }
                .navigationDestination(for: SettingsDestination.self) { destination in
                    destinationView(destination)
                }
                .alert("Unpair this device?", isPresented: $showUnpairConfirm) {
                    Button("Unpair", role: .destructive) {
                        Task {
                            await store.unpair()
                            dismiss()
                        }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text(
                        "Existing health samples on your gateway stay where they are. "
                            + "You'll need to scan a fresh pairing QR from the gateway CLI to resume syncing."
                    )
                }
                .gatewayRecoveryDialogs(
                    confirmingRepair: $showRepairConfirm,
                    recovering: $showGatewayRecovery,
                    tlsMode: store.pairing?.tlsMode,
                    onEditAddress: beginEditingURL,
                    onRepair: startRepair
                )
                .alert("Save failed", isPresented: Binding(
                    get: { saveError != nil },
                    set: { if !$0 { saveError = nil } }
                )) {
                    Button("OK", role: .cancel) { saveError = nil }
                } message: {
                    Text(saveError ?? "")
                }
                .onAppear {
                    urlString = store.pairing?.url.absoluteString ?? ""
                }
                .task {
                    guard destinationMode == .live else { return }
                    // Re-read notification settings on open — the user may have
                    // changed permission / Scheduled Summary in iOS Settings.
                    await store.refreshPushDeliveryHealth()
                    await store.refreshPushGatewayConfiguration()
                    await store.refreshSourcePermissionHealth()
                    await store.refreshSources()
                }
                .task(id: scenePhase) {
                    guard destinationMode == .live, scenePhase == .active else { return }
                    while !Task.isCancelled {
                        observedClaimReason = NotificationClaimDiagnostic.current()
                        do {
                            try await Task.sleep(for: .seconds(5))
                        } catch {
                            break
                        }
                    }
                }
                .task(id: scenePhase) { await refreshModelHealthWhileActive() }
                .task {
                    guard destinationMode == .live else { return }
                    await omnesisAccount.load(client: store.admin)
                }
                .refreshable {
                    await store.syncAll()
                    await store.refreshSourcePermissionHealth()
                    await store.refreshSources()
                }
                .sheet(isPresented: departurePresented) {
                    SourceDepartureConfirmation(sourceName: departure.sourceId.map(pushHealthLabel(for:)) ?? "Source") {
                        guard departure.confirm() != nil, let action = pendingDepartureAction else { return }
                        pendingDepartureAction = nil
                        Task { await action() }
                    }
                }
                .sheet(isPresented: $showAccessAuthorization) {
                    AccessAuthorizationSheet()
                        .environment(store)
                        .omnesisColorScheme()
                }
        }
        .environment(\.returnToSettingsRoot) {
            path.removeAll()
        }
        // A source whose row can be turned on again, as after changing access
        // in iOS Settings, no longer says why it couldn't.
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            turnOnNotices = turnOnNotices.filter { store.phoneSetup.unavailableReason(for: $0.key) != nil }
        }
        .phoneSetupCover(store.phoneSetup, presentations: [.settings, .settingsStep])
        .omnesisColorScheme()
    }

    #if DEBUG
    private static var storeArtworkMode: Bool {
        ProcessInfo.processInfo.environment["DEMO_SETTINGS_PREVIEW"] == "1"
    }
    #endif

    @ViewBuilder
    private var labDestinationView: some View {
        #if DEBUG
        if destinationMode == .preview {
            LabView(snapshot: PreviewMocks.lab, preview: true)
        } else {
            LabView()
        }
        #else
        LabView()
        #endif
    }

    private var notificationsDestinationView: some View {
        Form { notificationsSection }
            .scrollContentBackground(.hidden)
            .background(Theme.bgPrimary)
            .navigationTitle("Notifications")
            .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private var devicesDestinationView: some View {
        #if DEBUG
        if destinationMode == .preview {
            DevicesView(
                previewDevices: PreviewMocks.devices,
                previewTokens: PreviewMocks.deviceTokens
            )
        } else {
            DevicesView()
        }
        #else
        DevicesView()
        #endif
    }

    @ViewBuilder
    private func destinationView(_ destination: SettingsDestination) -> some View {
        switch destination {
        case .root: EmptyView()
        case .permissions(let sourceId):
            SourcePermissionHealthView(focusedSourceId: sourceId)
        case .remotePermissions(let sourceId, let deviceId, let sourceName, let deviceName):
            RemoteSourcePermissionView(
                sourceId: sourceId,
                deviceId: deviceId,
                sourceName: sourceName,
                deviceName: deviceName
            )
        case .models(let initialRole):
            #if DEBUG
            if destinationMode == .preview {
                ModelsView(
                    previewOverview: ModelsPreviewData.overview(),
                    previewSystem: ModelsPreviewData.systemInfo(),
                    initialPickerRole: initialRole
                )
            } else {
                ModelsView(initialPickerRole: initialRole)
            }
            #else
            ModelsView(initialPickerRole: initialRole)
            #endif
        case .devices:
            devicesDestinationView
        case .lab:
            labDestinationView
        case .notifications:
            notificationsDestinationView
        case .source(let source):
            sourceDestinationView(source)
        case .safari:
            safariCaptureDestination
        case .policies:
            #if DEBUG
            if destinationMode == .preview {
                PoliciesListView(previewFamilies: PreviewMocks.privacyPolicyFamilies)
            } else {
                PoliciesListView()
            }
            #else
            PoliciesListView()
            #endif
        case .policy(let familyId, let name):
            #if DEBUG
            if destinationMode == .preview {
                PrivacyPolicyScreen(previewPolicy: PreviewMocks.privacyPolicyFamily, name: name)
            } else {
                PrivacyPolicyScreen(familyId: familyId, name: name)
            }
            #else
            PrivacyPolicyScreen(familyId: familyId, name: name)
            #endif
        case .omnesisAccount: OmnesisAccountView(model: omnesisAccount, client: store.admin)
        }
    }

    // MARK: - Push health

    @ViewBuilder
    private var permissionHealthSection: some View {
        if !store.degradedSourcePermissions.isEmpty {
            Section {
                NavigationLink(value: SettingsDestination.permissions(sourceId: nil)) {
                    Label(
                        "Fix source permissions (\(store.degradedSourcePermissions.count))",
                        systemImage: "exclamationmark.triangle.fill"
                    )
                    .foregroundStyle(Theme.warning)
                }
            } header: {
                Text("Data sources")
            }
            .listRowBackground(Theme.bgSecondary)
        }
    }

    /// Resolve a source id to a display name for the push-health banner:
    /// the gateway's descriptor label when known, else the shared type→name
    /// map. A source blocked from its very first push has no sync-state row
    /// yet, so the descriptor label is usually absent exactly here — without
    /// the fallback the banner would show a raw `<type>:<account>` id.
    private func pushHealthLabel(for sourceId: String) -> String {
        if let label = store.sourceLabel(forSourceId: sourceId) { return label }
        return store.sourceDisplayName(forType: sourceTypeOf(sourceId))
    }

    /// Sits above everything else because it reports data that is *not*
    /// reaching Omnesis — a state every other row on this screen would
    /// otherwise render as healthy.
    @ViewBuilder
    private var pushHealthSection: some View {
        if !PushHealth.isHealthy(
            blockedSourceIds: store.blockedSourceIds,
            oldestBufferedAge: store.oldestBufferedAge,
            quarantinedBatches: store.undeliveredBatches.setAside
        ) {
            Section {
                PushHealthBanner(
                    blockedSourceIds: store.blockedSourceIds,
                    bufferedBatches: store.bufferedBatches,
                    oldestBufferedAge: store.oldestBufferedAge,
                    undelivered: store.undeliveredBatches,
                    labelForSourceId: pushHealthLabel(for:),
                    retryPhase: store.pushRetryPhase,
                    onRetry: { Task { await store.retryPushDelivery() } },
                    onDiscardUndelivered: { Task { await store.discardQuarantined() } }
                )
            }
            .listRowBackground(Theme.bgSecondary)
        }
    }

    // MARK: - Appearance

    /// Light / Dark / System picker. Writes straight to the shared
    /// `AppearanceStore`, which persists the choice and re-themes every
    /// surface (including this sheet) live.
    private var appearanceSection: some View {
        Section {
            Picker(
                "Theme",
                selection: Binding(
                    get: { appearance.mode },
                    set: { appearance.mode = $0 }
                )
            ) {
                ForEach(AppearanceMode.allCases, id: \.self) { mode in
                    Text(mode.label).tag(mode)
                }
            }
            .pickerStyle(.segmented)
        } header: {
            Text("Appearance")
        }
        .listRowBackground(Theme.bgSecondary)
    }
}

/// Source overview, management pages, and gateway controls share the Settings state.
@available(iOS 17.0, *)
extension SettingsView {
    private var sourcesSection: some View {
        Section("Sources") {
            ForEach(PhoneSourceSettings.allCases, id: \.self) { source in
                localSourceSyncRow(source: source)
            }
            safariCaptureOverview
            PhoneSetupSettingsRow(summary: store.phoneSetup.sourceSummary) {
                guard let deviceId = store.pairing?.deviceId else { return }
                store.phoneSetup.presentFromSettings(deviceId: deviceId)
            }
            .disabled(!canTurnOn(AppleHealthSetupStep.sourceId))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private var safariCaptureOverview: some View {
        SafariCaptureSettingsSection(
            pairing: store.pairing,
            status: safariPreviewStatus,
            openSettings: { path.append(.safari) }
        )
    }

    private var safariCaptureDestination: some View {
        Form {
            SafariCaptureSettingsSection(pairing: store.pairing, status: safariPreviewStatus)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary)
        .navigationTitle("Safari")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var safariPreviewStatus: SafariCaptureStatus? {
        #if DEBUG
        if destinationMode == .preview { return store.pairing == nil ? .unpaired : .ready }
        #endif
        return nil
    }

    private func sourceEnabled(_ source: PhoneSourceSettings) -> Bool {
        switch source {
        case .appleHealth: store.appleHealthEnabled
        case .movement: store.activitySegmentsEnabled
        case .places: store.coreLocationVisitsEnabled
        case .photos: store.photosEnabled
        }
    }

    private func sourceDestinationView(_ source: PhoneSourceSettings) -> some View {
        Form {
            switch source {
            case .appleHealth: appleHealthSection
            case .movement: activitySegmentsSection
            case .places: coreLocationVisitsSection
            case .photos: photosSection
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary)
        .navigationTitle(source.copy.title)
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private func sourceInformation(copy: PhoneSetupCopy, explanation: String, health: Bool = false) -> some View {
        if let ledger = copy.ledger {
            Section("What's sent") {
                PhoneSetupLedgerView(ledger: ledger, style: .plain)
            }
            .listRowBackground(Theme.bgSecondary)
        }
        Section("How it works") {
            Text(explanation)
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if health { healthBackgroundHint }
            Text(Self.localDepartureFooter)
                .font(.footnote)
                .foregroundStyle(Theme.textMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .listRowBackground(Theme.bgSecondary)
    }

    // MARK: - Apple Health management

    /// Apple Health's master toggle, permission prompt, and category choices.
    @ViewBuilder
    private var appleHealthSection: some View {
        Section {
            Toggle("Enabled", isOn: Binding(
                get: { store.appleHealthEnabled },
                set: { newValue in
                    if newValue {
                        turnOn(AppleHealthSetupStep.sourceId)
                    } else {
                        proposeDeparture("apple-health:local") { await store.disableAppleHealth() }
                    }
                }
            ))
            .disabled(!canTurnOn(AppleHealthSetupStep.sourceId))
            localSourceIssue(AppleHealthSetupStep.sourceId)
            if store.appleHealthEnabled {
                Button("Review Health permissions") {
                    Task { await store.requestHealthKitAuthorization() }
                }
                ForEach(HealthCategory.allCases, id: \.self) { category in
                    Toggle(category.displayName, isOn: categoryBinding(for: category))
                }
            }
        } header: {
            Text("Settings")
        }
        .listRowBackground(Theme.bgSecondary)
        .alert(AppleHealthSetupStep.consentTitle, isPresented: $showMoodConsentAlert) {
            Button("Enable", role: .destructive) { store.setCategory(.mood, enabled: true) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(AppleHealthSetupStep.consentMessage)
        }
        sourceInformation(copy: AppleHealthSetupStep.copy, explanation: Self.appleHealthFooterText, health: true)
    }

    private var healthBackgroundHint: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("Keep Omnesis in your app switcher", systemImage: "square.stack.3d.up.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.textPrimary)
            Text("iOS pauses background health sync for force-quit apps. Swiping Omnesis out of the "
                + "app switcher stops new data from flowing until you open it again.")
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
        }
    }

    // MARK: - Photos management

    @ViewBuilder
    private var photosSection: some View {
        Section {
            Toggle("Enabled", isOn: Binding(
                get: { store.photosEnabled },
                set: { newValue in
                    if newValue {
                        turnOn(PhotosSetupStep.sourceId)
                    } else {
                        proposeDeparture("photos:local") { await store.disablePhotos() }
                    }
                }
            ))
            .disabled(!canTurnOn(PhotosSetupStep.sourceId))
            localSourceIssue(PhotosSetupStep.sourceId)
            if store.photosAccess == .limited {
                PhotosLimitedAccessRow()
            }
        } header: {
            Text("Settings")
        }
        .listRowBackground(Theme.bgSecondary)
        sourceInformation(copy: PhotosSetupStep.copy, explanation: Self.photosFooterText)
    }

    private var departurePresented: Binding<Bool> {
        Binding(
            get: { departure.sourceId != nil },
            set: { isPresented in
                guard !isPresented else { return }
                departure.cancel()
                pendingDepartureAction = nil
            }
        )
    }

    private func proposeDeparture(_ sourceId: String, action: @escaping () async -> Void) {
        pendingDepartureAction = action
        departure.propose(sourceId)
    }

    private static let photosFooterText =
        "Screenshots and photos are OCR'd and analyzed entirely on-device — only extracted text "
            + "and metadata are sent to your gateway, never images. Geotagged photos are "
            + "reverse-geocoded to a place name, which may use your phone's location service. "
            + "New photos process quickly; the full library backfill happens gradually in "
            + "priority order (screenshots, then recent, then the rest)."

    private static let localDepartureFooter =
        "Turning this off stops this iPhone from contributing. You will review what happens to its data before confirming."

    private static let appleHealthFooterText =
        "Disabled categories are skipped even if iOS still has access to them."

    private static let activitySegmentsFooterText =
        "Uses your iPhone's motion coprocessor to log contiguous stretches of stationary, "
            + "walking, running, driving, and cycling time. iOS asks for Motion & Fitness access when you turn this on."

    private static let coreLocationVisitsFooterText =
        "Records the places you spend time — arrivals and departures — and turns each into a named "
            + "place on your device. The name, arrival and departure times, coordinates, accuracy, and "
            + "place details are sent to your paired gateway; searchable summaries omit raw coordinates. "
            + "iOS will ask to always allow location so visits can be recorded in the background."

    @ViewBuilder
    private func localSourceSyncRow(source: PhoneSourceSettings) -> some View {
        let status = store.localSyncStatus(sourceId: source.rawValue)
        let enabled = sourceEnabled(source)
        let syncing = enabled && status?.state == "syncing"
        let open = { path.append(SettingsDestination.source(source)) }
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Button(action: open) {
                    HStack(spacing: 12) {
                        Image(systemName: source.copy.symbol)
                            .font(.title3)
                            .foregroundStyle(Theme.accent)
                            .frame(width: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(source.copy.title)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Theme.textPrimary)
                            Text(enabled ? LocalSyncStatusText.headline(status) : "Off")
                                .font(.caption)
                                .foregroundStyle(enabled ? syncStatusColor(status) : .secondary)
                            if enabled {
                                TimelineView(.periodic(from: .now, by: 30)) { _ in
                                    if let detail = syncStatusDetail(status) {
                                        Text(detail).font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Manage \(source.copy.title)")
                .accessibilityValue(enabled ? LocalSyncStatusText.headline(status) : "Off")
                .accessibilityHint("Opens source settings")
                if enabled {
                    SourceNoticeIcons(notices: status?.displayNotices ?? [], deviceName: "This iPhone")
                }
                if syncing {
                    ProgressView().controlSize(.small)
                        .frame(width: 44, height: 44)
                        .accessibilityLabel("Syncing \(source.copy.title)")
                } else if enabled {
                    Button {
                        Task { await store.syncSource(sourceId: source.rawValue) }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .font(.body.weight(.semibold))
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .buttonStyle(.borderless)
                    .disabled(store.pairing == nil)
                    .accessibilityLabel("Sync \(source.copy.title) now")
                }
                Button(action: open) {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.textMuted)
                        .frame(width: 44, height: 44, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHidden(true)
            }
            if let progress = status?.runningProgress, enabled {
                SyncProgressLine(progress: progress, unitName: status?.unitName)
            }
        }
        .padding(.vertical, 4)
    }

    /// The last-sync time while no sync is running. What is wrong is behind
    /// the notice icon beside the headline, never in this line.
    private func syncStatusDetail(_ status: SourceSyncStatus?) -> String? {
        guard status?.state != "syncing" else { return nil }
        if let last = formatTimeAgo(status?.lastSyncAt) { return "Last synced \(last)" }
        return nil
    }

    private func syncStatusColor(_ status: SourceSyncStatus?) -> Color {
        switch status?.state {
        case nil, "idle": .secondary
        case "error": Theme.danger
        case "needs-auth", "auth-expiring", "rate-limited", "stale", "paused", "disabled", "unavailable", "permission-degraded",
             "background-access-missing":
            Theme.warning
        default: Theme.success
        }
    }

    // MARK: - Gateway

    /// Gateway-owned configuration, connection identity, edit-URL escape
    /// hatch, and destructive re-pair / unpair actions in one place.
    private var gatewaySection: some View {
        Section {
            if let pairing = store.pairing {
                LabeledContent("Name", value: pairing.gatewayName)

                if editingURL {
                    VStack(alignment: .leading, spacing: 8) {
                        TextField(
                            "https://gateway.example.com",
                            text: $urlString,
                            axis: .vertical
                        )
                        .font(.system(.body, design: .monospaced))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .keyboardType(.URL)

                        HStack {
                            Button("Save") { saveURL() }
                                .disabled(urlString.isEmpty)
                            Spacer()
                            Button("Cancel") {
                                urlString = pairing.url.absoluteString
                                editingURL = false
                            }
                            .foregroundStyle(.secondary)
                        }
                    }
                } else {
                    HStack {
                        LabeledContent("URL", value: pairing.url.absoluteString)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        // A system-trusted address is changed by re-pairing, so
                        // its button explains that rather than opening an editor
                        // whose save would be refused.
                        Button(pairing.tlsMode == .system ? "Change address" : "Edit") {
                            if pairing.tlsMode == .system {
                                showGatewayRecovery = true
                            } else {
                                beginEditingURL()
                            }
                        }
                        .font(.callout)
                        .buttonStyle(.borderless)
                    }
                }

                GatewayConnectionRow(
                    state: store.wsState,
                    path: store.connectionPath,
                    onFixConnection: { showGatewayRecovery = true }
                )
            }

            NavigationLink(value: SettingsDestination.models(initialRole: nil)) {
                modelsSettingsLabel
            }
            if store.labAvailable {
                NavigationLink(value: SettingsDestination.lab) {
                    Label("Omnesis Lab", systemImage: "flask")
                }
            }
            NavigationLink(value: SettingsDestination.devices) {
                Label("Configure Devices", systemImage: "laptopcomputer.and.iphone")
            }
            OmnesisAccountSettingsLink(model: omnesisAccount)
            // "Policies", not "Privacy Policy": the App Store privacy policy
            // linked further down this screen is a different document, and two
            // rows with near-identical names would be read as the same thing.
            NavigationLink(value: SettingsDestination.policies) {
                Label("Policies", systemImage: "doc.text")
            }
            Button {
                showAccessAuthorization = true
            } label: {
                Label("Authorize an MCP connection", systemImage: "person.badge.key")
            }

            Button("Re-pair with gateway") {
                showRepairConfirm = true
            }
            Button("Unpair", role: .destructive) {
                showUnpairConfirm = true
            }
        } header: {
            Text("Gateway")
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func beginEditingURL() {
        urlString = store.pairing?.url.absoluteString ?? ""
        editingURL = true
    }

    private func startRepair() {
        Task {
            await store.beginRepair()
            dismiss()
        }
    }

    private func saveURL() {
        guard let url = URL(string: urlString), url.scheme != nil else {
            saveError = "Not a valid URL"
            return
        }
        do {
            try store.updateGatewayURL(url)
            editingURL = false
        } catch {
            if case PairingPayloadError.invalidShape(let message) = error {
                saveError = message
            } else {
                saveError = error.localizedDescription
            }
        }
    }
}

/// Split into its own extension to keep `SettingsView`'s primary body
/// under SwiftLint's `type_body_length` threshold.
@available(iOS 17.0, *)
extension SettingsView {
    /// Binding for one Apple Health category toggle. Every category
    /// flips straight through except Mood, which carries mental-health
    /// self-reports: turning it ON routes through a confirmation alert
    /// first — the getter keeps reflecting the store's actual (still
    /// off) state until the user confirms, so the switch settles back
    /// to off if they cancel. Turning a category off never needs
    /// confirmation.
    private func categoryBinding(for category: HealthCategory) -> Binding<Bool> {
        Binding(
            get: { store.enabledCategories.contains(category) },
            set: { newValue in
                if category == .mood, newValue {
                    showMoodConsentAlert = true
                } else {
                    store.setCategory(category, enabled: newValue)
                }
            }
        )
    }

    // MARK: - Notifications

    private var notificationsSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Label(gatewayPushStatus.title, systemImage: gatewayPushStatus.symbol)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(gatewayPushStatus.isWarning ? Theme.warning : Theme.textPrimary)
                Text(gatewayPushStatus.detail)
                    .font(.footnote)
                    .foregroundStyle(Theme.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
                if case .noDirectCredential(let installation) = store.pushGatewayConfiguration,
                   PushTestBuildCopy(installation: installation).showsAppId,
                   let appId = store.pushConfigurationAppId {
                    Text(appId)
                        .font(.footnote.monospaced())
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let warning = store.pushDeliveryHealth.warning {
                Label(warning.title, systemImage: "exclamationmark.triangle.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.warning)
                Text(warning.detail)
                    .font(.footnote)
                    .foregroundStyle(Theme.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
                if store.pushDeliveryHealth == .notDetermined {
                    Button {
                        Task { await store.requestNotificationPermission() }
                    } label: {
                        Label("Turn on notifications", systemImage: "bell.badge")
                    }
                    .tint(Theme.accent)
                    .disabled(store.pairing == nil)
                } else {
                    Button {
                        openIOSSettings()
                    } label: {
                        Label("Open iOS Settings", systemImage: "arrow.up.forward.app")
                    }
                    .tint(Theme.accent)
                }
            }
            if let failure = store.pushRegistrationFailure {
                Label("Apple push registration failed", systemImage: "exclamationmark.triangle.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.warning)
                Text("iOS could not register this app with Apple: \(failure). "
                    + "Check the Push Notifications capability and provisioning profile, then try again.")
                    .font(.footnote)
                    .foregroundStyle(Theme.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let failure = store.pushGatewayRegistrationFailure {
                Label("Gateway push registration failed", systemImage: "exclamationmark.triangle.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.warning)
                Text(failure)
                    .font(.footnote)
                    .foregroundStyle(Theme.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if store.pairing != nil, let reason = claimDiagnostic {
                Label("Recent notification text issue", systemImage: "exclamationmark.triangle.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.warning)
                Text(reason.detail)
                    .font(.footnote)
                    .foregroundStyle(Theme.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if offersPushSetupActions {
                Button("Retry push registration") {
                    Task { await store.requestPushAndRegister() }
                }
                .disabled(store.pairing == nil)
                Link("Notification setup guide", destination: URL(string: "https://omnesis.dev/docs/notifications")!)
            }
        } header: {
            Text("Push delivery")
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private var claimDiagnostic: NotificationClaimDiagnostic.Reason? {
        #if DEBUG
        if let previewClaimReason { return previewClaimReason }
        #endif
        return observedClaimReason
    }

    private struct GatewayPushStatus {
        let title: String
        let detail: String
        let symbol: String
        let isWarning: Bool

        init(_ title: String, _ detail: String, _ symbol: String, _ isWarning: Bool) {
            self.title = title
            self.detail = detail
            self.symbol = symbol
            self.isWarning = isWarning
        }

        init(_ copy: PushTestBuildCopy) {
            self.init(copy.title, copy.detail, "exclamationmark.triangle.fill", true)
        }
    }

    /// A test build on a library the desktop app runs has nothing to set up
    /// or retry: only the App Store app receives its notifications.
    private var offersPushSetupActions: Bool {
        guard case .noDirectCredential(let installation) = store.pushGatewayConfiguration else { return true }
        return PushTestBuildCopy(installation: installation).offersSetupActions
    }

    private var gatewayPushStatus: GatewayPushStatus {
        switch store.pushGatewayConfiguration {
        case .notChecked:
            GatewayPushStatus(
                "Push setup not checked",
                store.pairing == nil
                    ? "Pair with a gateway to check background notification setup."
                    : "The gateway push plan has not been checked for this app. Check again below.",
                "bell",
                false
            )
        case .checking:
            GatewayPushStatus(
                "Checking push setup",
                "Asking the gateway which Apple push path it would use for this app.",
                "arrow.triangle.2.circlepath",
                false
            )
        case .direct:
            GatewayPushStatus(
                "Direct Apple push configured",
                "Your gateway selected direct Apple push. Background delivery has not been verified.",
                "checkmark.circle",
                false
            )
        case .relay:
            GatewayPushStatus(
                "Relay push selected",
                "Your gateway selected the official relay. Background delivery has not been verified.",
                "checkmark.circle",
                false
            )
        case .relayConsentRequired:
            GatewayPushStatus(
                "Relay consent needed",
                "Allow the official relay to send private notification wakes for this app. "
                    + "You can continue using Omnesis without it.",
                "hand.raised",
                true
            )
        case .noDirectCredential(let installation):
            GatewayPushStatus(PushTestBuildCopy(installation: installation))
        case .unavailable(let reason):
            GatewayPushStatus("Background notifications unavailable", reason, "exclamationmark.triangle.fill", true)
        case .gatewayUnavailable:
            GatewayPushStatus(
                "Couldn't check push setup",
                "The app could not get a valid push plan from the gateway. "
                    + "Reconnect and check again; its Apple push configuration is unknown.",
                "wifi.exclamationmark",
                true
            )
        case .planUnavailable:
            GatewayPushStatus(
                "Push plan unavailable",
                "This gateway cannot provide a push plan for this device. "
                    + "Update the gateway or repair pairing, then check again.",
                "questionmark.circle",
                true
            )
        case .legacyGateway:
            GatewayPushStatus(
                "Push setup not reported",
                "This gateway does not report push selection. Background delivery has not been verified.",
                "questionmark.circle",
                false
            )
        }
    }

    private func openIOSSettings() {
        #if canImport(UIKit)
        if let url = URL(string: UIApplication.openSettingsURLString) {
            UIApplication.shared.open(url)
        }
        #endif
    }

    @ViewBuilder
    private var activitySegmentsSection: some View {
        Section {
            Toggle("Enabled", isOn: Binding(
                get: { store.activitySegmentsEnabled },
                set: { newValue in
                    if newValue {
                        turnOn(MovementSetupStep.sourceId)
                    } else {
                        proposeDeparture("activity-segments:local") { await store.disableActivitySegments() }
                    }
                }
            ))
            .disabled(!canTurnOn(MovementSetupStep.sourceId))
            localSourceIssue(MovementSetupStep.sourceId)
        } header: {
            Text("Settings")
        }
        .listRowBackground(Theme.bgSecondary)
        sourceInformation(copy: MovementSetupStep.copy, explanation: Self.activitySegmentsFooterText)
    }

    // MARK: - Places

    @ViewBuilder
    private var coreLocationVisitsSection: some View {
        Section {
            Toggle("Enabled", isOn: Binding(
                get: { store.coreLocationVisitsEnabled },
                set: { newValue in
                    if newValue {
                        turnOn(PlacesSetupStep.sourceId)
                    } else {
                        proposeDeparture("core-location-visits:local") { await store.disableCoreLocationVisits() }
                    }
                }
            ))
            .disabled(!canTurnOn(PlacesSetupStep.sourceId))
            if store.coreLocationVisitsEnabled, store.locationVisitsPermission == .notDetermined {
                Button("Allow location") {
                    Task { _ = await store.requestLocationVisitsPermission() }
                }
            }
            localSourceIssue(PlacesSetupStep.sourceId)
        } header: {
            Text("Settings")
        }
        .listRowBackground(Theme.bgSecondary)
        sourceInformation(copy: PlacesSetupStep.copy, explanation: Self.coreLocationVisitsFooterText)
    }

    private var aboutSection: some View {
        AboutSection(versions: AppBuild.versionInfo)
    }

    /// Turning a source on opens its phone setup page, which returns here once
    /// the step is answered. A source that can't be turned on here says why.
    private func turnOn(_ stepId: String) {
        if let reason = store.phoneSetup.unavailableReason(for: stepId) {
            turnOnNotices[stepId] = reason
            return
        }
        turnOnNotices[stepId] = nil
        guard let deviceId = store.pairing?.deviceId else { return }
        store.phoneSetup.presentStep(stepId, deviceId: deviceId)
    }

    /// A source can be switched while the gateway client exists and no
    /// activation for it is already running.
    private func canTurnOn(_ sourceId: String) -> Bool {
        #if DEBUG
        if destinationMode == .preview { return store.pairing != nil }
        #endif
        return store.admin != nil && !store.localSourceActivationsInFlight.contains(sourceId)
    }

    /// Why this source is off, shown beside its switch: it can't be turned on
    /// here, or its last attempt failed.
    @ViewBuilder
    private func localSourceIssue(_ sourceId: String) -> some View {
        let notice = turnOnNotices[sourceId] == nil ? nil : store.phoneSetup.unavailableReason(for: sourceId)
        if let issue = notice ?? store.localSourceEnableIssues[sourceId] {
            Label(issue, systemImage: "exclamationmark.triangle.fill")
                .font(.footnote)
                .foregroundStyle(Theme.warning)
        }
    }
}

@available(iOS 17.0, *)
extension SettingsView {
    fileprivate var modelsSettingsLabel: some View {
        HStack {
            Label("Configure Models", systemImage: "cube")
            if store.statusSnapshot?.modelHealth?.needsAttention == true {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(Theme.warning)
                    .accessibilityLabel("Models need attention")
            }
        }
    }

    fileprivate func refreshModelHealthWhileActive() async {
        guard destinationMode == .live, scenePhase == .active else { return }
        while !Task.isCancelled {
            await store.refreshGatewayStats()
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
        }
    }
}

/// The same lifecycle explanation is used for Settings and source removal.
@available(iOS 17.0, *)
struct SourceDepartureConfirmation: View {
    @Environment(\.dismiss) private var dismiss
    var sourceName: String
    var wholeSource = false
    var onConfirm: () -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text(sourceName).font(.title2.bold())
                    Text(wholeSource
                        ? LocalSourceDepartureRequest.wholeSourceExplanation
                        : LocalSourceDepartureRequest.explanation)
                    Text(LocalSourceDepartureRequest.deletionLimits)
                        .font(.footnote).foregroundStyle(.secondary)
                    Button(wholeSource ? "Remove entire source" : "Stop contributing", role: .destructive) {
                        onConfirm()
                        dismiss()
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.danger)
                    Button("Cancel", role: .cancel) { dismiss() }
                        .buttonStyle(.bordered)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(wholeSource ? "Remove source?" : "Leave source?")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Device departure — membership may change or be offline") {
    SourceDepartureConfirmation(sourceName: humanName(for: PreviewMocks.sourceAppleHealth.type), onConfirm: {})
}

@available(iOS 17.0, *)
#Preview("Whole source deletion") {
    SourceDepartureConfirmation(sourceName: humanName(for: PreviewMocks.sourceAppleHealth.type), wholeSource: true, onConfirm: {})
}

@available(iOS 17.0, *)
#Preview("Settings — offline activation pending") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(pendingLocalSourceResumes: [PreviewMocks.sourceAppleHealth.id]))
}

@available(iOS 17.0, *)
#Preview("Settings — offline departure pending") {
    SettingsView(initialDestination: .root, previewData: true).environment(AppStore.preview(
        appleHealthEnabled: false,
        pendingLocalSourceDepartures: [PreviewMocks.sourceAppleHealth.id]
    ))
}

@available(iOS 17.0, *)
#Preview("Settings — paired, Apple Health on") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            statusesBySource: PreviewMocks.syncStatuses,
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — gateway unreachable") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            pairedDeviceId: "dev_iphone",
            wsState: .reconnecting(.init(
                network: .available,
                lastError: "The request timed out.",
                failedAttemptsOnNetwork: 8
            ))
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — notification text unavailable") {
    SettingsView(
        initialDestination: .notifications,
        previewData: true,
        previewClaimReason: .unreachable
    )
    .environment(AppStore.preview(pairedDeviceId: "dev_iphone"))
}

@available(iOS 17.0, *)
#Preview("Settings — source status loading") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — source syncing") {
    let status = PreviewMocks.localSourceStatus(sourceId: "apple-health:local", state: "syncing")
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            statusesBySource: [status.sourceId: status],
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — Photos status") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            statusesBySource: PreviewMocks.syncStatuses,
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            appleHealthEnabled: false,
            photosEnabled: true
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — Configure Models") {
    SettingsView(initialDestination: .models(initialRole: nil), previewData: true)
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Settings — Configure Background Agent") {
    SettingsView(
        initialDestination: .models(initialRole: "background-agent"),
        previewData: true
    )
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Settings — Configure Devices") {
    SettingsView(initialDestination: .devices, previewData: true)
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Settings — Policies") {
    SettingsView(initialDestination: .policies, previewData: true)
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Settings — Apple Health disabled (opt-in card)") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            statusesBySource: PreviewMocks.syncStatuses,
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            appleHealthEnabled: false
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — Mood consent alert") {
    SettingsView(
        initialDestination: .root,
        previewData: true,
        previewMoodConsentAlertPresented: true
    )
    .environment(AppStore.preview(
        statusesBySource: PreviewMocks.syncStatuses,
        pairedDeviceId: "dev_iphone",
        statusSnapshot: PreviewMocks.statusSnapshot,
        indexStats: PreviewMocks.indexStats
    ))
}

@available(iOS 17.0, *)
#Preview("Settings — Activity Segments enabled") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            statusesBySource: PreviewMocks.syncStatuses,
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            appleHealthEnabled: false,
            activitySegmentsEnabled: true
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — Places enabled") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            statusesBySource: PreviewMocks.syncStatuses,
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            appleHealthEnabled: false,
            coreLocationVisitsEnabled: true
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — push denied") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            pushDeliveryHealth: .permissionDenied
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — push Scheduled Summary") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            pushDeliveryHealth: .scheduledSummary
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — push alerts off") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            pushDeliveryHealth: .alertsOff
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — direct push setup missing") {
    SettingsView(initialDestination: .notifications, previewData: true)
        .environment(AppStore.preview(
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            pushGatewayConfiguration: .noDirectCredential(.operatorRun),
            pushConfigurationAppId: PreviewMocks.independentlySignedAppId
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — test build on a desktop-app library") {
    SettingsView(initialDestination: .notifications, previewData: true)
        .environment(AppStore.preview(
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            pushGatewayConfiguration: .noDirectCredential(.managed),
            pushConfigurationAppId: PreviewMocks.independentlySignedAppId
        ))
}

@available(iOS 17.0, *)
#Preview("Settings — push gateway unavailable, large text") {
    SettingsView(initialDestination: .notifications, previewData: true)
        .environment(AppStore.preview(
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            pushGatewayConfiguration: .gatewayUnavailable,
            pushRegistrationFailure: "No valid aps-environment entitlement"
        ))
        .dynamicTypeSize(.accessibility2)
}

@available(iOS 17.0, *)
#Preview("Settings — direct push selected, narrow") {
    SettingsView(initialDestination: .notifications, previewData: true)
        .environment(AppStore.preview(
            pairedDeviceId: "dev_iphone",
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            pushGatewayConfiguration: .direct,
            pushConfigurationAppId: PreviewMocks.independentlySignedAppId
        ))
        .frame(width: 320)
}

@available(iOS 17.0, *)
#Preview("Settings — Models warning") {
    SettingsView(initialDestination: .root, previewData: true)
        .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotModelHealth))
        .preferredColorScheme(.dark)
}

#endif
#endif

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
#Preview("Settings · Omnesis Lab") {
    SettingsView(initialDestination: .lab, previewData: true)
        .environment(AppStore.preview())
}
#endif
