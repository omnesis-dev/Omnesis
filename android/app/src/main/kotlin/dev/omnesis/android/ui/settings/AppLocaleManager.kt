// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings

import android.app.Activity
import android.app.LocaleManager
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.LocaleList
import java.util.Locale

enum class AppLanguageMode(val tag: String?, val label: String) {
    AUTO(null, "Auto"),
    ENGLISH("en", "English"),
    GERMAN("de", "Deutsch"),
    SPANISH("es", "Español"),
    FRENCH("fr", "Français"),
    ITALIAN("it", "Italiano"),
    JAPANESE("ja", "日本語"),
    KOREAN("ko", "한국어"),
    PORTUGUESE("pt", "Português"),
    RUSSIAN("ru", "Русский"),
    CHINESE("zh", "中文"),
    ;

    companion object {
        fun fromTag(tag: String?): AppLanguageMode =
            when (tag?.lowercase()?.substringBefore('-')?.substringBefore('_')) {
                "en" -> ENGLISH
                "de" -> GERMAN
                "es" -> SPANISH
                "fr" -> FRENCH
                "it" -> ITALIAN
                "ja" -> JAPANESE
                "ko" -> KOREAN
                "pt" -> PORTUGUESE
                "ru" -> RUSSIAN
                "zh" -> CHINESE
                else -> AUTO
            }
    }
}

object AppLocaleManager {
    private const val PREFS_NAME = "omnesis_locale"
    private const val KEY_TAG = "language_tag"

    fun currentMode(context: Context): AppLanguageMode {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val manager = context.getSystemService(LocaleManager::class.java)
            val locales = manager?.applicationLocales
            if (locales != null && !locales.isEmpty) {
                return AppLanguageMode.fromTag(locales.get(0)?.toLanguageTag())
            }
            return AppLanguageMode.AUTO
        }
        val stored = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_TAG, null)
        return AppLanguageMode.fromTag(stored)
    }

    fun setMode(context: Context, mode: AppLanguageMode) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val manager = context.getSystemService(LocaleManager::class.java)
            manager?.applicationLocales = if (mode.tag == null) {
                LocaleList.getEmptyLocaleList()
            } else {
                LocaleList.forLanguageTags(mode.tag)
            }
            return
        }
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .apply {
                if (mode.tag == null) remove(KEY_TAG) else putString(KEY_TAG, mode.tag)
            }
            .apply()
        if (context is Activity) {
            context.recreate()
        }
    }

    fun wrapBaseContext(base: Context): Context {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return base
        }
        val mode = currentMode(base)
        val tag = mode.tag ?: return base
        val locale = Locale.forLanguageTag(tag)
        Locale.setDefault(locale)
        val config = Configuration(base.resources.configuration)
        config.setLocale(locale)
        return base.createConfigurationContext(config)
    }
}
