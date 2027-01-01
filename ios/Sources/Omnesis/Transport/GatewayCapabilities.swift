// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The `capabilities` map on `GET /status`: the optional features this
/// gateway serves, each as the range of protocol versions it speaks. A
/// client offers a feature only when its own version is in range.
public struct GatewayCapabilities: Decodable, Equatable, Sendable {
    /// Starting a chat about a task (`POST /tasks/:id/conversation`).
    public let taskConversations: GatewayCapabilityRange?
    public let taskNoteCapture: GatewayCapabilityRange?
    /// A phone capturing web pages with a web-only token of its own, which
    /// the gateway keeps to that one scope (the Safari extension).
    public let phoneWebCapture: GatewayCapabilityRange?
    /// Putting this install's device key on its own device row (`POST /devices/key/bind`).
    public let deviceKeyBinding: GatewayCapabilityRange?
    /// Confirming a refused request with the owner's passkey on the gateway's page
    /// (`POST /admin/step-up/page`, see `GatewayStepUp`).
    public let appStepUp: GatewayCapabilityRange?
    /// Approving a watch request asks this app for the passkey when the app
    /// says it can run the step-up (`X-Omnesis-App-Step-Up`). Present while
    /// Watches is on.
    public let watchApprovalStepUp: GatewayCapabilityRange?
    /// Creating and changing access levels from a paired phone.
    public let accessLevelEditing: GatewayCapabilityRange?
    /// The owner decisions a portal session takes, taken by a paired phone: privacy policies,
    /// moving or disconnecting a connected app, hooks, host agents and updating the gateway's
    /// host. Absent on a gateway that takes them only in its portal.
    public let ownerActions: GatewayCapabilityRange?
    /// The gateway takes an app's decision on a change an agent asked for to
    /// a watch's instructions. Absent where only its portal decides.
    public let watchInstructionsDecide: GatewayCapabilityRange?
    /// The gateway takes this app's confirmation or removal of a Claude task an
    /// agent supplied as its watch's destination. Absent where only its portal
    /// does, and where Watches is off.
    public let watchTaskConfirm: GatewayCapabilityRange?
    /// A connected app's watch request is read on its watch page while it
    /// compiles, with the compile's transcript live
    /// (`GET /admin/watch/watches/:id/compile[/events]`).
    public let watchCompileTranscript: GatewayCapabilityRange?
    /// The owner pausing and resuming a watch from this app
    /// (`POST /admin/watch/watches/:id/pause|resume`). Absent where Watches is off.
    public let watchOwnerPause: GatewayCapabilityRange?
    /// Reading and changing one source's settings (`GET`/`PATCH /admin/sources/:id/settings`).
    public let sourceSettings: GatewayCapabilityRange?
    /// Reading the work waiting for each model (`GET /admin/models/pending`).
    public let modelPending: GatewayCapabilityRange?
    /// Some source keeps previews of its attachments, so documents have pictures to show
    /// whether or not Image Understanding is on.
    public let attachmentPreviews: GatewayCapabilityRange?

    /// The `taskConversations` version this app speaks.
    static let taskConversationsVersion = 1

    public init(
        taskConversations: GatewayCapabilityRange? = nil,
        taskNoteCapture: GatewayCapabilityRange? = nil,
        phoneWebCapture: GatewayCapabilityRange? = nil,
        deviceKeyBinding: GatewayCapabilityRange? = nil,
        appStepUp: GatewayCapabilityRange? = nil,
        watchApprovalStepUp: GatewayCapabilityRange? = nil,
        accessLevelEditing: GatewayCapabilityRange? = nil,
        ownerActions: GatewayCapabilityRange? = nil,
        watchInstructionsDecide: GatewayCapabilityRange? = nil,
        watchTaskConfirm: GatewayCapabilityRange? = nil,
        watchCompileTranscript: GatewayCapabilityRange? = nil,
        watchOwnerPause: GatewayCapabilityRange? = nil,
        sourceSettings: GatewayCapabilityRange? = nil,
        modelPending: GatewayCapabilityRange? = nil,
        attachmentPreviews: GatewayCapabilityRange? = nil
    ) {
        self.taskConversations = taskConversations
        self.taskNoteCapture = taskNoteCapture
        self.phoneWebCapture = phoneWebCapture
        self.deviceKeyBinding = deviceKeyBinding
        self.appStepUp = appStepUp
        self.watchApprovalStepUp = watchApprovalStepUp
        self.accessLevelEditing = accessLevelEditing
        self.ownerActions = ownerActions
        self.watchInstructionsDecide = watchInstructionsDecide
        self.watchTaskConfirm = watchTaskConfirm
        self.watchCompileTranscript = watchCompileTranscript
        self.watchOwnerPause = watchOwnerPause
        self.sourceSettings = sourceSettings
        self.modelPending = modelPending
        self.attachmentPreviews = attachmentPreviews
    }

    private enum CodingKeys: String, CodingKey {
        case taskConversations, taskNoteCapture, phoneWebCapture, deviceKeyBinding, appStepUp, watchApprovalStepUp
        case accessLevelEditing, ownerActions
        case watchInstructionsDecide, watchTaskConfirm, watchCompileTranscript, watchOwnerPause
        case sourceSettings, modelPending, attachmentPreviews
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        // Decoded per entry, so one malformed entry withholds only its own feature.
        taskNoteCapture = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .taskNoteCapture)
        taskConversations = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .taskConversations)
        phoneWebCapture = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .phoneWebCapture)
        deviceKeyBinding = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .deviceKeyBinding)
        appStepUp = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .appStepUp)
        watchApprovalStepUp = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .watchApprovalStepUp)
        accessLevelEditing = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .accessLevelEditing)
        ownerActions = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .ownerActions)
        watchInstructionsDecide = try? container.decodeIfPresent(
            GatewayCapabilityRange.self,
            forKey: .watchInstructionsDecide
        )
        watchTaskConfirm = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .watchTaskConfirm)
        watchCompileTranscript = try? container.decodeIfPresent(
            GatewayCapabilityRange.self,
            forKey: .watchCompileTranscript
        )
        watchOwnerPause = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .watchOwnerPause)
        sourceSettings = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .sourceSettings)
        modelPending = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .modelPending)
        attachmentPreviews = try? container.decodeIfPresent(GatewayCapabilityRange.self, forKey: .attachmentPreviews)
    }

    /// Whether this gateway lets the app create and change access levels.
    public var supportsAccessLevelEditing: Bool {
        accessLevelEditing?.contains(1) ?? false
    }

    /// Whether this gateway takes the owner's decisions from the app, not only from its portal.
    public var supportsOwnerActions: Bool {
        ownerActions?.contains(1) ?? false
    }

    /// Whether the Safari extension may be given its web-only token here.
    public var supportsPhoneWebCapture: Bool {
        phoneWebCapture?.contains(1) ?? false
    }

    public var supportsTaskNoteCapture: Bool {
        taskNoteCapture?.contains(1) ?? false
    }

    /// Whether this gateway accepts this app's device-key binding.
    public var supportsDeviceKeyBinding: Bool {
        deviceKeyBinding?.contains(1) ?? false
    }

    /// Whether approving a watch request here should ask this app for the
    /// owner's passkey: the gateway guards it, and this app can confirm on
    /// the gateway's page.
    public var supportsWatchApprovalStepUp: Bool {
        (watchApprovalStepUp?.contains(1) ?? false) && supportsAppStepUp
    }

    /// Whether this app may decide a change to a watch's instructions here.
    public var supportsWatchInstructionsDecide: Bool {
        watchInstructionsDecide?.contains(1) ?? false
    }

    /// Whether this app may confirm or remove a Claude task waiting on a watch here.
    public var supportsWatchTaskConfirm: Bool {
        watchTaskConfirm?.contains(1) ?? false
    }

    /// Whether this app may pause and resume a watch here.
    public var supportsWatchOwnerPause: Bool {
        watchOwnerPause?.contains(1) ?? false
    }

    /// Whether this app can confirm a step-up on the gateway's own page.
    public var supportsAppStepUp: Bool {
        appStepUp?.contains(1) ?? false
    }

    /// Whether this app can show and change a source's settings on this gateway.
    public var supportsSourceSettings: Bool {
        sourceSettings?.contains(1) ?? false
    }

    /// Whether this gateway says how much work waits for each model.
    public var supportsModelPending: Bool {
        modelPending?.contains(1) ?? false
    }

    /// Whether the owner has a source save previews of its attachments here.
    public var hasAttachmentPreviews: Bool {
        attachmentPreviews?.contains(1) ?? false
    }

    /// Whether this app can start a chat about a task on this gateway.
    public var supportsTaskConversations: Bool {
        taskConversations?.contains(Self.taskConversationsVersion) ?? false
    }
}

/// The protocol versions a gateway speaks for one capability, inclusive.
public struct GatewayCapabilityRange: Decodable, Equatable, Sendable {
    public let min: Int
    public let max: Int

    public init(min: Int, max: Int) {
        self.min = min
        self.max = max
    }

    private enum CodingKeys: String, CodingKey {
        case min, max
    }

    public func contains(_ version: Int) -> Bool {
        min <= version && version <= max
    }
}
