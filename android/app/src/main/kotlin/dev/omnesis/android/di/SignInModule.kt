// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.di

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dev.omnesis.android.session.PhoneSignInBrowser
import dev.omnesis.android.session.SignInBrowser

@Module
@InstallIn(SingletonComponent::class)
abstract class SignInModule {
    @Binds
    abstract fun bindSignInBrowser(implementation: PhoneSignInBrowser): SignInBrowser
}
