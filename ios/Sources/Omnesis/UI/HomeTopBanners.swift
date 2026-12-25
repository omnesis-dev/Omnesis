// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// What sits above the home section: a waiting access request first, then devices
/// waiting to pair, then the permission and notification problems. Only the first shows
/// until the owner asks for the others, and none of them covers the section.
@available(iOS 17.0, *)
struct HomeTopBanners: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.menuPresentation) private var menu
    /// Which waiting access requests the banner was dismissed for.
    @State private var accessBannerState = AccessPendingRequestBannerState()
    /// Which waiting pairing requests the banner was dismissed for.
    @State private var pairingBannerState = PairingRequestBannerState()
    private let pairingRequests = PendingPairingRequests.shared
    /// Off while the section below already lists what waits for the owner.
    var showsApprovals = true
    /// Opens the review sheet on a request the access banner named.
    let onReviewAccess: (AccessPendingRequest) -> Void
    let onOpenSettings: (SettingsDestination) -> Void

    /// What restarts the pairing-request reads: the app coming to the front, a different
    /// pairing, scopes or gateway status, and a notification or decision asking for a fresh read.
    private struct PairingWatch: Equatable {
        let active: Bool
        let kinds: DeviceApprovalKinds
        let deviceId: String?
        let nudge: Int
    }

    private var nowMillis: Double {
        Date().timeIntervalSince1970 * 1000
    }

    private var approvalKinds: DeviceApprovalKinds {
        DeviceApprovalKinds(
            tailscaleEmbed: store.statusSnapshot?.tailscaleEmbed == true,
            scopes: store.pairing?.scopes
        )
    }

    var body: some View {
        HomeNoticeStack(notices: notices)
            .task(id: PairingWatch(
                active: scenePhase == .active,
                kinds: approvalKinds,
                deviceId: store.pairing?.deviceId,
                nudge: pairingRequests.refreshRequests
            )) { await watchPairingRequests() }
    }

    /// Everything there is to say, the most urgent first. What waits for approval is left to the menu's own row while
    /// that is on screen beside the section.
    private var notices: [HomeNotice] {
        (showsApprovals && !menu.showsSidebar ? approvalNotices : []) + problemNotices
    }

    private var approvalNotices: [HomeNotice] {
        var notices: [HomeNotice] = []
        if let offer = accessBannerState.offer(from: store.pendingAccessRequests, nowMillis: Int64(nowMillis)) {
            notices.append(HomeNotice(id: "access") {
                AccessPendingRequestBanner(
                    offer: offer,
                    onReview: { onReviewAccess(offer.newest) },
                    onDismiss: { accessBannerState.dismiss(store.pendingAccessRequests, nowMillis: Int64(nowMillis)) }
                )
            })
        }
        if let offer = pairingBannerState.offer(
            from: pairingRequests.requests,
            tailscale: pairingRequests.tailscaleRequests,
            nowMillis: nowMillis
        ) {
            notices.append(HomeNotice(id: "pairing") { pairingBanner(offer) })
        }
        return notices
    }

    private var problemNotices: [HomeNotice] {
        var notices: [HomeNotice] = []
        if !store.degradedSourcePermissions.isEmpty {
            notices.append(HomeNotice(id: "permissions") {
                attentionBanner(problems: store.degradedSourcePermissions, warning: nil)
            })
        }
        // Gateway push setup is explained in Settings → Notifications, not here: it asks whoever runs the
        // gateway to act, and there is nothing to do about it on this phone.
        if NotificationWarningDismissal.shouldShowWarning(
            health: store.pushDeliveryHealth,
            dismissed: store.notificationWarningDismissed
        ) {
            notices.append(HomeNotice(id: "notifications") {
                attentionBanner(problems: [], warning: store.pushDeliveryHealth.warning)
            })
        }
        return notices
    }

    private func pairingBanner(_ offer: PairingRequestBannerOffer) -> some View {
        PairingRequestBanner(
            offer: offer,
            onReview: {
                pairingRequests.requestOpen()
                onOpenSettings(.devices)
            },
            onDismiss: {
                pairingBannerState.dismiss(
                    pairingRequests.requests,
                    tailscale: pairingRequests.tailscaleRequests,
                    nowMillis: nowMillis
                )
            }
        )
    }

    private func attentionBanner(problems: [SourcePermissionProblem], warning: (title: String, detail: String)?) -> some View {
        AppAttentionBanner(
            problems: problems,
            notificationWarning: warning,
            onOpenPermissions: { onOpenSettings(.permissions(sourceId: nil)) },
            onOpenNotificationSettings: {
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    UIApplication.shared.open(url)
                }
            },
            onDismissNotification: { store.dismissNotificationWarning() }
        )
    }

    /// Reads the devices waiting for approval while the app is in front, and again every
    /// `pollInterval`: a request made while this phone was offline for its notification
    /// still reaches the banner. Only the kinds this build and gateway offer are asked; a
    /// phone offered neither asks nothing.
    private func watchPairingRequests() async {
        let kinds = approvalKinds
        guard kinds.any else {
            pairingRequests.clear()
            return
        }
        guard scenePhase == .active else { return }
        while !Task.isCancelled {
            await pairingRequests.refresh(kinds: kinds, client: store.admin)
            do {
                try await Task.sleep(for: PendingPairingRequests.pollInterval)
            } catch {
                return
            }
        }
    }
}

/// One thing to say above the home section.
@available(iOS 17.0, *)
struct HomeNotice: Identifiable {
    let id: String
    let content: AnyView

    init(id: String, @ViewBuilder content: () -> some View) {
        self.id = id
        self.content = AnyView(content())
    }
}

/// The most urgent of `notices`, and a row that shows the rest, so several at once never push the section away.
@available(iOS 17.0, *)
struct HomeNoticeStack: View {
    let notices: [HomeNotice]
    @State var showsAll = false

    var body: some View {
        VStack(spacing: 0) {
            ForEach(showsAll ? notices : Array(notices.prefix(1))) { $0.content }
            if notices.count > 1 {
                Button { withAnimation { showsAll.toggle() } } label: {
                    HStack(spacing: Theme.Spacing.xs) {
                        Text(label)
                        Image(systemName: "chevron.down")
                            .rotationEffect(.degrees(showsAll ? 180 : 0))
                            .accessibilityHidden(true)
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .frame(maxWidth: .infinity, minHeight: Theme.tapTarget)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .background(Theme.bgSecondary)
                .overlay(alignment: .bottom) { Divider().background(Theme.borderLight) }
                .accessibilityIdentifier("home.moreNotices")
            }
        }
        .onChange(of: notices.count) { _, count in
            if count < 2 { showsAll = false }
        }
    }

    private var label: String {
        if showsAll { return String(localized: "Show less") }
        let more = notices.count - 1
        return more == 1 ? String(localized: "1 more notice") : String(localized: "\(more) more notices")
    }
}

#if DEBUG
@available(iOS 17.0, *)
@MainActor
private func homeTopBannersPreview() -> some View {
    PendingPairingRequests.shared.seedForPreview(PreviewMocks.pairingRequestsWithTrust.rows, tailscale: PreviewMocks.tailscaleJoinRows)
    return VStack(spacing: 0) {
        HomeTopBanners(onReviewAccess: { _ in }, onOpenSettings: { _ in })
        Spacer()
    }
    .background(Theme.bgPrimary)
    .environment(AppStore.preview(pendingAccessRequests: [PreviewMocks.accessPendingRequests[0]]))
}

@available(iOS 17.0, *)
#Preview("Home banners — access and pairing requests") {
    homeTopBannersPreview()
}
#endif
#endif
