package com.auoutline.app

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.View
import androidx.core.view.WindowCompat
import java.io.ByteArrayOutputStream
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Small JNI surface for native shell features that have no desktop equivalent:
 * Android Keystore-backed secrets, Storage Access Framework URI I/O for
 * import/export, and opening external links.
 */
object AndroidBridge {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "au-outline-secrets"
    private const val PREFS = "au_outline_secrets"
    private const val PREFIX = "v1:"
    private const val MAX_URI_BYTES = 5 * 1024 * 1024

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @JvmStatic
    fun readSecret(context: Context, account: String): String? {
        val stored = prefs(context).getString(account, null) ?: return null
        if (!stored.startsWith(PREFIX)) return null
        val parts = stored.substring(PREFIX.length).split(":", limit = 2)
        if (parts.size != 2) return null
        return try {
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val payload = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(payload), Charsets.UTF_8)
        } catch (_: Exception) {
            // Key invalidated or corrupt entry: behave like a missing secret.
            null
        }
    }

    @JvmStatic
    fun writeSecret(context: Context, account: String, value: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val payload = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val encoded = PREFIX +
            Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" +
            Base64.encodeToString(payload, Base64.NO_WRAP)
        if (!prefs(context).edit().putString(account, encoded).commit()) {
            throw IllegalStateException("failed to persist secret")
        }
    }

    @JvmStatic
    fun deleteSecret(context: Context, account: String) {
        if (!prefs(context).edit().remove(account).commit()) {
            throw IllegalStateException("failed to delete secret")
        }
    }

    @JvmStatic
    fun readUri(context: Context, uriText: String): String {
        val input = context.contentResolver.openInputStream(Uri.parse(uriText))
            ?: throw IllegalStateException("unable to open file")
        val out = ByteArrayOutputStream()
        input.use { stream ->
            val buffer = ByteArray(16 * 1024)
            while (true) {
                val read = stream.read(buffer)
                if (read < 0) break
                if (out.size() + read > MAX_URI_BYTES) {
                    throw IllegalArgumentException("import file is too large (limit 5 MB)")
                }
                out.write(buffer, 0, read)
            }
        }
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }

    @JvmStatic
    fun writeUri(context: Context, uriText: String, base64: String) {
        val bytes = Base64.decode(base64, Base64.NO_WRAP)
        val output = context.contentResolver.openOutputStream(Uri.parse(uriText), "wt")
            ?: throw IllegalStateException("unable to open file")
        output.use { stream ->
            stream.write(bytes)
            stream.flush()
        }
    }

    @JvmStatic
    fun displayName(context: Context, uriText: String): String {
        val uri = Uri.parse(uriText)
        try {
            context.contentResolver
                .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (index >= 0) {
                            val name = cursor.getString(index)
                            if (!name.isNullOrBlank()) return name
                        }
                    }
                }
        } catch (_: Exception) {
            // Fall through to the URI path segment.
        }
        return uri.lastPathSegment ?: ""
    }

    @JvmStatic
    fun openUrl(context: Context, url: String) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    /**
     * The app draws edge-to-edge and insets the WebView natively, so the
     * status/navigation bar areas show the Activity background. Keep that
     * background and the system-bar icon contrast in sync with the web theme.
     */
    @JvmStatic
    fun setSystemBars(context: Context, background: String, dark: Boolean) {
        val color = try {
            Color.parseColor(background)
        } catch (_: Exception) {
            return
        }
        // ndk_context hands Rust the application context, not the Activity, and
        // Tauri command threads are not the UI thread; resolve MainActivity and
        // apply window changes on the main looper.
        Handler(Looper.getMainLooper()).post {
            val activity = MainActivity.current?.get() ?: return@post
            activity.window.decorView.setBackgroundColor(color)
            activity.findViewById<View>(android.R.id.content)?.setBackgroundColor(color)
            val controller =
                WindowCompat.getInsetsController(activity.window, activity.window.decorView)
            controller.isAppearanceLightStatusBars = !dark
            controller.isAppearanceLightNavigationBars = !dark
        }
    }
}
