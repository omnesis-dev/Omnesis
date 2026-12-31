// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Connects a server for one kind of work: its name, address and key, filled in as far as the
/// service is known. It closes once connected, and its models are then listed on the page it came from.
struct DesktopAIServerPage: View {
    let provider: DesktopAIProvider
    let preset: ProviderPreset?
    let model: DesktopAISettingsModel
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var address: String
    @State private var key = ""
    @State private var working = false
    @State private var problem: String?
    @State private var askingToReach = false

    init(provider: DesktopAIProvider, preset: ProviderPreset?, model: DesktopAISettingsModel) {
        self.provider = provider
        self.preset = preset
        self.model = model
        _name = State(initialValue: preset?.id ?? "")
        _address = State(initialValue: preset?.defaultUrl ?? "")
    }

    /// A cloud service is reached at its own address with a key; any other server at one the person gives.
    private var cloud: Bool {
        preset.map { !$0.isLocal } ?? false
    }

    var body: some View {
        DesktopSettingsSubpage(
            title: cloud ? "Connect \(provider.name)" : "Connect another server",
            subtitle: cloud ? "\(provider.name) may charge for use. You choose the model next."
                : "Your library’s computer must be able to reach it. You choose the model next.",
            icon: AnyView(DesktopProviderMark(brandId: provider.brandId, symbol: provider.symbol, size: 44, context: model.context))
        ) {
            DesktopSection(title: nil) {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                    if !cloud {
                        DesktopLabeledField(label: "Name", text: $name, placeholder: "home-server", identifier: "server-name")
                        DesktopLabeledField(
                            label: "Address", text: $address, placeholder: "http://localhost:8004", identifier: "server-address"
                        )
                    }
                    DesktopLabeledField(
                        label: "API key", text: $key, secure: true,
                        placeholder: cloud ? "Paste your key" : "Leave empty if the server doesn’t need one", identifier: "server-key"
                    )
                    if let problem { DesktopInlineNotice(tone: .error, text: problem) }
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        Button(working ? "Connecting…" : "Connect") { model.context?.run { _ in await connect() } }
                            .buttonStyle(DesktopButtonStyle(primary: true))
                            .disabled(working || trimmed(name).isEmpty || trimmed(address).isEmpty || (cloud && trimmed(key).isEmpty))
                            .keyboardShortcut(.defaultAction)
                            .accessibilityIdentifier("server-save")
                        if working { DesktopActivityIndicator().controlSize(.small) }
                    }
                }
            }
        }
        .onDisappear { key = "" }
        .modifier(DesktopReachServiceQuestion(name: cloud ? provider.name : trimmed(name), isPresented: $askingToReach) {
            model.context?.run { _ in await connect(allowing: true) }
        })
    }

    private func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// What is wrong with the name or address, before anything is sent.
    static func problem(name: String, address: String, overview: ModelsOverview?) -> String? {
        guard name.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]*$", options: .regularExpression) != nil else {
            return "Use letters, numbers, dots and dashes in the name."
        }
        if overview?.inference.backends[name] != nil || ["local", "codex", "claude-code", "anthropic"].contains(name) {
            return "Another service already uses this name."
        }
        guard let url = URL(string: address), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host?.isEmpty == false else {
            return "Enter an address that starts with http:// or https://."
        }
        return nil
    }

    private func connect(allowing: Bool = false) async {
        let name = trimmed(name), address = trimmed(address)
        problem = Self.problem(name: name, address: address, overview: model.overview)
        guard problem == nil else { return }
        if !allowing, model.needsPermission(toReach: address) {
            askingToReach = true
            return
        }
        working = true
        defer { working = false }
        do {
            try await model.connectServer(name: name, address: address, apiKey: trimmed(key), preset: preset, allowing: allowing)
            dismiss()
        } catch DesktopAISettingsModel.ConnectFailure.keyRefused {
            problem = "\(cloud ? provider.name : trimmed(name)) didn’t accept that key. Check it and try again."
        } catch DesktopAISettingsModel.ConnectFailure.unreachable {
            problem = cloud
                ? "\(provider.name) didn’t answer. Check that it is available, then try again."
                : "Your library’s computer couldn’t use this address. Check it, and that the server is running."
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t connect \(provider.name). Try again.")
        }
    }
}
