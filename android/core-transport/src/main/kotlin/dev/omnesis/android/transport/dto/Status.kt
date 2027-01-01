// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull

/** `GET /status`. Mirrors the iOS `StatusSnapshot`. */
@Serializable
data class StatusSnapshot(
    val documents: Documents = Documents(),
    val modelHealth: ModelHealth = ModelHealth(),
    /** The main database file alone. Kept for gateways that predate [diskUsage]. */
    val dbSizeBytes: Long? = null,
    /**
     * Everything the gateway keeps on disk. Absent from a gateway that predates the
     * field, and null before its first measurement finishes.
     */
    val diskUsage: DiskUsage? = null,
    /** How close the gateway is to its storage limit. Absent until the first measurement and on older gateways. */
    val storagePressure: StoragePressure? = null,
    /** The gateway's last check for a newer version of itself. */
    val release: ReleaseCheck? = null,
    val latestActivityBySource: Map<String, LatestActivity>? = null,
    /**
     * Whether the gateway runs in experimental mode (`OMNESIS_EXPERIMENTAL=1`
     * or synthetic mode). Gates discovery of experimental surfaces. Defaults
     * to `false` so an older gateway that omits the field keeps experimental
     * features hidden.
     */
    val experimental: Boolean = false,
    /** Missing on older gateways; an explicit object, including all false, is authoritative. */
    @Serializable(with = StatusLabFlagsSerializer::class)
    val lab: LabFlags? = null,
    val labAvailable: Boolean = false,
    /** Private speech hints are opt-in; older gateways omit this field. */
    val transcriptionVocabulary: Boolean = false,
    /**
     * Whether the gateway runs in developer mode (`OMNESIS_DEV_MODE=1`).
     * Reveals the developer-annotation capture affordance
     * (shake-to-annotate). Defaults to `false` until `/status` has been
     * fetched, and for any gateway that omits the field — so the affordance
     * stays hidden by default. Mirrors the iOS `StatusSnapshot.developer`.
     */
    val developer: Boolean = false,
    /**
     * The Tasks gate. Absent on a gateway that predates Tasks, which reads as "no Tasks
     * screen" rather than as a fault.
     */
    val tasks: TasksStatusDto? = null,
    val noteAgent: NoteAgentStatusDto? = null,
    /**
     * The gateway-dictation gate. Absent on a gateway that predates
     * the field, which reads as inactive: notes keep only the phone's transcript.
     */
    val dictation: DictationStatusDto? = null,
    /** The same Ask/Tell decision gate used by the Watch capture flow. */
    val watchCapture: WatchCaptureStatusDto? = null,
    /** Whether a model can compile new watches. Absent while Watches is off, and on an older gateway. */
    val watchCompiler: WatchCompilerStatusDto? = null,
    /**
     * Optional features a client must ask about before offering them, each named with the
     * protocol versions the gateway speaks (`{ min, max }`). Kept as raw JSON because the map
     * mixes shapes and grows over time: one entry this build misreads must not cost the whole
     * status. Absent on a gateway that predates the map.
     */
    val capabilities: JsonElement? = null,
    /**
     * `tailscaleEmbed`: present and `true` only on a gateway that has its own Tailscale device
     * (its installation includes the helper program). Kept raw so a value this build can't read costs
     * the flag, never the whole status; read it through [tailscaleEmbed].
     */
    @SerialName("tailscaleEmbed")
    val tailscaleEmbedWire: JsonElement? = null,
    /** The program that runs this gateway and what it depends on. Absent when nobody manages it. */
    val managed: ManagedInstallation? = null,
    /** Searching pictures by what they show. Absent on a gateway that keeps no small copies for it. */
    @Serializable(with = ImageSearchStatusSerializer::class)
    val imageSearch: ImageSearchStatus? = null,
    /** Describing pictures in words. Absent on a gateway that cannot. */
    @Serializable(with = ImageCaptionsStatusSerializer::class)
    val imageCaptions: ImageCaptionsStatus? = null,
) {
    /** The gateway runs its own Tailscale device and admits devices through it. Absent or unreadable is false. */
    val tailscaleEmbed: Boolean
        get() = (tailscaleEmbedWire as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true

    /** Preserve legacy discovery only when the gateway predates the Lab wire field. */
    val effectiveLabFlags: LabFlags
        get() = lab ?: LabFlags(brain = experimental, tasks = tasks?.available == true, watches = experimental)

    val tasksAvailable: Boolean
        get() = effectiveLabFlags.tasks && tasks?.available == true

    /** The gateway opens a conversation about a task (`POST /tasks/:id/conversation`). */
    val taskConversations: Boolean
        get() = speaks(TASK_CONVERSATIONS, TASK_CONVERSATIONS_VERSION)

    val taskNoteCapture: Boolean
        get() = speaks("taskNoteCapture", 1)

    /** The gateway lets a paired phone create and change access levels. */
    val accessLevelEditing: Boolean
        get() = speaks("accessLevelEditing", 1)

    /**
     * The gateway takes from a paired phone the owner decisions its portal takes: privacy
     * policies, moving or disconnecting a connected app, hooks, host agents and updating the
     * gateway's host. Absent on a gateway that takes them only in its portal.
     */
    val ownerActions: Boolean
        get() = speaks("ownerActions", 1)

    /**
     * The gateway takes a conversation recorded on the phone in chunks
     * (`/recordings`, experimental): advertised only in experimental mode with
     * a transcriber wired.
     */
    val recordings: Boolean
        get() = speaks("recordings", 1)

    /**
     * The gateway lets a paired device put its device key on its own row
     * (`POST /devices/key/challenge` and `/devices/key/bind`).
     */
    val supportsDeviceKeyBinding: Boolean
        get() = speaks(DEVICE_KEY_BINDING, DEVICE_KEY_BINDING_VERSION)

    /**
     * The gateway can confirm a request it refused with 428 `STEP_UP_REQUIRED` on its own page,
     * opened from the app (`POST /admin/step-up/page`, see `GatewayStepUp`).
     */
    val appStepUp: Boolean
        get() = speaks("appStepUp", 1)

    /**
     * Approving a watch request should tell the gateway this app runs the passkey step-up
     * (`X-Omnesis-App-Step-Up`): the gateway guards watch approvals and this app can confirm on its
     * page. Absent on gateways that predate the guard, which then see an older app's requests.
     */
    val watchApprovalStepUp: Boolean
        get() = appStepUp && speaks("watchApprovalStepUp", 1)

    /**
     * The gateway takes an app's decision on a change an agent asked for to a watch's instructions
     * (`POST /admin/watch/watches/:id/instructions/decide`). Absent where only its portal decides.
     */
    val watchInstructionsDecide: Boolean
        get() = speaks("watchInstructionsDecide", 1)

    /**
     * The gateway takes this app's confirmation, or removal, of a Claude task an agent supplied as
     * its watch's destination once the watch request is settled
     * (`POST /admin/watch/watches/:id/hook/confirm`, `DELETE /admin/watch/watches/:id/hook`).
     * Absent where only its portal does, which leaves the task read-only in the app.
     */
    val watchTaskConfirm: Boolean
        get() = speaks("watchTaskConfirm", 1)

    /**
     * The gateway lets the owner pause and resume a watch
     * (`POST /admin/watch/watches/:id/pause` and `…/resume`).
     */
    val watchOwnerPause: Boolean
        get() = speaks("watchOwnerPause", 1)

    /**
     * The gateway follows a connected app's watch request while it compiles
     * (`GET /admin/watch/watches/:id/compile` and its `/events` feed). Without it, a compiling
     * request is shown from the request alone and re-read until it settles.
     */
    val watchCompileTranscript: Boolean
        get() = speaks("watchCompileTranscript", 1)

    /**
     * The gateway serves one source's settings at `GET`/`PATCH /admin/sources/:id/settings`.
     * An older gateway lacks the routes, so the Settings action is offered only here.
     */
    val sourceSettings: Boolean
        get() = speaks(SOURCE_SETTINGS, SOURCE_SETTINGS_VERSION)

    /** The gateway counts the work waiting for each model (`GET /admin/models/pending`). An older one lacks the route. */
    val modelPending: Boolean
        get() = speaks("modelPending", 1)

    /**
     * Documents have pictures to show: Image Understanding is on, or the owner has a source save
     * previews of its attachments. An older gateway knows only the first.
     */
    val documentPictures: Boolean
        get() = effectiveLabFlags.imageUnderstanding || speaks("attachmentPreviews", 1)

    /** Whether the capability [name] advertises a version range that includes [version]. */
    private fun speaks(name: String, version: Int): Boolean {
        val range = ((capabilities as? JsonObject)?.get(name) as? JsonObject) ?: return false
        fun bound(key: String): Int? = (range[key] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull
        val min = bound("min") ?: return false
        val max = bound("max") ?: return false
        return version in min..max
    }

    /**
     * What the "on disk" stat shows: the gateway's whole footprint, or the main
     * database alone from a gateway that does not report one.
     */
    val onDiskBytes: Long?
        get() = diskUsage?.totalBytes ?: dbSizeBytes

    /** The total of `GET /status`'s `diskUsage`; the per-store breakdown is not rendered here. */
    @Serializable
    data class DiskUsage(val totalBytes: Long)

    companion object {
        const val TASK_CONVERSATIONS = "taskConversations"

        /** The `taskConversations` protocol version this build speaks. */
        const val TASK_CONVERSATIONS_VERSION = 1

        const val DEVICE_KEY_BINDING = "deviceKeyBinding"

        const val SOURCE_SETTINGS = "sourceSettings"

        /** The `sourceSettings` protocol version this build speaks. */
        const val SOURCE_SETTINGS_VERSION = 1

        /** The `deviceKeyBinding` protocol version this build speaks. */
        const val DEVICE_KEY_BINDING_VERSION = 1
    }

    @Serializable
    data class Documents(
        val total: Int = 0,
        val bySource: Map<String, Int> = emptyMap(),
        val unitCountBySource: Map<String, Int?>? = null,
    )

    @Serializable
    data class LatestActivity(
        val kind: String = "document",
        val docId: String? = null,
        val title: String? = null,
        val latestActivityAt: String,
        val sourceCreatedAt: String? = null,
        val ingestedAt: String? = null,
        val isNew: Boolean? = null,
        val tableName: String? = null,
        val tableDisplayName: String? = null,
    )
}

/** Whether a model is assigned to turn requests into watches (`watchCompiler` on `GET /status`). */
@Serializable
data class WatchCompilerStatusDto(val modelAssigned: Boolean = true)

/** `GET /whoami`. */
@Serializable
data class Whoami(
    val tokenId: String,
    val deviceId: String? = null,
    val deviceName: String? = null,
    val scopes: List<String> = emptyList(),
)

/**
 * Whether the paired gateway enables the Tasks journal (`tasks` on `GET /status`).
 * Availability follows its effective Tasks Lab switch; manual tasks do not require a model.
 */
@Serializable
data class TasksStatusDto(
    /** The `/tasks` routes answer. */
    val available: Boolean = false,
    /**
     * A Tell Omnesis note is read by an agent turn that can add and change tasks, so the
     * capture surface may say that Omnesis will act on it.
     */
    val noteAgent: Boolean = false,
)

/**
 * Whether dictation audio from this app goes to the gateway's transcriber
 * (`dictation` on `GET /status`). Mirrors `DictationFeatureStatus` in
 * `packages/gateway/src/dictation/feature-gate.ts`.
 */
@Serializable
data class DictationStatusDto(
    /** The gateway offers the setting, so it may be shown. */
    val visible: Boolean = false,
    /** The operator switched gateway dictation on. */
    val enabled: Boolean = false,
    /** A runnable transcriber model is assigned. */
    val modelAssigned: Boolean = false,
    /**
     * All three hold: Tell Omnesis keeps the audio it dictates and sends it with the note
     * (`POST /notes/voice`), for the gateway to transcribe after the note is saved.
     */
    val active: Boolean = false,
    /** Why the transcriber cannot run, when it cannot; addressed to the settings surface. */
    val reason: String? = null,
    /** Names [reason] when it is one the app says in its own words. */
    val reasonCode: String? = null,
    /** The largest audio part `POST /notes/voice` accepts. */
    val maxAudioBytes: Long = 0,
)

/** Independent Tell Omnesis processing verdict from `GET /status`. */
@Serializable
data class NoteAgentStatusDto(
    val enabled: Boolean,
    val modelAssigned: Boolean,
    val active: Boolean,
) {
    val notice: String?
        get() = when {
            !enabled -> "Note processing is off. Notes are saved, but won't create or update tasks."
            !modelAssigned -> "The Agent model is missing or unavailable. Notes are saved, but won't create or update tasks."
            else -> null
        }
}

@Serializable
data class WatchCaptureStatusDto(
    val supported: Boolean = false,
    val enabled: Boolean = false,
    val active: Boolean = false,
    /**
     * The gateway announces a recorded question's answer itself when the question is
     * sent with `notifyAfterMs: 0`, and withdraws the announcement once told the
     * answer was seen. Absent on a gateway that leaves the announcement to the phone.
     */
    val completionNotifications: Boolean = false,
)

/** `storagePressure` on `/status`. */
@Serializable
data class StoragePressure(
    /** `normal`, `warning`, `blocked` or `unknown`. */
    val state: String = "unknown",
)

/** `release` on `/status`. */
@Serializable
data class ReleaseCheck(val latestVersion: String? = null, val updateAvailable: Boolean = false)
