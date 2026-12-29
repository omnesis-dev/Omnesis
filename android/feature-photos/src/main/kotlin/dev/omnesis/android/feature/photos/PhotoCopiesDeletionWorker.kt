// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.hilt.android.EntryPointAccessors
import java.util.concurrent.TimeUnit

/**
 * Deletes the small copies on the gateway once the user asked for it, trying
 * again until the gateway confirms. Separate from [PhotosSyncWorker], which
 * stops with Photos: the deletion is owed even after Photos is turned off.
 */
class PhotoCopiesDeletionWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {
    override suspend fun doWork(): Result {
        val deps = EntryPointAccessors.fromApplication(applicationContext, PhotosSyncWorker.Deps::class.java)
        if (!deps.photosSettings().copiesDeletionPending) return Result.success()
        val deleted = deps.photosSessionProvider().coordinator()?.deletePendingCopies() == true
        return if (deleted) Result.success() else Result.retry()
    }

    companion object {
        const val UNIQUE_WORK_NAME = "photos-copies-deletion"

        fun enqueue(context: Context) {
            val request = OneTimeWorkRequestBuilder<PhotoCopiesDeletionWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                .build()
            // Work that already waits, perhaps for hours of backoff, starts over: the user has just asked.
            WorkManager.getInstance(context).enqueueUniqueWork(UNIQUE_WORK_NAME, ExistingWorkPolicy.REPLACE, request)
        }
    }
}
