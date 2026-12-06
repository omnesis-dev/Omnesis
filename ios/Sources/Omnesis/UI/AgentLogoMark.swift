// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftDraw
import SwiftUI

/// Who an Audit row is about, drawn small before its sentence: the logo of
/// the app the agent signed in from when Omnesis recognises it
/// (`agentBrandMark`), else the kind of the paired device that asked, else
/// the generic external caller. The portal draws the same mark
/// (`CallerMark`).
///
/// Logos come from the paired gateway, never from the app bundle.
@available(iOS 17.0, *)
struct AgentLogoMark: View {
    @Environment(AppStore.self) private var store: AppStore?
    @Environment(\.colorScheme) private var colorScheme

    let clientName: String?
    let deviceKind: String?
    var size: CGFloat = 16

    @State private var image: UIImage?

    init(clientName: String?, deviceKind: String? = nil, size: CGFloat = 16) {
        self.clientName = clientName
        self.deviceKind = deviceKind
        self.size = size
    }

    init(agent: PrivacyExternalAgent?, size: CGFloat = 16) {
        self.init(clientName: agent?.clientName, deviceKind: agent?.deviceKind, size: size)
    }

    #if DEBUG
    /// A mark with its image already in hand, for previews and snapshots.
    init(clientName: String?, previewImage: UIImage?, size: CGFloat = 16) {
        self.init(clientName: clientName, size: size)
        _image = State(initialValue: previewImage)
    }
    #endif

    private var brand: AgentBrandMark? {
        agentBrandMark(clientName: clientName)
    }

    var body: some View {
        Group {
            if case .provider(let id) = brand, image == nil {
                ProviderIcon(providerId: id, size: size)
            } else if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
            } else {
                Image(systemName: fallbackSymbol)
                    .resizable()
                    .scaledToFit()
                    .fontWeight(.medium)
                    .foregroundStyle(Theme.textSecondary)
                    .padding(size * 0.08)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .task(id: "\(store?.admin?.baseURL.absoluteString ?? "preview")/\(clientName ?? "")/\(colorScheme)") {
            guard case .portalImage(let path) = brand, let admin = store?.admin else { return }
            let fetched = await AgentLogoCache.shared.image(path: path, admin: admin, colorScheme: colorScheme)
            guard !Task.isCancelled, let fetched else { return }
            image = fetched
        }
    }

    private var fallbackSymbol: String {
        if let deviceKind, !deviceKind.isEmpty { return DeviceKindMeta.icon(deviceKind) }
        // An arrow leaving an enclosure: something outside the boundary,
        // reaching in. The same glyph the exchange spine draws for a caller.
        return "arrow.up.forward.square"
    }
}

/// The agent logos read so far, per gateway and appearance, so a long Audit
/// list fetches each once.
@available(iOS 17.0, *)
@MainActor
private final class AgentLogoCache {
    static let shared = AgentLogoCache()
    private var images: [String: UIImage] = [:]
    private var tasks: [String: Task<UIImage?, Never>] = [:]

    func image(path: String, admin: AdminClient, colorScheme: ColorScheme) async -> UIImage? {
        let key = "\(admin.baseURL.absoluteString)/\(path)/\(colorScheme)"
        if let image = images[key] { return image }
        if let task = tasks[key] { return await task.value }
        let task = Task<UIImage?, Never> {
            guard let data = try? await admin.agentLogo(path: path) else { return nil }
            if path.hasSuffix(".png") { return UIImage(data: data) }
            return ProviderSVGRenderer.render(data, colorScheme: colorScheme)
        }
        tasks[key] = task
        let result = await task.value
        tasks[key] = nil
        if let result { images[key] = result }
        return result
    }
}

#if DEBUG
#Preview("Agent logo marks") {
    VStack(alignment: .leading, spacing: 12) {
        HStack(spacing: 8) {
            AgentLogoMark(clientName: "Claude Code", previewImage: UIImage(systemName: "sparkle"))
            Text("Claude Code (image in hand)")
        }
        HStack(spacing: 8) {
            AgentLogoMark(clientName: nil, deviceKind: "cli")
            Text("A CLI device")
        }
        HStack(spacing: 8) {
            AgentLogoMark(clientName: "Studio Northstar")
            Text("An app Omnesis does not recognise")
        }
    }
    .scaledFont(size: 13)
    .padding()
    .background(Theme.bgPrimary)
    .environment(AppStore.preview())
    .omnesisColorScheme()
}
#endif

#endif
