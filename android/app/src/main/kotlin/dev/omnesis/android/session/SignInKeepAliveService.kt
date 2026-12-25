// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.IBinder

/**
 * What the browser stays bound to while a sign-in's tab is in front, so that Android keeps this
 * process running to answer the end of the sign-in (see [PhoneSignInBrowser]). It does nothing and
 * offers no calls: another app that binds to it gains nothing.
 */
class SignInKeepAliveService : Service() {
    override fun onBind(intent: Intent): IBinder = Binder()
}
