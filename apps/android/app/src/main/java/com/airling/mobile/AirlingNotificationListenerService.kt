package com.airling.mobile

import android.app.Notification
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import java.io.ByteArrayInputStream
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

class AirlingNotificationListenerService : NotificationListenerService() {
    private val worker = Executors.newSingleThreadExecutor()
    private val recentContentByKey = ConcurrentHashMap<String, String>()

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val preferences = getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
        if (!preferences.getBoolean("notification_bridge_enabled", false)) return
        if (sbn.packageName == packageName || sbn.isOngoing) return
        if (sbn.notification.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        val allowed = preferences.getStringSet("notification_bridge_allowed_packages", emptySet()).orEmpty()
        if (sbn.packageName !in allowed) return

        val extras = sbn.notification.extras ?: return
        val title = clean(extras.getCharSequence(Notification.EXTRA_TITLE), 380)
        var body = clean(extras.getCharSequence(Notification.EXTRA_BIG_TEXT), 1400)
        if (body.isEmpty()) body = clean(extras.getCharSequence(Notification.EXTRA_TEXT), 1400)
        if (body.isEmpty()) {
            val lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
            if (lines != null) body = lines.take(3).joinToString("\n") { clean(it, 1400) }.take(1400)
        }
        if (title.isEmpty() && body.isEmpty()) return

        val fingerprint = title + "\u0000" + body
        if (recentContentByKey.put(sbn.key, fingerprint) == fingerprint) return
        if (recentContentByKey.size > 256) {
            recentContentByKey.clear()
            recentContentByKey[sbn.key] = fingerprint
        }
        val appName = try {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString()
        } catch (_: Exception) {
            sbn.packageName
        }
        worker.execute {
            try {
                val currentPreferences = getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
                if (!currentPreferences.getBoolean("notification_bridge_enabled", false)) return@execute
                if (sbn.packageName !in currentPreferences.getStringSet("notification_bridge_allowed_packages", emptySet()).orEmpty()) return@execute
                val session = SecureSessionStore.load(applicationContext) ?: return@execute
                val certificate = CertificateFactory.getInstance("X.509")
                    .generateCertificate(ByteArrayInputStream(session.certificateDer)) as X509Certificate
                TransferClient(session.host, session.port, certificate, session.token)
                    .sendNotification(sbn.packageName, appName.take(110), title, body, sbn.postTime)
            } catch (error: Exception) {
                Log.w(TAG, "Could not forward an allowed phone notification", error)
            }
        }
    }

    override fun onDestroy() {
        worker.shutdown()
        super.onDestroy()
    }

    private fun clean(value: CharSequence?, maxLength: Int): String = value?.toString()
        ?.filterNot { it.isISOControl() && it != '\n' && it != '\t' }
        ?.trim()?.take(maxLength).orEmpty()

    companion object {
        private const val TAG = "AirlingNotifications"
    }
}
