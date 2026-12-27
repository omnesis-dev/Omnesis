// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CancellationException

class ShareUploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    @EntryPoint
    @InstallIn(SingletonComponent::class)
    internal interface Deps {
        fun sharedNotes(): SharedNotes
    }

    override suspend fun doWork(): Result {
        val id = inputData.getString(ID) ?: return Result.failure()
        val notes = EntryPointAccessors.fromApplication(applicationContext, Deps::class.java).sharedNotes()
        return try {
            if (notes.outbox.deliver(id)) Result.retry() else Result.success()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) { Result.retry() }
    }

    companion object {
        private const val ID = "share-id"
        internal fun schedule(context: Context, id: String) {
            val request = OneTimeWorkRequestBuilder<ShareUploadWorker>()
                .setInputData(workDataOf(ID to id))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("share-$id", ExistingWorkPolicy.KEEP, request)
        }
    }
}
