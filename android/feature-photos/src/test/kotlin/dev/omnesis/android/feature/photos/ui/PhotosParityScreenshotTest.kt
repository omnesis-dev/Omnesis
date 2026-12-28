// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.components.StopContributingDialog
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.feature.photos.PhotoCopyProgress
import dev.omnesis.android.feature.photos.PhotoCopyWait
import dev.omnesis.android.feature.photos.PhotosSyncCoordinator
import dev.omnesis.android.feature.photos.R
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.SourceSyncStatus
import dev.omnesis.android.feature.photos.PhotosAccess
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import dev.omnesis.android.transport.SyncPassProgress

/**
 * Render-review screenshots for the Photos settings section across its
 * lifecycle (disabled hero, permanently-denied permission, enabled, syncing,
 * membership refused, error), light + dark. All fixture data is invented
 * (privacy rule), never sourced from the corpus.
 *
 *   ./gradlew :feature-photos:recordRoborazziDebug   ->   feature-photos/build/outputs/roborazzi/
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class PhotosParityScreenshotTest {

    private fun capture(name: String, dark: Boolean, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    private fun section(state: PhotosViewModel.UiState, showDetails: Boolean = false, permanentlyDenied: Boolean = false): @Composable () -> Unit = {
        Box(
            Modifier
                .fillMaxWidth()
                .background(OmTheme.colors.bgPrimary)
                .padding(OmSpacing.lg),
        ) {
            PhotosSettingsSectionContent(
                state = state,
                showDetails = showDetails,
                onSetUp = {},
                onSyncNow = {},
                onOpenAppSettings = {},
                onDisable = {},
                permanentlyDenied = permanentlyDenied,
            )
        }
    }

    private fun enabledState() = PhotosViewModel.UiState(
        enabled = true,
        access = PhotosAccess.FULL,
        hasPermission = true,
        lastResult = PhotosSyncCoordinator.SyncResult.Success(42),
    )

    @Test
    @Config(sdk = [34], qualifiers = "w411dp-h2400dp-xhdpi")
    fun manage_light() = capture("photos_manage_light", dark = false) {
        section(enabledState(), showDetails = true)()
    }

    @Test
    @Config(sdk = [34], qualifiers = "w411dp-h2400dp-xhdpi")
    fun manage_dark() = capture("photos_manage_dark", dark = true) {
        section(enabledState(), showDetails = true)()
    }

    @Test
    fun settings_disabled_light() =
        capture("photos_settings_disabled_light", dark = false) {
            section(PhotosViewModel.UiState())()
        }

    @Test
    fun settings_disabled_dark() =
        capture("photos_settings_disabled_dark", dark = true) {
            section(PhotosViewModel.UiState())()
        }

    @Test
    fun settings_permanently_denied_dark() =
        capture("photos_settings_permanently_denied_dark", dark = true) {
            section(PhotosViewModel.UiState(), permanentlyDenied = true)()
        }

    @Test
    fun settings_enabled_light() =
        capture("photos_settings_enabled_light", dark = false) {
            section(enabledState())()
        }

    @Test
    fun settings_enabled_dark() =
        capture("photos_settings_enabled_dark", dark = true) {
            section(enabledState())()
        }

    @Test
    fun settings_limited_light() =
        capture("photos_settings_limited_light", dark = false) {
            section(enabledState().copy(access = PhotosAccess.LIMITED))()
        }

    @Test
    fun settings_limited_dark() =
        capture("photos_settings_limited_dark", dark = true) {
            section(enabledState().copy(access = PhotosAccess.LIMITED))()
        }

    @Test
    fun settings_syncing_dark() =
        capture("photos_settings_syncing_dark", dark = true) {
            section(enabledState().copy(
                syncing = true,
                lastResult = null,
                authoritativeStatus = SourceSyncStatus(
                    sourceId = "photos:local",
                    state = "error",
                    errorMessage = "An older run failed",
                ),
            ))()
        }

    @Test
    fun settings_authoritative_success_light() =
        capture("photos_settings_authoritative_success_light", dark = false) {
            section(enabledState().copy(
                lastResult = null,
                authoritativeStatus = SourceSyncStatus(
                    sourceId = "photos:local",
                    state = "synced",
                ),
            ))()
        }

    @Test
    fun settings_authoritative_success_dark() =
        capture("photos_settings_authoritative_success_dark", dark = true) {
            section(enabledState().copy(
                lastResult = null,
                authoritativeStatus = SourceSyncStatus(sourceId = "photos:local", state = "synced"),
            ))()
        }

    @Test
    fun settings_authoritative_syncing_light() =
        capture("photos_settings_authoritative_syncing_light", dark = false) {
            section(enabledState().copy(
                lastResult = null,
                authoritativeStatus = SourceSyncStatus(
                    sourceId = "photos:local",
                    state = "syncing",
                    progress = SourceSyncStatus.Progress(message = "Processing recent photos"),
                ),
            ))()
        }

    @Test
    fun settings_authoritative_syncing_dark() =
        capture("photos_settings_authoritative_syncing_dark", dark = true) {
            section(enabledState().copy(
                lastResult = null,
                authoritativeStatus = SourceSyncStatus(
                    sourceId = "photos:local",
                    state = "syncing",
                    progress = SourceSyncStatus.Progress(message = "Processing recent photos"),
                ),
            ))()
        }

    @Test
    fun settings_authoritative_error_dark() =
        capture("photos_settings_authoritative_error_dark", dark = true) {
            section(enabledState().copy(
                lastResult = null,
                authoritativeStatus = SourceSyncStatus(
                    sourceId = "photos:local",
                    state = "error",
                    errorMessage = "Photo access is required",
                ),
            ))()
        }

    @Test
    fun settings_authoritative_error_light() =
        capture("photos_settings_authoritative_error_light", dark = false) {
            section(enabledState().copy(
                lastResult = null,
                authoritativeStatus = SourceSyncStatus(
                    sourceId = "photos:local",
                    state = "error",
                    errorMessage = "Photo access is required",
                ),
            ))()
        }

    @Test
    fun settings_no_permission_dark() =
        capture("photos_settings_no_permission_dark", dark = true) {
            section(enabledState().copy(access = PhotosAccess.DENIED, hasPermission = false))()
        }

    // --- membership refusal (the gateway will not have this phone host it) ---

    /**
     * The switch is back off and the reason stands above whichever card the
     * disabled branch renders — the opt-in hero here, the permanently-denied
     * card below. The copy is a full-length sentence
     * `SourceMembership.Outcome.Refused.explain()` produces, so the golden
     * covers the notice wrapping rather than a line that happens to fit.
     */
    private fun refusedState() = PhotosViewModel.UiState(
        membershipRefusal =
            "Another device already syncs that source, and it takes one host at a time. " +
                "Turned it back off on this phone.",
    )

    @Test
    fun settings_membership_refused_light() =
        capture("photos_settings_membership_refused_light", dark = false) {
            section(refusedState())()
        }

    @Test
    fun settings_membership_refused_dark() =
        capture("photos_settings_membership_refused_dark", dark = true) {
            section(refusedState())()
        }

    @Test
    fun settings_membership_refused_permanently_denied_dark() =
        capture("photos_settings_membership_refused_permanently_denied_dark", dark = true) {
            section(refusedState(), permanentlyDenied = true)()
        }

    @Test
    fun settings_error_dark() =
        capture("photos_settings_error_dark", dark = true) {
            section(
                enabledState().copy(
                    lastResult = PhotosSyncCoordinator.SyncResult.NeedsAttention("authentication failed — re-pair this device"),
                ),
            )()
        }

    @Test
    fun settings_progress_determinate_light() =
        capture("photos_settings_progress_determinate_light", dark = false) {
            section(enabledState().copy(lastResult = null, pass = SyncPassProgress("analysing", "Analysing older photos", processed = 2_340, total = 5_787)))()
        }

    @Test
    fun settings_progress_determinate_dark() =
        capture("photos_settings_progress_determinate_dark", dark = true) {
            section(enabledState().copy(lastResult = null, pass = SyncPassProgress("analysing", "Analysing older photos", processed = 2_340, total = 5_787)))()
        }

    @Test
    fun settings_progress_starting_light() =
        capture("photos_settings_progress_starting_light", dark = false) {
            section(enabledState().copy(lastResult = null, pass = SyncPassProgress()))()
        }

    // --- "Find photos by what they show" ---

    /** The manage page as a phone shows it, so the setting is seen among its neighbours. */
    private fun copies(name: String, dark: Boolean, state: PhotosViewModel.UiState) =
        capture(name, dark) { section(state, showDetails = true)() }

    private val embedder = "studio/vision-embed-1"

    private val noModel = ImageSearchStatus("off")

    private val ready = ImageSearchStatus("ready", model = embedder, images = 8_264, embedded = 8_264)

    private val indexing = ImageSearchStatus("indexing", model = embedder, images = 3_410, embedded = 1_876)

    private fun copiesOff(status: ImageSearchStatus? = ready) = enabledState().copy(imageUnderstanding = true, imageSearch = status, gatewayReachable = true)

    private fun copiesOn(status: ImageSearchStatus?, progress: PhotoCopyProgress?) =
        copiesOff(status).copy(copiesEnabled = true, copiesMayExist = progress != null, copyProgress = progress)

    private val underWay = PhotoCopyProgress(sent = 1_240, total = 5_787)

    @Test
    fun copies_off_light() = copies("photos_copies_off_light", dark = false, copiesOff())

    @Test
    fun copies_off_no_model_dark() = copies("photos_copies_off_no_model_dark", dark = true, copiesOff(noModel))

    @Test
    fun copies_off_left_behind_light() =
        copies("photos_copies_off_left_behind_light", dark = false, copiesOff().copy(copiesMayExist = true))

    @Test
    fun copies_deletion_pending_dark() = copies(
        "photos_copies_deletion_pending_dark", dark = true,
        copiesOff().copy(copiesMayExist = true, copiesDeletionPending = true),
    )

    @Test
    fun copies_photos_off_left_behind_light() = copies(
        "photos_copies_photos_off_left_behind_light", dark = false,
        PhotosViewModel.UiState(imageUnderstanding = true, imageSearch = ready, copiesMayExist = true),
    )

    @Test
    fun copies_just_on_light() = copies("photos_copies_just_on_light", dark = false, copiesOn(ready.copy(images = 0, embedded = 0), null))

    @Test
    fun copies_sending_dark() = copies("photos_copies_sending_dark", dark = true, copiesOn(indexing, underWay))

    @Test
    fun copies_sending_light() = copies("photos_copies_sending_light", dark = false, copiesOn(indexing, underWay))

    @Test
    fun copies_waiting_wifi_light() =
        copies("photos_copies_waiting_wifi_light", dark = false, copiesOn(indexing, underWay.copy(wait = PhotoCopyWait.WIFI)))

    @Test
    @Config(sdk = [34], qualifiers = "fr-w411dp-h891dp-xxhdpi")
    fun copies_waiting_wifi_french() =
        copies("photos_copies_waiting_wifi_french", dark = true, copiesOn(indexing, underWay.copy(wait = PhotoCopyWait.WIFI)))

    @Test
    fun copies_low_storage_dark() =
        copies("photos_copies_low_storage_dark", dark = true, copiesOn(ready, underWay.copy(wait = PhotoCopyWait.STORAGE)))

    @Test
    fun copies_unreachable_light() =
        copies("photos_copies_unreachable_light", dark = false, copiesOn(indexing, underWay).copy(gatewayReachable = false))

    @Test
    fun copies_no_model_light() = copies("photos_copies_no_model_light", dark = false, copiesOn(noModel, underWay))

    @Test
    fun copies_done_remote_light() = copies(
        "photos_copies_done_remote_light", dark = false,
        copiesOn(ready.copy(remote = true, recipient = "api.northstar.example"), PhotoCopyProgress(5_787, 5_787)),
    )

    /** The page as it is without the feature, whatever this phone has stored about copies. */
    @Test
    fun image_understanding_off_light() = copies(
        "photos_image_understanding_off_light", dark = false, copiesOn(ready, underWay).copy(imageUnderstanding = false),
    )

    @Test
    fun copies_delete_dialog_light() = capture("photos_copies_delete_dialog_light", dark = false) { TurnOffCopiesDialog(false, {}, {}, {}) }

    @Test
    fun copies_delete_dialog_dark() = capture("photos_copies_delete_dialog_dark", dark = true) { TurnOffCopiesDialog(false, {}, {}, {}) }

    @Test
    @Config(sdk = [34], qualifiers = "de-w411dp-h891dp-xxhdpi")
    fun copies_delete_dialog_german() = capture("photos_copies_delete_dialog_german", dark = false) { TurnOffCopiesDialog(false, {}, {}, {}) }

    @Test
    fun copies_delete_now_dialog_light() = capture("photos_copies_delete_now_dialog_light", dark = false) { DeleteCopiesDialog(false, {}, {}) }

    @Test
    fun copies_stop_dialog_dark() = capture("photos_copies_stop_dialog_dark", dark = true) {
        StopContributingDialog(onConfirm = {}, onDismiss = {}, note = stringResource(R.string.photos_copies_stop_note))
    }
}
