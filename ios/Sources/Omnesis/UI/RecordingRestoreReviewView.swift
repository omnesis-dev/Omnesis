// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Says over every section that work on restored recordings waits for the owner.
@available(iOS 17.0, *)
struct RecordingRestoreBanner: View {
    let onReview: () -> Void

    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    private let model = RecordingRestoreReviewModel.shared
    /// Put away until the app is opened afresh; Settings keeps the way in.
    @State private var dismissed = false

    private struct Watch: Equatable {
        let active: Bool
        let gateway: URL?
        let device: String?
    }

    var body: some View {
        Group {
            if model.isPaused, !dismissed {
                PendingRequestBanner(
                    symbol: "pause.circle",
                    title: String(localized: "Restored recordings are paused."),
                    actionTitle: String(localized: "Review"),
                    reviewLabel: String(localized: "Review restored recordings"),
                    reviewHint: String(
                        localized: "Automatic processing and audio deletion are paused while you review existing work."
                    ),
                    dismissLabel: String(localized: "Dismiss"),
                    onReview: onReview,
                    onDismiss: { dismissed = true }
                )
                .accessibilityIdentifier("home.recordingRestoreBanner")
            }
        }
        .onChange(of: store.recordings?.baseURL) { _, _ in model.reset() }
        .task(id: Watch(
            active: scenePhase == .active,
            gateway: store.recordings?.baseURL,
            device: store.pairing?.deviceId
        )) {
            guard scenePhase == .active else { return }
            await model.refresh(client: store.recordings)
        }
    }
}

/// What automatic work on restored recordings would do, and letting it go on.
@available(iOS 17.0, *)
struct RecordingRestoreReviewView: View {
    @Environment(AppStore.self) private var store
    private let model = RecordingRestoreReviewModel.shared

    var body: some View {
        RecordingRestoreReviewContent(
            model: model,
            onCheck: { check() },
            onResume: {
                guard let client = store.recordings else { return }
                Task { await model.resume(client: client, stepUp: StepUpSystemBrowser.confirm) }
            }
        )
        .navigationTitle("Restored recordings")
        .navigationBarTitleDisplayMode(.inline)
        // Also on the way back from Models, where the choices may have changed.
        .onAppear(perform: check)
        .refreshable { await model.refresh(client: store.recordings) }
    }

    private func check() {
        Task { await model.refresh(client: store.recordings) }
    }
}

@available(iOS 17.0, *)
struct RecordingRestoreReviewContent: View {
    @Bindable var model: RecordingRestoreReviewModel
    var onCheck: () -> Void = {}
    var onResume: () -> Void = {}

    var body: some View {
        List {
            if let review = model.review, model.isPaused {
                Section {
                    Text(String(localized: """
                    Existing audio and transcripts are preserved by this restore pause. Review automatic processing and \
                    deletion before removing it.
                    """))
                    .font(.subheadline)
                }
                choices(review)
                resumeSection(review)
            } else if model.resumed, model.verified {
                Section {
                    Label(
                        "The restore pause is no longer active. Existing work follows the current settings.",
                        systemImage: "checkmark.circle"
                    )
                    .font(.subheadline)
                    .foregroundStyle(Theme.success)
                }
            } else {
                Section {
                    if model.checking {
                        ProgressView { Text(String(localized: "Checking the current restore pause…")) }.frame(maxWidth: .infinity)
                    } else {
                        Text(model.failure ?? String(localized: "No restored recordings are waiting for you."))
                            .font(.subheadline)
                            .foregroundStyle(Theme.textSecondary)
                        Button("Check again", action: onCheck)
                    }
                }
            }
        }
    }

    private func choices(_ review: RecordingRestoreReview) -> some View {
        Section {
            fact("Saved audio", recordingRestoreDeletionText(days: review.keepAudioDays))
            fact("Transcription model", review.transcriberAssignment ?? String(localized: "No transcription model assigned"))
            NavigationLink(value: SettingsDestination.models(initialRole: "transcriber")) {
                Text(String(localized: "Choose or review transcription model"))
            }
            fact("Speaker detection", recordingRestoreSpeakersText(review.speakers))
        } header: {
            Text(String(localized: "What will happen"))
        } footer: {
            Text(
                String(
                    localized: "Automatic work will use these current choices. Existing transcripts are kept; the saved-audio policy can delete audio."
                )
            )
        }
    }

    private func resumeSection(_ review: RecordingRestoreReview) -> some View {
        Section {
            if review.needsModel {
                Text(String(localized: "Pending audio needs a transcription model before this work can resume."))
                    .font(.subheadline)
                    .foregroundStyle(Theme.warning)
            }
            if let failure = model.failure {
                Label(failure, systemImage: "exclamationmark.triangle")
                    .font(.subheadline)
                    .foregroundStyle(Theme.danger)
                Button("Check again", action: onCheck).disabled(model.checking || model.resuming)
            }
            Toggle("I reviewed these choices and the saved-audio deletion policy.", isOn: $model.acknowledged)
                .font(.subheadline)
                .disabled(!model.verified || model.resuming || review.needsModel)
                .accessibilityIdentifier("recording-restore-acknowledge")
            Button(action: onResume) {
                HStack {
                    Text(String(localized: "Resume restored work"))
                    if model.resuming {
                        Spacer()
                        ProgressView()
                    }
                }
            }
            .disabled(!model.canResume)
            .accessibilityIdentifier("recording-restore-resume")
        }
    }

    private func fact(_ title: LocalizedStringKey, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.caption).foregroundStyle(Theme.textSecondary)
            Text(value).font(.subheadline).foregroundStyle(Theme.textPrimary)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Recordings — after a restore") {
    NavigationStack {
        RecordingRestoreReviewContent(model: RecordingRestoreReviewModel(preview: PreviewMocks.recordingRestoreReview))
            .navigationTitle("Restored recordings")
            .navigationBarTitleDisplayMode(.inline)
    }
}
#endif
#endif
