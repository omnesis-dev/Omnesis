// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI)
import SwiftUI
#endif

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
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
#endif
