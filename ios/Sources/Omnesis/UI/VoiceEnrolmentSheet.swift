// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Someone reads a passage aloud, or a clip of them is sent, to enrol their voice.
@available(iOS 17.0, *)
struct VoiceEnrolmentSheet: View {
    let controller: RecordingVoicesController
    let enrolment: VoiceEnrolment

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var recorder = VoiceClipRecorder()
    @State private var picking = false

    /// The gateway's own limit on a clip.
    private static let maxClipBytes = 10 * 1024 * 1024

    private var minSpeechMs: Double {
        switch enrolment {
        case .mine: controller.mine?.minSpeechMs ?? defaultVoiceSpeechMs
        case .other: controller.known?.minSpeechMs ?? defaultVoiceSpeechMs
        }
    }

    var body: some View {
        NavigationStack {
            VoiceEnrolmentContent(
                enrolment: enrolment,
                minSeconds: Int((minSpeechMs / 1000).rounded()),
                recordingSince: recorder.startedAt,
                busy: controller.busy,
                problem: recorder.problem,
                failure: controller.failure,
                onRecord: {
                    controller.clearFailure()
                    Task { await recorder.start() }
                },
                onStop: { if let clip = recorder.finish() { send(clip) } },
                onPick: { picking = true }
            )
            .navigationTitle(enrolment == .mine ? "Your voice" : "Add a voice")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(controller.busy)
                }
            }
        }
        .interactiveDismissDisabled(recorder.isRecording || controller.busy)
        .onDisappear { recorder.cancel() }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.audio]) { result in
            if case .success(let url) = result { sendFile(url) }
        }
        .omnesisColorScheme()
    }

    private func send(_ clip: RecordingsClient.VoiceClip) {
        guard let client = store.recordings else { return }
        Task { if await controller.enrol(enrolment, clip: clip, client: client) { dismiss() } }
    }

    private func sendFile(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        guard size <= Self.maxClipBytes else {
            controller.report(String(localized: "This recording is too large. Send one of at most 10 MB."))
            return
        }
        guard let data = try? Data(contentsOf: url), !data.isEmpty else {
            controller.report(String(localized: "The file could not be read."))
            return
        }
        let type = UTType(filenameExtension: url.pathExtension)
        send(RecordingsClient.VoiceClip(
            data: data,
            filename: "voice.\(type?.preferredFilenameExtension ?? "audio")",
            contentType: type?.preferredMIMEType ?? "application/octet-stream"
        ))
    }
}

@available(iOS 17.0, *)
struct VoiceEnrolmentContent: View {
    let enrolment: VoiceEnrolment
    let minSeconds: Int
    var recordingSince: Date?
    var busy = false
    var problem: VoiceClipRecorder.Problem?
    var failure: String?
    var onRecord: () -> Void = {}
    var onStop: () -> Void = {}
    var onPick: () -> Void = {}

    private var prompt: String {
        switch enrolment {
        case .mine:
            String(localized: """
            Somewhere quiet, read this aloud at your usual pace — at least \(minSeconds) seconds of speech:
            """)
        case .other(let who, _):
            String(localized: """
            Ask \(who.label ?? String(localized: "this person")) to read this aloud, alone and somewhere quiet, \
            at their usual pace — at least \(minSeconds) seconds of speech:
            """)
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
                Text(prompt)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                Text(voiceEnrolmentPassage)
                    .font(.title3)
                    .foregroundStyle(Theme.textPrimary)
                    .lineSpacing(4)
                    .padding(Theme.Spacing.lg)
                    .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.pill))
            }
            .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .safeAreaInset(edge: .bottom) { controls }
    }

    private var controls: some View {
        VStack(spacing: Theme.Spacing.md) {
            if let failure {
                Text(failure).font(.footnote).foregroundStyle(Theme.danger)
            } else if let problem {
                problemText(problem)
            }
            if busy {
                ProgressView { Text(String(localized: "Enrolling…")) }.frame(minHeight: 50)
            } else if let recordingSince {
                TimelineView(.periodic(from: recordingSince, by: 1)) { context in
                    Text(String(localized: "Recording · \(recordingClock(context.date.timeIntervalSince(recordingSince)))"))
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(Theme.danger)
                }
                Button(action: onStop) {
                    Label("Stop and enrol", systemImage: "stop.fill").frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("voice-enrol-stop")
            } else {
                Button(action: onRecord) {
                    Label("Record", systemImage: "mic.fill").frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("voice-enrol-record")
                Button("Send a recording…", action: onPick)
                    .frame(minHeight: Theme.tapTarget)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(Theme.Spacing.lg)
        .background(Theme.bgPrimary)
        .overlay(alignment: .top) { Divider() }
    }

    @ViewBuilder
    private func problemText(_ problem: VoiceClipRecorder.Problem) -> some View {
        switch problem {
        case .denied:
            Text(String(localized: "Omnesis may not use the microphone.")).font(.footnote).foregroundStyle(Theme.danger)
            Button("Open iPhone Settings") {
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            }
            .font(.footnote)
        case .failed:
            Text(String(localized: "The microphone could not be opened.")).font(.footnote).foregroundStyle(Theme.danger)
        case .interrupted:
            Text(String(localized: "The recording was interrupted. Read the passage again.")).font(.footnote).foregroundStyle(Theme.warning)
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Recordings — enrol a voice") {
    NavigationStack {
        VoiceEnrolmentContent(enrolment: .mine, minSeconds: 20)
            .navigationTitle("Your voice")
            .navigationBarTitleDisplayMode(.inline)
    }
}
#endif
#endif
