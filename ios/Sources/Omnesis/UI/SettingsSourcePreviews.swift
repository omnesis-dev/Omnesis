// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI)
import SwiftUI
#endif

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
@available(iOS 17.0, *)
#Preview("Settings — Manage Apple Health") {
    SettingsView(initialDestination: .source(.appleHealth), previewData: true)
        .environment(PreviewMocks.settingsSourcesStore())
}

@available(iOS 17.0, *)
#Preview("Settings — Manage Movement") {
    SettingsView(initialDestination: .source(.movement), previewData: true)
        .environment(PreviewMocks.settingsSourcesStore())
}

@available(iOS 17.0, *)
#Preview("Settings — Manage Places") {
    SettingsView(initialDestination: .source(.places), previewData: true)
        .environment(PreviewMocks.settingsSourcesStore())
}

@available(iOS 17.0, *)
#Preview("Settings — Manage Photos") {
    SettingsView(initialDestination: .source(.photos), previewData: true)
        .environment(PreviewMocks.settingsSourcesStore())
}

@available(iOS 17.0, *)
#Preview("Settings — Manage Safari") {
    SettingsView(initialDestination: .safari, previewData: true)
        .environment(PreviewMocks.settingsSourcesStore())
}

@available(iOS 17.0, *)
#Preview("Settings — disabled source management") {
    SettingsView(initialDestination: .source(.appleHealth), previewData: true)
        .environment(AppStore.preview(pairedDeviceId: "dev_iphone", appleHealthEnabled: false))
}

@available(iOS 17.0, *)
#Preview("Settings — source management, large text") {
    SettingsView(initialDestination: .source(.photos), previewData: true)
        .environment(PreviewMocks.settingsSourcesStore())
        .dynamicTypeSize(.accessibility2)
}
#endif
