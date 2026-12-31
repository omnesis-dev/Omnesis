// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.background

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.net.ConnectivityManager
import android.os.PersistableBundle
import android.util.Log
import androidx.work.ExistingWorkPolicy
import androidx.work.ListenableWorker
import androidx.work.OneTimeWorkRequest
import androidx.work.WorkInfo
import androidx.work.WorkManager
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

private const val TAG = "Omnesis:online-sync"

/**
 * Gives background syncs a network Android lets the app use.
 *
 * Android gives an app in the background a network only while one of its system
 * jobs runs. WorkManager also starts work from a timer inside the app's own
 * process, outside any job, so a sync started that way finds no network even on
 * a phone that is online, and each retry fails the same way. The jobs scheduled
 * here ask for a network and last as long as the sync.
 */
object OnlineSync {
    /** Marks the run an [OnlineSyncJobService] job started, which has the job to be tried again by. */
    const val WORK_TAG = "online-sync"

    internal const val EXTRA_WORKER = "worker"
    internal const val EXTRA_QUEUE = "queue"
    private const val BACKOFF_MS = 30_000L

    /** Jobs under way: scheduling one again would stop it. */
    internal val active: MutableSet<Int> = ConcurrentHashMap.newKeySet()

    /**
     * What [worker] should return at once because the app has no network now,
     * or null to go on. Its sync is handed to a job that runs when there is one.
     */
    fun deferIfOffline(context: Context, worker: ListenableWorker): ListenableWorker.Result? {
        val connectivity = context.getSystemService(ConnectivityManager::class.java) ?: return null
        // Null while the phone is offline, and while Android blocks this app's network.
        if (connectivity.activeNetwork != null) return null
        if (WORK_TAG in worker.tags) return ListenableWorker.Result.retry()
        val scheduled = schedule(context, EXTRA_WORKER, worker.javaClass.name)
        return if (scheduled) ListenableWorker.Result.success() else ListenableWorker.Result.retry()
    }

    /** Keeps the app running and online until the unique work [queue] has nothing left to run now. */
    fun holdWhileRunning(context: Context, queue: String): Boolean = schedule(context, EXTRA_QUEUE, queue)

    /** WorkManager numbers its jobs from zero up, so these stay below. */
    internal fun jobId(name: String): Int = name.hashCode() or Int.MIN_VALUE

    private fun schedule(context: Context, key: String, name: String): Boolean {
        val id = jobId(name)
        if (id in active) return true
        val scheduler = context.getSystemService(JobScheduler::class.java) ?: return false
        val job = JobInfo.Builder(id, ComponentName(context, OnlineSyncJobService::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setBackoffCriteria(BACKOFF_MS, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
            .setExtras(PersistableBundle().apply { putString(key, name) })
            .build()
        return scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS
    }

    /** Runs [worker] once and returns whether it is done, false when it asks to be tried again. */
    suspend fun runOnce(work: WorkManager, worker: Class<out ListenableWorker>): Boolean {
        val name = "$WORK_TAG:${worker.name}"
        val request = OneTimeWorkRequest.Builder(worker).addTag(WORK_TAG).build()
        var done = false
        try {
            work.enqueueUniqueWork(name, ExistingWorkPolicy.REPLACE, request)
            done = work.getWorkInfoByIdFlow(request.id).filterNotNull().first { it.state.isFinished || it.waitsToRetry }.state.isFinished
        } finally {
            // The job tries again, with a network, rather than WorkManager's own timer.
            if (!done) work.cancelUniqueWork(name)
        }
        return done
    }

    /** Returns once the unique work [queue] has nothing running and nothing about to. */
    suspend fun awaitIdle(work: WorkManager, queue: String) {
        work.getWorkInfosForUniqueWorkFlow(queue).first { infos ->
            infos.none { it.state == WorkInfo.State.RUNNING || (it.state == WorkInfo.State.ENQUEUED && !it.waitsToRetry) }
        }
    }

    private val WorkInfo.waitsToRetry: Boolean
        get() = state == WorkInfo.State.ENQUEUED && runAttemptCount > 0
}

/** The system job behind [OnlineSync]: it stays active, and so keeps the network, until the sync ends. */
class OnlineSyncJobService : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val runs = ConcurrentHashMap<Int, Job>()

    override fun onStartJob(params: JobParameters): Boolean {
        val id = params.jobId
        OnlineSync.active += id
        val run = scope.launch(start = CoroutineStart.LAZY) {
            val done = try {
                run(params.extras)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "A background sync could not start: $e")
                true
            }
            runs.remove(id)
            OnlineSync.active -= id
            jobFinished(params, !done)
        }
        runs[id] = run
        run.start()
        return true
    }

    private suspend fun run(extras: PersistableBundle): Boolean {
        val work = WorkManager.getInstance(applicationContext)
        extras.getString(OnlineSync.EXTRA_QUEUE)?.let {
            OnlineSync.awaitIdle(work, it)
            return true
        }
        val worker = extras.getString(OnlineSync.EXTRA_WORKER) ?: return true
        return OnlineSync.runOnce(work, Class.forName(worker).asSubclass(ListenableWorker::class.java))
    }

    override fun onStopJob(params: JobParameters): Boolean {
        OnlineSync.active -= params.jobId
        runs.remove(params.jobId)?.cancel()
        return true
    }

    override fun onDestroy() {
        OnlineSync.active -= runs.keys
        scope.cancel()
        super.onDestroy()
    }
}
