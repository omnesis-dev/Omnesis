// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos.ui

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.work.WorkManager
import androidx.work.testing.WorkManagerTestInitHelper
import dev.omnesis.android.feature.photos.InMemoryKeyValueStore
import dev.omnesis.android.feature.photos.PhotoCopiesDeletionWorker
import dev.omnesis.android.feature.photos.PhotosIntegration
import dev.omnesis.android.feature.photos.PhotosSessionProvider
import dev.omnesis.android.feature.photos.PhotosSettings
import dev.omnesis.android.feature.photos.PhotosSyncCoordinator
import dev.omnesis.android.feature.photos.PhotosSyncScheduler
import dev.omnesis.android.transport.MembershipOutbox
import dev.omnesis.android.transport.PermissionHealthCoordinator
import dev.omnesis.android.transport.SourceMembership
import dev.omnesis.android.transport.SourceSyncStatusReader
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.SourceSyncStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@OptIn(ExperimentalCoroutinesApi::class)
class PhotosViewModelTest {
    private lateinit var context: Context

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        context = ApplicationProvider.getApplicationContext()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun reopening_settings_restores_the_gateway_sync_status() {
        val store = InMemoryKeyValueStore()
        val settings = PhotosSettings(store).apply { photosEnabled = true }
        val persisted = SourceSyncStatus(
            sourceId = PhotosSyncCoordinator.SOURCE_ID,
            state = "synced",
            lastSyncAt = "2026-09-03T08:00:00.000Z",
        )
        val sessions = object : PhotosSessionProvider {
            override fun coordinator(): PhotosSyncCoordinator? = null
            override fun deviceId(): String? = null
        }
        val vm = PhotosViewModel(
            settings = settings,
            integration = PhotosIntegration(context, settings),
            sessions = sessions,
            permissionHealth = PermissionHealthCoordinator(
                reporters = { emptySet() },
                admin = { null },
                scope = CoroutineScope(Dispatchers.Unconfined),
            ),
            membership = SourceMembership(
                admin = { null },
                deviceId = sessions::deviceId,
                outbox = MembershipOutbox(read = store::get, write = store::put),
                scope = CoroutineScope(Dispatchers.Unconfined),
            ),
            syncStatusReader = SourceSyncStatusReader { persisted },
        )

        assertEquals(persisted, vm.state.value.authoritativeStatus)
    }

    @Test
    fun foreground_settings_tracks_remote_sync_status_changes() {
        val store = InMemoryKeyValueStore()
        val settings = PhotosSettings(store).apply { photosEnabled = true }
        val initial = SourceSyncStatus(sourceId = PhotosSyncCoordinator.SOURCE_ID, state = "synced")
        val remoteFailure = initial.copy(state = "error", errorMessage = "Photo access is required")
        val statuses = MutableStateFlow<SourceSyncStatus?>(initial)
        val sessions = object : PhotosSessionProvider {
            override fun coordinator(): PhotosSyncCoordinator? = null
            override fun deviceId(): String? = null
        }
        val reader = object : SourceSyncStatusReader {
            override suspend fun read(sourceId: String): SourceSyncStatus? = statuses.value
            override fun observe(sourceId: String): Flow<SourceSyncStatus?> = statuses
        }
        val vm = PhotosViewModel(
            settings = settings,
            integration = PhotosIntegration(context, settings),
            sessions = sessions,
            permissionHealth = PermissionHealthCoordinator(
                reporters = { emptySet() },
                admin = { null },
                scope = CoroutineScope(Dispatchers.Unconfined),
            ),
            membership = SourceMembership(
                admin = { null },
                deviceId = sessions::deviceId,
                outbox = MembershipOutbox(read = store::get, write = store::put),
                scope = CoroutineScope(Dispatchers.Unconfined),
            ),
            syncStatusReader = reader,
        )

        assertEquals(initial, vm.state.value.authoritativeStatus)
        statuses.value = remoteFailure
        assertEquals(remoteFailure, vm.state.value.authoritativeStatus)
    }

    @Test
    fun resume_refresh_retries_after_initial_status_is_unavailable() {
        val store = InMemoryKeyValueStore()
        val settings = PhotosSettings(store).apply { photosEnabled = true }
        val sessions = object : PhotosSessionProvider {
            override fun coordinator(): PhotosSyncCoordinator? = null
            override fun deviceId(): String? = null
        }
        var current: SourceSyncStatus? = null
        val vm = PhotosViewModel(
            settings = settings,
            integration = PhotosIntegration(context, settings),
            sessions = sessions,
            permissionHealth = PermissionHealthCoordinator(
                reporters = { emptySet() },
                admin = { null },
                scope = CoroutineScope(Dispatchers.Unconfined),
            ),
            membership = SourceMembership(
                admin = { null },
                deviceId = sessions::deviceId,
                outbox = MembershipOutbox(read = store::get, write = store::put),
                scope = CoroutineScope(Dispatchers.Unconfined),
            ),
            syncStatusReader = SourceSyncStatusReader { current },
        )
        assertEquals(null, vm.state.value.authoritativeStatus)

        current = SourceSyncStatus(PhotosSyncCoordinator.SOURCE_ID, state = "synced")
        vm.refresh()

        assertEquals(current, vm.state.value.authoritativeStatus)
    }

    private fun viewModel(settings: PhotosSettings, sessions: PhotosSessionProvider): PhotosViewModel {
        val store = InMemoryKeyValueStore()
        return PhotosViewModel(
            settings = settings,
            integration = PhotosIntegration(context, settings),
            sessions = sessions,
            permissionHealth = PermissionHealthCoordinator(
                reporters = { emptySet() },
                admin = { null },
                scope = CoroutineScope(Dispatchers.Unconfined),
            ),
            membership = SourceMembership(
                admin = { null },
                deviceId = sessions::deviceId,
                outbox = MembershipOutbox(read = store::get, write = store::put),
                scope = CoroutineScope(Dispatchers.Unconfined),
            ),
            syncStatusReader = SourceSyncStatusReader { null },
        )
    }

    private class Sessions(status: ImageSearchStatus?, on: Boolean = true) : PhotosSessionProvider {
        override val imageUnderstanding = MutableStateFlow(on)
        val status = MutableStateFlow(status)
        override val imageSearch: Flow<ImageSearchStatus?> = this.status
        override fun coordinator(): PhotosSyncCoordinator? = null
        override fun deviceId(): String? = null
    }

    @Test
    fun small_copies_are_off_by_default_and_follow_the_gateway_status() {
        val sessions = Sessions(null)
        val vm = viewModel(PhotosSettings(InMemoryKeyValueStore()), sessions)
        assertFalse(vm.state.value.copiesEnabled)
        assertEquals(null, vm.state.value.imageSearch)
        sessions.status.value = ImageSearchStatus("ready", embedded = 4)
        assertEquals(4, vm.state.value.imageSearch?.embedded)
    }

    @Test
    fun with_image_understanding_off_what_this_phone_stored_about_copies_is_kept_and_not_shown() {
        val settings = PhotosSettings(InMemoryKeyValueStore()).apply { photosEnabled = true; copiesEnabled = true; copiesMayExist = true }
        val sessions = Sessions(ImageSearchStatus("ready"), on = false)
        val vm = viewModel(settings, sessions)
        assertFalse(vm.state.value.copiesOffered)
        settings.copiesEnabled = false
        vm.refresh()
        assertFalse(vm.state.value.copiesLeftBehind)
        settings.copiesEnabled = true
        sessions.imageUnderstanding.value = true
        vm.refresh()
        assertTrue(vm.state.value.copiesOffered)
        assertTrue(vm.state.value.copiesEnabled)
        sessions.imageUnderstanding.value = false
        assertFalse(vm.state.value.copiesOffered)
        assertTrue(settings.copiesEnabled)
    }

    @Test
    fun turning_small_copies_on_starts_a_background_run() {
        WorkManagerTestInitHelper.initializeTestWorkManager(context)
        val settings = PhotosSettings(InMemoryKeyValueStore()).apply { photosEnabled = true }
        val vm = viewModel(settings, Sessions(ImageSearchStatus("off")))
        vm.turnOnCopies()
        assertTrue(settings.copiesEnabled)
        assertTrue(vm.state.value.copiesEnabled)
        assertEquals(1, WorkManager.getInstance(context).getWorkInfosForUniqueWork(PhotosSyncScheduler.UNIQUE_SOON_WORK_NAME).get().size)
    }

    @Test
    fun keeping_the_copies_turns_the_setting_off_and_offers_to_delete_them_later() {
        val settings = PhotosSettings(InMemoryKeyValueStore()).apply { copiesEnabled = true; copiesMayExist = true }
        val vm = viewModel(settings, Sessions(ImageSearchStatus("ready")))
        vm.turnOffCopies(delete = false)
        assertFalse(settings.copiesEnabled)
        assertFalse(vm.state.value.copiesEnabled)
        assertFalse(vm.state.value.copiesDeletionPending)
        assertTrue(vm.state.value.copiesLeftBehind)
    }

    @Test
    fun copies_that_cannot_be_deleted_yet_turn_the_setting_off_and_stay_owed_to_a_background_run() {
        WorkManagerTestInitHelper.initializeTestWorkManager(context)
        val settings = PhotosSettings(InMemoryKeyValueStore()).apply { copiesEnabled = true; copiesMayExist = true }
        val vm = viewModel(settings, Sessions(ImageSearchStatus("ready")))
        vm.turnOffCopies(delete = true)
        assertFalse(vm.state.value.copiesEnabled)
        assertTrue(vm.state.value.copiesDeletionPending)
        assertFalse(vm.state.value.deletingCopies)
        assertTrue(settings.copiesDeletionPending)
        assertEquals(1, WorkManager.getInstance(context).getWorkInfosForUniqueWork(PhotoCopiesDeletionWorker.UNIQUE_WORK_NAME).get().size)
    }

    @Test
    fun turning_photos_off_turns_small_copies_off_with_it() {
        WorkManagerTestInitHelper.initializeTestWorkManager(context)
        val settings = PhotosSettings(InMemoryKeyValueStore()).apply { photosEnabled = true; copiesEnabled = true; copiesMayExist = true }
        val vm = viewModel(settings, Sessions(ImageSearchStatus("ready")))
        vm.disable()
        assertFalse(settings.copiesEnabled)
        assertFalse(vm.state.value.copiesEnabled)
        assertFalse(vm.state.value.copiesOffered)
        assertTrue("the copies sent before can still be deleted", vm.state.value.copiesLeftBehind)
        settings.photosEnabled = true
        vm.refresh()
        assertFalse(vm.state.value.copiesEnabled)
    }
}
