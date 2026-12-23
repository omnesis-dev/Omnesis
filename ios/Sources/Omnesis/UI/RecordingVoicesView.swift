// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The voices the gateway recognises: the owner's, and those of people they
/// record often.
@available(iOS 17.0, *)
struct RecordingVoicesView: View {
    let controller: RecordingVoicesController

    @Environment(AppStore.self) private var store
    @State private var enrolling: VoiceEnrolment?
    @State private var choosingWho = false
    @State private var deleting: VoiceDeletion?

    var body: some View {
        RecordingVoicesContent(
            controller: controller,
            thisDevice: store.pairing?.deviceId,
            onEnrol: { enrolling = $0 },
            onAdd: { choosingWho = true },
            onDelete: { deleting = $0 }
        )
        .navigationTitle("Voices")
        .navigationBarTitleDisplayMode(.inline)
        .task { await reload() }
        .refreshable { await reload() }
        .sheet(isPresented: $choosingWho) {
            RecordingPersonSheet(title: "Add a voice") { who in
                // The passage opens once this sheet is gone: two cannot be up at once.
                Task {
                    try? await Task.sleep(for: .milliseconds(500))
                    enrolling = .other(who, voiceId: nil)
                }
            }
        }
        .sheet(item: $enrolling, onDismiss: controller.clearFailure) { enrolment in
            VoiceEnrolmentSheet(controller: controller, enrolment: enrolment)
        }
        .alert(
            deletionTitle,
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            presenting: deleting
        ) { deletion in
            Button("Delete", role: .destructive) {
                guard let client = store.recordings else { return }
                Task { await controller.delete(deletion, client: client) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { deletion in
            switch deletion {
            case .known:
                Text(String(localized:
                    "Recordings already made keep their speakers. New recordings will not recognise this voice until it is enrolled again."
                ))
            case .mine, .elsewhere:
                Text(
                    String(
                        localized: "Recordings already made keep their speakers. New recordings will not recognise you until you enrol again."
                    )
                )
            }
        }
    }

    private var deletionTitle: String {
        guard case .known(let voice) = deleting else { return String(localized: "Delete your voice?") }
        return String(localized: "Delete \(knownVoiceName(voice))?")
    }

    private func reload() async {
        if let client = store.recordings { await controller.load(client: client) }
    }
}

/// Rendering split from the fetch so every state is previewable.
@available(iOS 17.0, *)
struct RecordingVoicesContent: View {
    let controller: RecordingVoicesController
    var thisDevice: String?
    var onEnrol: (VoiceEnrolment) -> Void = { _ in }
    var onAdd: () -> Void = {}
    var onDelete: (VoiceDeletion) -> Void = { _ in }

    var body: some View {
        List {
            if let failure = controller.failure {
                Section {
                    Label(failure, systemImage: "exclamationmark.triangle")
                        .font(.subheadline)
                        .foregroundStyle(Theme.danger)
                }
            }
            if controller.mine?.ready == false || controller.known?.ready == false {
                Section {
                    Text(
                        String(
                            localized: "Voices cannot be told apart yet: speakers are off on this gateway, or its voice models are still downloading."
                        )
                    )
                    .font(.subheadline)
                    .foregroundStyle(Theme.warning)
                }
            }
            if let mine = controller.mine { mySection(mine) }
            if let known = controller.known { knownSection(known) }
            if controller.loaded, !controller.isOffered {
                Section {
                    Text(String(localized: "This gateway does not recognise voices."))
                        .font(.subheadline)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
        }
        .disabled(controller.busy)
    }

    private func mySection(_ status: SelfVoiceStatus) -> some View {
        Section {
            if let profile = status.profile {
                Text(state(of: profile)).font(.subheadline)
                enrolButton("Enrol again", .mine, ready: status.ready)
                Button("Delete my voice", role: .destructive) { onDelete(.mine) }
            } else {
                enrolButton("Enrol your voice", .mine, ready: status.ready)
            }
            ForEach(controller.elsewhere(thisDevice: thisDevice), id: \.deviceId) { profile in
                row(title: name(of: profile), detail: detail(of: profile), current: profile.current)
                    .swipeActions { deleteButton(.elsewhere(profile)) }
                    .contextMenu { deleteButton(.elsewhere(profile)) }
            }
        } header: {
            Text(String(localized: "Your voice"))
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if status.profile == nil {
                    Text(String(localized: """
                    Enrol your voice and the speaker who sounds like you is named as you in each new recording. \
                    Only a summary of your voice is kept on this gateway, never the audio.
                    """))
                }
                if !controller.elsewhere(thisDevice: thisDevice).isEmpty {
                    Text(String(localized: """
                    A recording is compared with the voice enrolled on the device that made it, or else with the closest one \
                    enrolled elsewhere.
                    """))
                }
            }
        }
    }

    private func knownSection(_ status: KnownVoicesStatus) -> some View {
        Section {
            ForEach(status.voices) { voice in
                Menu {
                    Button("Enrol again", systemImage: "mic") {
                        onEnrol(.other(who(voice), voiceId: voice.id))
                    }
                    .disabled(!status.ready)
                    deleteButton(.known(voice))
                } label: {
                    HStack {
                        row(title: knownVoiceName(voice), detail: detail(of: voice), current: voice.current)
                        Spacer()
                        Image(systemName: "ellipsis").foregroundStyle(Theme.textMuted)
                    }
                    .contentShape(Rectangle())
                }
                .tint(Theme.textPrimary)
            }
            Button(action: onAdd) { Label("Add a voice…", systemImage: "plus") }
                .disabled(!status.ready)
                .accessibilityIdentifier("recording-voices-add")
        } header: {
            Text(String(localized: "Other voices"))
        } footer: {
            Text(String(localized: """
            Enrol the voices of people you record often, such as your family, and the speaker who sounds like one of them is \
            named as them in each new recording. Each person reads the passage aloud themselves; only a summary of their voice \
            is kept, never the audio.
            """))
        }
    }

    private func enrolButton(_ title: LocalizedStringKey, _ enrolment: VoiceEnrolment, ready: Bool) -> some View {
        Button { onEnrol(enrolment) } label: { Label(title, systemImage: "mic") }
            .disabled(!ready)
            .accessibilityIdentifier("recording-voices-enrol-mine")
    }

    private func deleteButton(_ deletion: VoiceDeletion) -> some View {
        Button("Delete", systemImage: "trash", role: .destructive) { onDelete(deletion) }
    }

    private func row(title: String, detail: String, current: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(Theme.textPrimary)
            Text(detail).font(.caption).foregroundStyle(current ? Theme.textSecondary : Theme.warning)
        }
        .multilineTextAlignment(.leading)
        .padding(.vertical, 2)
    }

    private func who(_ voice: KnownVoice) -> RecordingWho {
        voice.personId.map { .person(id: $0, name: voice.name) } ?? .name(voice.name ?? "")
    }

    private func state(of profile: SelfVoiceProfile) -> String {
        guard profile.current else {
            return String(localized: "Enrol again: your voice was enrolled with another voice model, so it is not used.")
        }
        return String(localized: """
        Enrolled here \(date(profile.enrolledAt)) from \(recordingLength(profile.speechMs)) of speech. \
        The speaker who sounds like you is named as you in each new recording.
        """)
    }

    private func name(of profile: SelfVoiceProfile) -> String {
        guard profile.deviceId != nil else { return String(localized: "The web portal") }
        return profile.deviceName ?? String(localized: "A removed device")
    }

    private func detail(of profile: SelfVoiceProfile) -> String {
        if profile.current {
            return String(localized: "\(date(profile.enrolledAt)) · \(recordingLength(profile.speechMs)) of speech")
        }
        return profile.deviceName == nil
            ? String(localized: "Enrolled with another voice model")
            : String(localized: "Enrolled with another voice model: enrol again on that device")
    }

    private func detail(of voice: KnownVoice) -> String {
        voice.current
            ? String(localized: "Enrolled \(date(voice.enrolledAt))")
            : String(localized: "Enrolled with another voice model: enrol again")
    }

    private func date(_ date: Date?) -> String {
        date?.formatted(date: .abbreviated, time: .omitted) ?? "–"
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Recordings — voices") {
    NavigationStack {
        RecordingVoicesContent(controller: PreviewMocks.recordingVoices(enrolled: true), thisDevice: "phone")
            .navigationTitle("Voices")
            .navigationBarTitleDisplayMode(.inline)
    }
}
#endif
#endif
