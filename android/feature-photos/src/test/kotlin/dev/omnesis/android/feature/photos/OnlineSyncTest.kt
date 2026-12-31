// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.Context
import android.net.ConnectivityManager
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ListenableWorker.Result
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import dev.omnesis.android.transport.background.OnlineSync
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

class DoneWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = Result.success()
}

class RetryingWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = Result.retry()
}

/** [OnlineSync], tested here because this module has Android's jobs and WorkManager to test against. */
@RunWith(RobolectricTestRunner::class)
class OnlineSyncTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val jobs = context.getSystemService(JobScheduler::class.java)
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val work by lazy { WorkManager.getInstance(context) }

    @Before
    fun setUp() {
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().build())
    }

    private fun worker(vararg tags: String) =
        TestListenableWorkerBuilder<DoneWorker>(context).setTags(tags.toList()).build()

    private fun goOffline() = shadowOf(connectivity).setDefaultNetworkActive(false).also {
        shadowOf(connectivity).setActiveNetworkInfo(null)
    }

    @Test
    fun `a sync with a network goes on`() {
        assertNull(OnlineSync.deferIfOffline(context, worker()))
        assertTrue(jobs.allPendingJobs.isEmpty())
    }

    @Test
    fun `a sync without a network is handed to a job that waits for one`() {
        goOffline()

        assertEquals(Result.success(), OnlineSync.deferIfOffline(context, worker()))

        val job = jobs.allPendingJobs.single()
        assertEquals(JobInfo.NETWORK_TYPE_ANY, job.networkType)
        assertEquals(DoneWorker::class.java.name, job.extras.getString("worker"))
        assertTrue("clear of the numbers WorkManager gives its own jobs", job.id < 0)
    }

    @Test
    fun `the job's own run asks to be tried again instead of handing itself over`() {
        goOffline()

        assertEquals(Result.retry(), OnlineSync.deferIfOffline(context, worker(OnlineSync.WORK_TAG)))
        assertTrue(jobs.allPendingJobs.isEmpty())
    }

    @Test
    fun `a run that is done ends the job and one to be retried leaves nothing behind`() = runBlocking {
        withTimeout(20_000) {
            assertTrue(OnlineSync.runOnce(work, DoneWorker::class.java))
            assertFalse(OnlineSync.runOnce(work, RetryingWorker::class.java))
        }
        assertTrue(work.getWorkInfosForUniqueWork("${OnlineSync.WORK_TAG}:${RetryingWorker::class.java.name}").get().all { it.state.isFinished })
    }

    @Test
    fun `a queue is idle when empty, when done and while its head waits to retry`() = runBlocking {
        withTimeout(20_000) {
            OnlineSync.awaitIdle(work, "empty")
            work.enqueueUniqueWork("done", ExistingWorkPolicy.APPEND_OR_REPLACE, OneTimeWorkRequestBuilder<DoneWorker>().build())
            OnlineSync.awaitIdle(work, "done")
            work.enqueueUniqueWork("waiting", ExistingWorkPolicy.APPEND_OR_REPLACE, OneTimeWorkRequestBuilder<RetryingWorker>().build())
            work.enqueueUniqueWork("waiting", ExistingWorkPolicy.APPEND_OR_REPLACE, OneTimeWorkRequestBuilder<DoneWorker>().build())
            OnlineSync.awaitIdle(work, "waiting")
        }
    }
}
