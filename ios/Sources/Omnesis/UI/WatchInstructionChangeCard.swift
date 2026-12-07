// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import Observation
import SwiftUI

// A change to what a connected app's watch does when it fires, at the top of
// the watch's page: what firings do now beside what the agent asked for, and
// the owner's two answers. The portal shows the same decision in the same
// place. Until the owner approves, firings keep using the current
// instructions; keeping them drops the change.

/// Everything the card shows, apart from the fetch.
struct WatchInstructionChangePresentation: Equatable {
    /// Who asked, as the owner named the connection or device.
    var agentName: String
    var state: WatchInstructionsState
    /// Approving will ask for the owner's passkey on the gateway's page.
    var stepUpRequired = false
    /// The gateway takes this app's decision; one without it decides only in
    /// its portal, and the card shows the change without the two answers.
    var decidable = true
    var deciding: WatchInstructionsDecision?
    /// Why the last decision did not go through, or what changed meanwhile.
    var message: String?
    /// The decision the gateway just took, said once after it lands.
    var decided: WatchInstructionsDecision?
    /// The watch's page in the gateway's portal, offered where only the portal
    /// decides.
    var portalURL: URL?

    /// Whether the card has anything to show.
    var isVisible: Bool {
        state.change != nil || decided != nil || message != nil
    }
}

/// What a gateway that decides only in its portal says in place of the two
/// answers (the same words on Android).
let watchInstructionsPortalOnly =
    "Your gateway takes this decision only in its web portal. Open the watch there to decide."

/// The approve button's words: a passkey the gateway will ask for is named
/// before the owner taps (the same words on Android).
func watchInstructionsApproveLabel(stepUpRequired: Bool) -> String {
    stepUpRequired ? "Approve with passkey" : "Approve change"
}

/// What a decision that did not go through says, or nil when there is nothing
/// to say: closing the passkey page is the owner changing their mind.
func watchInstructionsFailure(_ error: Error?) -> String? {
    guard let error else { return nil }
    if (error as? GatewayStepUpError) == .cancelled { return nil }
    if let guidance = subscriptionStepUpGuidance(error) { return guidance }
    return "Your decision could not be saved. Refresh and try again."
}

/// The person who asked, for the card's title.
func watchInstructionsAgentName(_ disclosure: WatchDisclosure?) -> String {
    let name = disclosure?.integrationName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return name.isEmpty ? "The agent" : name
}

@available(iOS 17.0, *)
extension AppStore {
    /// Whether this app may decide an instruction change here. False until
    /// `/status` has been read, and on a gateway that decides only in its portal.
    var watchInstructionsDecidable: Bool {
        statusSnapshot?.capabilities.supportsWatchInstructionsDecide ?? false
    }
}

/// Reads a watch's instructions and decides a change waiting on it. Absent
/// instructions (a watch no connected app keeps, or a gateway without them)
/// leave the card empty and say nothing.
@available(iOS 17.0, *)
@MainActor
@Observable
final class WatchInstructionChangeController {
    private(set) var state: WatchInstructionsState?
    private(set) var stepUpRequired = false
    private(set) var decidable = true
    private(set) var deciding: WatchInstructionsDecision?
    private(set) var message: String?
    private(set) var decided: WatchInstructionsDecision?
    private var generation = 0

    func presentation(agentName: String, portalURL: URL?) -> WatchInstructionChangePresentation? {
        guard let state else { return nil }
        let presentation = WatchInstructionChangePresentation(
            agentName: agentName,
            state: state,
            stepUpRequired: stepUpRequired,
            decidable: decidable,
            deciding: deciding,
            message: message,
            decided: decided,
            portalURL: portalURL
        )
        return presentation.isVisible ? presentation : nil
    }

    func load(watchId: String, store: AppStore) async {
        guard deciding == nil else { return }
        generation += 1
        let current = generation
        guard let client = store.watches else {
            state = nil
            return
        }
        do {
            let loaded = try await client.fetchInstructions(watchId: watchId)
            guard current == generation else { return }
            state = loaded
            decidable = store.watchInstructionsDecidable
        } catch is CancellationError {
            return
        } catch {
            // Nothing to decide on a watch the gateway keeps no instructions
            // for; any other failure leaves the last answer standing.
            if current == generation, case GatewayClient.Error.notFound = error { state = nil }
            return
        }
        guard state?.change != nil, decidable, let privacy = store.privacy else { return }
        let required = await watchApprovalStepUpRequired(privacy, supported: store.watchApprovalStepUpEnabled)
        if current == generation { stepUpRequired = required }
    }

    func decide(_ decision: WatchInstructionsDecision, watchId: String, store: AppStore) async {
        guard deciding == nil, decidable, let change = state?.change, let client = store.watches else { return }
        generation += 1
        deciding = decision
        message = nil
        decided = nil
        defer { deciding = nil }
        let stepUp = store.watchApprovalStepUpEnabled ? StepUpSystemBrowser.confirm : nil
        do {
            let (outcome, error) = try await decideWatchInstructionsAndReconcile(
                changeId: change.id,
                decide: {
                    try await client.decideInstructions(
                        watchId: watchId,
                        changeId: change.id,
                        decision: decision,
                        stepUp: stepUp
                    )
                },
                reload: { try await client.fetchInstructions(watchId: watchId) }
            )
            switch outcome {
            case .decided(let latest):
                state = latest
                decided = decision
            case .superseded(let latest):
                if let latest { state = latest }
                message = state?.change == nil
                    ? "This change was already decided."
                    : "The agent asked for another change since. This is what waits now."
            case .failed(let latest):
                if let latest { state = latest }
                if let error, watchInstructionsDecidedOnlyInPortal(error) {
                    // Only the portal decides here: show the change read-only
                    // with the link, instead of two answers that cannot work.
                    decidable = false
                } else {
                    message = watchInstructionsFailure(error)
                }
            }
        } catch is CancellationError {
            return
        } catch {
            message = watchInstructionsFailure(error)
        }
    }
}

/// The decision itself. Render-only, so previews and snapshots show every
/// state without a gateway.
@available(iOS 17.0, *)
struct WatchInstructionChangeCard: View {
    let presentation: WatchInstructionChangePresentation
    var onDecide: (WatchInstructionsDecision) -> Void = { _ in }

    var body: some View {
        if let change = presentation.state.change {
            pending(change)
        } else {
            settled
        }
    }

    private func pending(_ change: WatchInstructionsChange) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            HStack(alignment: .top, spacing: Theme.Spacing.md) {
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.warning)
                    .frame(width: 26, height: 26)
                    .background(Theme.warning.opacity(0.13))
                    .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.small))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(presentation.agentName) wants to change what happens when this watch fires")
                        .scaledFont(size: 15, weight: .semibold)
                        .foregroundStyle(Theme.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Text(lede(change))
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            WatchInstructionsVersionBlock(
                title: "Now",
                version: presentation.state.current,
                empty: "No instructions.",
                proposed: false
            )
            WatchInstructionsVersionBlock(
                title: "Proposed",
                version: change.proposed,
                empty: "Remove the instructions.",
                proposed: true
            )
            if let message = presentation.message {
                Label(message, systemImage: "exclamationmark.triangle")
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.warning)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if presentation.decidable {
                actions
            } else {
                Label(watchInstructionsPortalOnly, systemImage: "info.circle")
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let portalURL = presentation.portalURL {
                    Link(destination: portalURL) {
                        Text("Open in the portal").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("watch-instruction-change-portal")
                }
            }
        }
        .padding(Theme.Spacing.md)
        .background(Theme.bgSecondary)
        .overlay {
            RoundedRectangle(cornerRadius: Theme.Radius.medium)
                .stroke(Theme.warning.opacity(0.45), lineWidth: 1)
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
        .accessibilityIdentifier("watch-instruction-change")
    }

    private func lede(_ change: WatchInstructionsChange) -> String {
        let suffix = "Until you approve, firings keep using the current instructions."
        guard let asked = change.requestedAt else { return suffix }
        return "Asked \(asked.formatted(.relative(presentation: .named))). \(suffix)"
    }

    private var actions: some View {
        VStack(spacing: Theme.Spacing.sm) {
            if presentation.stepUpRequired {
                Text("Approving opens your gateway's own page, where your passkey confirms it.")
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Button {
                onDecide(.approve)
            } label: {
                Group {
                    if presentation.deciding == .approve {
                        ProgressView()
                    } else {
                        Text(watchInstructionsApproveLabel(stepUpRequired: presentation.stepUpRequired))
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("watch-instruction-change-approve")
            Button {
                onDecide(.keep)
            } label: {
                Group {
                    if presentation.deciding == .keep {
                        ProgressView()
                    } else {
                        Text("Keep current")
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("watch-instruction-change-keep")
        }
        .disabled(presentation.deciding != nil)
    }

    /// After a decision, or a change that no longer waits: one line.
    @ViewBuilder
    private var settled: some View {
        if let decided = presentation.decided {
            Label(
                decided == .approve
                    ? "Approved. Firings now follow the new instructions."
                    : "Kept the current instructions. The agent's change was dropped.",
                systemImage: "checkmark.circle"
            )
            .scaledFont(size: 13)
            .foregroundStyle(Theme.success)
            .fixedSize(horizontal: false, vertical: true)
        } else if let message = presentation.message {
            Label(message, systemImage: "info.circle")
                .scaledFont(size: 13)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// One version of a watch's instructions: the agent's own words, quoted
/// exactly, and the start it asks for.
@available(iOS 17.0, *)
private struct WatchInstructionsVersionBlock: View {
    let title: String
    let version: PrivacyWatchInstructions?
    let empty: String
    let proposed: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title.uppercased())
                .scaledFont(size: 11, weight: .semibold)
                .tracking(0.5)
                .foregroundStyle(proposed ? Theme.accent : Theme.textSecondary)
            VStack(alignment: .leading, spacing: 6) {
                Text(version?.instructions ?? empty)
                    .scaledFont(size: 14)
                    .foregroundStyle(version?.instructions == nil ? Theme.textSecondary : Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                if let prefer = version?.prefer {
                    Text(prefer.text)
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.md)
            .background(Theme.bgPrimary)
            .overlay {
                RoundedRectangle(cornerRadius: Theme.Radius.small)
                    .stroke(proposed ? Theme.accent.opacity(0.6) : Theme.border, lineWidth: 1)
            }
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.small))
        }
        .accessibilityElement(children: .combine)
    }
}

#if DEBUG
@available(iOS 17.0, *)
private struct WatchInstructionChangeHarness: View {
    let presentation: WatchInstructionChangePresentation

    var body: some View {
        ScrollView {
            WatchInstructionChangeCard(presentation: presentation)
                .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary)
        .omnesisColorScheme()
    }
}

@available(iOS 17.0, *)
#Preview("Instruction change — waiting") {
    WatchInstructionChangeHarness(presentation: PreviewMocks.watchInstructionChange)
}

@available(iOS 17.0, *)
#Preview("Instruction change — passkey") {
    var presentation = PreviewMocks.watchInstructionChange
    presentation.stepUpRequired = true
    return WatchInstructionChangeHarness(presentation: presentation)
}

@available(iOS 17.0, *)
#Preview("Instruction change — removes instructions") {
    WatchInstructionChangeHarness(presentation: PreviewMocks.watchInstructionRemoval)
}

@available(iOS 17.0, *)
#Preview("Instruction change — portal only") {
    var presentation = PreviewMocks.watchInstructionChange
    presentation.decidable = false
    presentation.portalURL = URL(string: "https://gateway.example.test:7942/portal/watches/w-invoice")
    return WatchInstructionChangeHarness(presentation: presentation)
}

@available(iOS 17.0, *)
#Preview("Instruction change — approved") {
    var presentation = PreviewMocks.watchInstructionChange
    presentation.state = WatchInstructionsState(current: presentation.state.change?.proposed, change: nil)
    presentation.decided = .approve
    return WatchInstructionChangeHarness(presentation: presentation)
}
#endif
#endif
