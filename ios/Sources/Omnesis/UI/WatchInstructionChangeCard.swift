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
var watchInstructionsPortalOnly: String {
    String(localized: "Your gateway takes this decision only in its web portal. Open the watch there to decide.")
}

/// What the card says when the change it showed no longer waits (the same
/// words on Android).
var watchInstructionsAlreadyDecided: String {
    String(localized: "This change was already decided.")
}

var watchInstructionsSuperseded: String {
    String(localized: "The agent asked for another change since. This is what waits now.")
}

/// The approve button's words: a passkey the gateway will ask for is named
/// before the owner taps (the same words on Android).
func watchInstructionsApproveLabel(stepUpRequired: Bool) -> String {
    stepUpRequired ? String(localized: "Approve with passkey") : String(localized: "Approve change")
}

/// What a decision that did not go through says, or nil when there is nothing
/// to say: closing the passkey page is the owner changing their mind.
func watchInstructionsFailure(_ error: Error?) -> String? {
    guard let error else { return nil }
    if (error as? GatewayStepUpError) == .cancelled { return nil }
    if let guidance = subscriptionStepUpGuidance(error) { return guidance }
    return String(localized: "Your decision could not be saved. Refresh and try again.")
}

/// The person who asked, for the card's title.
func watchInstructionsAgentName(_ disclosure: WatchDisclosure?) -> String {
    let name = disclosure?.integrationName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return name.isEmpty ? String(localized: "The agent") : name
}

@available(iOS 17.0, *)
extension AppStore {
    /// Whether this app may decide an instruction change here: false only once
    /// `/status` shows a gateway that decides in its portal alone. Before the
    /// status arrives the two answers are offered, and the decision's own 403
    /// still turns the card read-only on such a gateway.
    var watchInstructionsDecidable: Bool {
        gatewayTakesWatchInstructionsDecision(statusSnapshot?.capabilities)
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
    /// The gateway refused this app's decision as one only its portal takes.
    private(set) var portalOnly = false
    private(set) var deciding: WatchInstructionsDecision?
    private(set) var message: String?
    private(set) var decided: WatchInstructionsDecision?
    private var generation = 0

    /// `decidable` is read from the store on every render, so a status that
    /// arrives after the page opened updates the card.
    func presentation(agentName: String, decidable: Bool, portalURL: URL?) -> WatchInstructionChangePresentation? {
        guard let state else { return nil }
        let presentation = WatchInstructionChangePresentation(
            agentName: agentName,
            state: state,
            stepUpRequired: state.change?.stepUpRequired ?? false,
            decidable: decidable && !portalOnly,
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
        } catch is CancellationError {
            return
        } catch {
            // Nothing to decide on a watch the gateway keeps no instructions
            // for; any other failure leaves the last answer standing.
            if current == generation, case GatewayClient.Error.notFound = error { state = nil }
        }
    }

    func decide(_ decision: WatchInstructionsDecision, watchId: String, store: AppStore) async {
        guard deciding == nil, store.watchInstructionsDecidable, !portalOnly,
              let change = state?.change, let client = store.watches else { return }
        generation += 1
        deciding = decision
        message = nil
        decided = nil
        defer { deciding = nil }
        do {
            let (outcome, error) = try await decideWatchInstructionsAndReconcile(
                changeId: change.id,
                decide: {
                    try await client.decideInstructions(
                        watchId: watchId,
                        changeId: change.id,
                        decision: decision,
                        stepUp: StepUpSystemBrowser.confirm
                    )
                },
                reload: { try await client.fetchInstructions(watchId: watchId) }
            )
            switch outcome {
            case .decided(let latest):
                state = latest
                decided = decision
                // The drawer's Privacy count holds this change until re-read.
                await store.refreshPrivacyPendingCount()
            case .superseded(let latest):
                if let latest { state = latest }
                message = state?.change == nil
                    ? watchInstructionsAlreadyDecided
                    : watchInstructionsSuperseded
                await store.refreshPrivacyPendingCount()
            case .failed(let latest):
                if let latest { state = latest }
                if let error, watchInstructionsDecidedOnlyInPortal(error) {
                    // Only the portal decides here: show the change read-only
                    // with the link, instead of two answers that cannot work.
                    portalOnly = true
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
                    Text(String(localized: "\(presentation.agentName) wants to change what happens when this watch fires"))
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
                title: String(localized: "Now"),
                version: presentation.state.current,
                empty: String(localized: "No instructions."),
                proposed: false
            )
            WatchInstructionsVersionBlock(
                title: String(localized: "Proposed"),
                version: change.proposed,
                empty: String(localized: "Remove the instructions."),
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
                        Text(String(localized: "Open in the portal")).frame(maxWidth: .infinity)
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
        guard let asked = change.requestedAt else {
            return String(localized: "Until you approve, firings keep using the current instructions.")
        }
        let when = asked.formatted(.relative(presentation: .named))
        return String(localized: "Asked \(when). Until you approve, firings keep using the current instructions.")
    }

    private var actions: some View {
        VStack(spacing: Theme.Spacing.sm) {
            if presentation.stepUpRequired {
                Text(String(localized: "Approving opens your gateway's own page, where your passkey confirms it."))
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
                        Text(String(localized: "Keep current"))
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
                    ? String(localized: "Approved. Firings now follow the new instructions.")
                    : String(localized: "Kept the current instructions. The agent's change was dropped."),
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
#Preview("Instruction change — deciding") {
    WatchInstructionChangeHarness(presentation: PreviewMocks.watchInstructionChangeDeciding)
}

@available(iOS 17.0, *)
#Preview("Instruction change — failed") {
    WatchInstructionChangeHarness(presentation: PreviewMocks.watchInstructionChangeFailed)
}

@available(iOS 17.0, *)
#Preview("Instruction change — superseded") {
    WatchInstructionChangeHarness(presentation: PreviewMocks.watchInstructionChangeSuperseded)
}

@available(iOS 17.0, *)
#Preview("Instruction change — decided elsewhere") {
    WatchInstructionChangeHarness(presentation: PreviewMocks.watchInstructionChangeAlreadyDecided)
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
