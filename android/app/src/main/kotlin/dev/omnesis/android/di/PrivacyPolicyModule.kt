// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.di

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dev.omnesis.android.ui.privacy.ApprovalHookGateway
import dev.omnesis.android.ui.privacy.PrivacyPolicyGateway
import dev.omnesis.android.ui.privacy.SessionApprovalHookGateway
import dev.omnesis.android.ui.privacy.SessionPrivacyPolicyGateway

@Module
@InstallIn(SingletonComponent::class)
abstract class PrivacyPolicyModule {
    @Binds
    abstract fun bindPrivacyPolicyGateway(implementation: SessionPrivacyPolicyGateway): PrivacyPolicyGateway

    @Binds
    abstract fun bindApprovalHookGateway(implementation: SessionApprovalHookGateway): ApprovalHookGateway
}
