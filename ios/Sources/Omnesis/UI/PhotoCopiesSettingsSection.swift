// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The lines under "Find photos by what they show": what this iPhone has sent,
/// what it waits for, and what the gateway can search.
struct PhotoCopiesStatusLines: Equatable {
    /// This iPhone's own part, nil once every photo is sent.
    var phone: String?
    /// Why sending is not moving, when something is needed for it.
    var waiting: String?
    /// The gateway's part.
    var gateway: String?
    /// Asks for an image search model, and leads to where one is chosen.
    var chooseModel: String?
    /// Who else receives the copies.
    var remote: String?
    /// What turning this on costs, said before it is on.
    var cost: String?

    init(
        isOn: Bool,
        isDeletionPending: Bool = false,
        tally: PhotoCopyTally? = nil,
        hold: PhotoCopyHold? = nil,
        network: PhotoCopyNetwork = .unmetered,
        gatewayWasReached: Bool = true,
        imageSearch: ImageSearchStatus?
    ) {
        remote = imageSearch?.recipientLine
        let needsModel = imageSearch?.state == .off
        guard isOn else {
            cost = String(localized: "Copies are about 60 KB each. Existing photos are sent over Wi-Fi and can take hours or days.")
            if needsModel {
                chooseModel = String(localized: "Your gateway has no image search model yet. Choose one in Models.")
            }
            if isDeletionPending {
                waiting = String(localized: "The small copies are deleted as soon as your gateway can be reached.")
            }
            return
        }
        if let tally, tally.sent < tally.total {
            phone = String(
                localized: "\(tally.sent.formatted()) of \(tally.total.formatted()) small copies sent from this iPhone"
            )
        }
        waiting = Self.waiting(tally: tally, hold: hold, network: network)
        guard let imageSearch else {
            gateway = gatewayWasReached
                ? String(localized: "This gateway cannot search pictures. Update it to use the small copies.")
                : String(localized: "Your gateway cannot be reached.")
            return
        }
        if needsModel {
            chooseModel = imageSearch.summary
        } else {
            gateway = imageSearch.summary
        }
    }

    private static func waiting(tally: PhotoCopyTally?, hold: PhotoCopyHold?, network: PhotoCopyNetwork) -> String? {
        guard let tally, tally.ready + tally.waiting > 0 else { return nil }
        switch hold?.reason {
        case .notKept:
            return String(localized: "Your gateway is set not to keep small copies of photos.")
        case .busy:
            return String(localized: "Your gateway is busy. Sending continues in a moment.")
        case .outOfSpace:
            return String(localized: "Your gateway is low on storage. Sending continues when there is room.")
        case nil:
            break
        }
        guard tally.ready == 0 else { return nil }
        return network == .metered
            ? String(localized: "The rest are sent when this iPhone is on Wi-Fi.")
            : String(localized: "Waiting for a network connection.")
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Photos' opt-in to small copies, in its settings. Part of Image
/// Understanding: within it, shown when the gateway can search images, for as long as the setting is on, and while the gateway
/// may hold copies to delete, even after Photos itself is turned off.
@available(iOS 17.0, *)
struct PhotoCopiesSettingsSection: View {
    @Environment(AppStore.self) private var store
    @State private var asksAboutCopies: Bool
    @State private var confirmsDeletion = false

    init(asksAboutCopies: Bool = false) {
        _asksAboutCopies = State(initialValue: asksAboutCopies)
    }

    private var copies: PhotoCopiesController {
        store.photoCopies
    }

    private var imageSearch: ImageSearchStatus? {
        store.statusSnapshot?.imageSearch
    }

    private var isOffered: Bool {
        store.photosEnabled && (imageSearch != nil || copies.isOn)
    }

    /// Copies kept on the gateway can be deleted without turning this on again.
    private var offersDeletion: Bool {
        !copies.isOn && copies.mayHaveCopies && !copies.isDeletionPending
    }

    private var lines: PhotoCopiesStatusLines {
        PhotoCopiesStatusLines(
            isOn: copies.isOn,
            isDeletionPending: copies.isDeletionPending,
            tally: copies.tally,
            hold: copies.hold,
            network: copies.network,
            gatewayWasReached: store.statusSnapshot != nil,
            imageSearch: imageSearch
        )
    }

    var body: some View {
        if store.imageUnderstandingEnabled, isOffered || offersDeletion || copies.isDeletionPending {
            Section {
                if isOffered {
                    toggle
                    explanation
                    if let chooseModel = lines.chooseModel {
                        NavigationLink(value: SettingsDestination.models(initialRole: ImageSearchProgressRows.role)) {
                            Text(chooseModel)
                                .font(.footnote)
                                .foregroundStyle(Theme.accent)
                        }
                    }
                } else if let waiting = lines.waiting {
                    Text(waiting)
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                }
                if offersDeletion { deleteButton }
            }
            .groupedRows()
            .alert("Delete the small copies too?", isPresented: $asksAboutCopies) {
                Button("Delete copies", role: .destructive) { Task { await copies.turnOff(deleteCopies: true) } }
                Button("Keep copies") { Task { await copies.turnOff(deleteCopies: false) } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(String(localized: """
                New photos will no longer be copied. If you delete the copies, photos can still be found by their text, \
                but not by what they show. If you keep them, they stay searchable.
                """) + descriptionsNote)
            }
            .task(id: copies.isOn) { await followIndexing() }
        }
    }

    private var toggle: some View {
        Toggle("Find photos by what they show", isOn: Binding(
            get: { copies.isOn },
            set: { turnedOn in
                if turnedOn {
                    Task { await copies.turnOn() }
                } else {
                    asksAboutCopies = true
                }
            }
        ))
    }

    private var deleteButton: some View {
        Button("Delete small copies", role: .destructive) { confirmsDeletion = true }
            .alert("Delete the small copies?", isPresented: $confirmsDeletion) {
                Button("Delete copies", role: .destructive) { Task { await copies.turnOff(deleteCopies: true) } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(String(localized: "Photos can still be found by their text, but not by what they show.") + descriptionsNote)
            }
    }

    /// Descriptions are text and outlive the copies they were written from.
    private var descriptionsNote: String {
        store.statusSnapshot?.imageCaptions == nil ? "" : " " + PictureCopy.descriptionsStay
    }

    private var explanation: some View {
        let lines = lines
        return VStack(alignment: .leading, spacing: 8) {
            Text(String(localized: """
            Keeps a small copy of each photo on your gateway so you can search for what is in it. \
            Originals stay on this phone.
            """))
            if let remote = lines.remote { Text(remote) }
            if let cost = lines.cost { Text(cost) }
            if let phone = lines.phone {
                VStack(alignment: .leading, spacing: 4) {
                    Text(phone).foregroundStyle(Theme.textPrimary)
                    if let tally = copies.tally {
                        ProgressView(value: Double(tally.sent), total: Double(max(tally.total, 1)))
                            .tint(Theme.accent)
                            .accessibilityHidden(true)
                    }
                }
            }
            if let waiting = lines.waiting { Text(waiting) }
            if let gateway = lines.gateway { Text(gateway).foregroundStyle(Theme.textPrimary) }
        }
        .font(.footnote)
        .foregroundStyle(Theme.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
    }

    /// Keep the gateway's count moving while the page shows it.
    private func followIndexing() async {
        while !Task.isCancelled {
            await store.refreshGatewayStats()
            let moving = copies.isOn && imageSearch?.state != .off
            try? await Task.sleep(for: .seconds(moving ? 5 : 30))
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
enum PhotoCopiesPreview {
    @MainActor
    static func store(
        isOn: Bool,
        tally: PhotoCopyTally? = nil,
        hold: PhotoCopyHold? = nil,
        isDeletionPending: Bool = false,
        mayHaveCopies: Bool? = nil,
        network: PhotoCopyNetwork = .unmetered,
        photosEnabled: Bool = true,
        imageSearch: ImageSearchStatus?
    )
        -> AppStore {
        var status = PreviewMocks.statusSnapshotImageUnderstanding
        status.imageSearch = imageSearch
        let store = AppStore.preview(
            pairedDeviceId: "preview-phone",
            statusSnapshot: status,
            photosEnabled: photosEnabled,
            photosAccess: .full
        )
        store.photoCopies.installPreviewState(
            isOn: isOn,
            tally: tally,
            hold: hold,
            isDeletionPending: isDeletionPending,
            mayHaveCopies: mayHaveCopies,
            network: network
        )
        return store
    }

    static let noModel = ImageSearchStatus(state: .off, images: 1204, bytes: 78_300_000)
    static let indexing = ImageSearchStatus(
        state: .indexing,
        model: "studio/Qwen3-VL-Embedding-2B",
        images: 3410,
        embedded: 1876,
        bytes: 221_600_000
    )
    static let ready = ImageSearchStatus(
        state: .ready,
        model: "studio/Qwen3-VL-Embedding-2B",
        images: 8264,
        embedded: 8264,
        bytes: 537_200_000
    )
    static let remote = ImageSearchStatus(
        state: .indexing,
        model: "northstar/multimodal-embed-3",
        remote: true,
        recipient: "api.northstar.example",
        images: 3410,
        embedded: 1876,
        bytes: 221_600_000
    )
}

@available(iOS 17.0, *)
#Preview("Photos settings — small copies off") {
    SettingsView(initialDestination: .source(.photos), previewData: true)
        .environment(PhotoCopiesPreview.store(isOn: false, imageSearch: PhotoCopiesPreview.noModel))
}

@available(iOS 17.0, *)
#Preview("Photos settings — small copies being read") {
    SettingsView(initialDestination: .source(.photos), previewData: true)
        .environment(PhotoCopiesPreview.store(
            isOn: true,
            tally: PhotoCopyTally(sent: 3410, waiting: 4854),
            network: .metered,
            imageSearch: PhotoCopiesPreview.remote
        ))
}
#endif
#endif
