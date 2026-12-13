// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import SwiftUI

/// A developer note: when the library runs in developer mode, its owner can flag what looks wrong
/// on a document or a person for whoever develops Omnesis, as the portal and the phone apps can.
enum DesktopDeveloperNote {
    static func file(targetType: String, targetId: String, label: String, note: String, api: DesktopAPI) async throws {
        var context: [String: Any] = ["platform": "macos", "label": label]
        let info = Bundle.main.infoDictionary
        if let version = info?["CFBundleShortVersionString"] as? String, !version.isEmpty { context["appVersion"] = version }
        if let build = info?["CFBundleVersion"] as? String, !build.isEmpty { context["appBuild"] = build }
        try await api.mutate("POST", "dev/annotations", body: [
            "targetType": targetType, "targetId": targetId, "note": note, "context": context,
        ])
    }
}

/// The sheet that writes one developer note about what is on screen.
struct DesktopDeveloperNoteSheet: View {
    let subject: String
    let save: @MainActor (String) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text("Flag for the developer").font(DesktopDesignTokens.Typography.section)
            Text("Describe what looks wrong about “\(subject)”. The note is kept in your library for whoever develops Omnesis.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            TextEditor(text: $note).font(DesktopDesignTokens.Typography.body)
                .frame(minHeight: 120)
                .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control).strokeBorder(DesktopTheme.border))
                .accessibilityIdentifier("developer-note-text")
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.buttonStyle(DesktopButtonStyle())
                DesktopActionButton(title: "Save Note", workingTitle: "Saving…", primary: true) {
                    try await save(note.trimmingCharacters(in: .whitespacesAndNewlines))
                    dismiss()
                }
                .disabled(note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("developer-note-save")
            }
        }
        .padding(DesktopDesignTokens.Space.large)
        .frame(width: 440)
    }
}
