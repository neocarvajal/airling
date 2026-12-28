package com.airling.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Owns the Android HTTPS host independently of MainActivity's visibility.
 * The service is started from the visible app; Android keeps it alive while
 * the user switches apps, subject to the platform's foreground-service rules.
 */
internal class AirlingBackgroundService : Service() {
    private val worker = Executors.newSingleThreadExecutor()
    private val startupPending = AtomicBoolean(false)
    private val mainHandler = Handler(Looper.getMainLooper())
    private var presenceRetryAttempt = 0
    @Volatile private var shuttingDown = false
    @Volatile private var presenceFingerprint: String? = null
    private val presenceRetry = Runnable {
        if (shuttingDown || registrationListener != null) return@Runnable
        val currentPort = port
        val fingerprint = presenceFingerprint ?: return@Runnable
        if (currentPort !in 1..65535) return@Runnable
        worker.execute { advertisePresence(currentPort, fingerprint) }
    }
    private var nsdManager: NsdManager? = null
    private var registrationListener: NsdManager.RegistrationListener? = null
    private var multicastLock: WifiManager.MulticastLock? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startAsForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startAsForeground()
        if (!startupPending.compareAndSet(false, true)) return START_STICKY
        worker.execute {
            try {
                if (server?.isRunning() == true) return@execute
                val identity = AndroidTlsIdentityStore.loadOrCreate()
                val host = AndroidHostServer(identity, applicationContext)
                host.setTransferReceivedListener { transfer ->
                    updateNotification("Received ${transfer.fileName}")
                }
                host.setFileRequestListener { request ->
                    updateNotification("File request from ${request.requestedBy} · Tap to review")
                }
                host.setClipboardReceivedListener { clipboardText ->
                    val enabled = getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
                        .getBoolean("clipboard_sync_enabled", true)
                    if (enabled) {
                        try {
                            val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            lastRemoteClipboardText = clipboardText
                            clipboard.setPrimaryClip(ClipData.newPlainText("Airling", clipboardText))
                        } catch (error: Exception) {
                            Log.w(TAG, "Could not apply clipboard text received from Windows", error)
                        }
                    }
                }
                host.setClipboardSyncSettingsListener { enabled ->
                    getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
                        .edit().putBoolean("clipboard_sync_enabled", enabled).apply()
                }
                val listeningPort = host.start()
                server = host
                port = listeningPort
                val fingerprint = identity.sha256Fingerprint()
                presenceFingerprint = fingerprint
                advertisePresence(listeningPort, fingerprint)
                Log.i(TAG, "Background host is ready on port $listeningPort")
                updateNotification("Connected and ready")
                AirlingQuickSettingsTileService.requestRefresh(this@AirlingBackgroundService)
            } catch (error: Exception) {
                Log.e(TAG, "Could not start the background host", error)
                stopSelf(startId)
            } finally {
                startupPending.set(false)
            }
        }
        return START_STICKY
    }

    private fun startAsForeground() {
        val notification = buildNotification("Starting secure connection…")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Airling connection",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Keeps Airling connected to your paired devices."
            setShowBadge(false)
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun buildNotification(status: String): Notification {
        val openApp = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_airling_service)
            .setContentTitle("Airling is active")
            .setContentText(status)
            .setContentIntent(openApp)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun updateNotification(status: String) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(NOTIFICATION_ID, buildNotification(status))
    }

    @Suppress("DEPRECATION")
    private fun advertisePresence(listeningPort: Int, fingerprint: String) {
        if (shuttingDown || registrationListener != null || listeningPort !in 1..65535) return
        val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        multicastLock = wifi.createMulticastLock("airling-background-presence").apply {
            setReferenceCounted(false)
            acquire()
        }
        val serviceInfo = NsdServiceInfo().apply {
            serviceName = "Airling Android " + Build.MODEL.take(32)
            serviceType = SERVICE_TYPE
            port = listeningPort
            setAttribute("device", "android")
            setAttribute("proto", "1")
            setAttribute("state", "running")
            setAttribute("scheme", "https")
            setAttribute("path", "/api/transfers")
            setAttribute("pair", "/api/pairing/request")
            setAttribute("caps", "pair,approval,transfer-list,upload,download,presence,file-requests,notification-bridge")
            setAttribute("fp", fingerprint.replace(":", ""))
        }
        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(info: NsdServiceInfo) {
                presenceRetryAttempt = 0
                mainHandler.removeCallbacks(presenceRetry)
                Log.i(TAG, "Nearby presence advertised")
            }
            override fun onRegistrationFailed(info: NsdServiceInfo, errorCode: Int) {
                if (registrationListener === this) registrationListener = null
                releaseMulticastLock()
                Log.w(TAG, "Nearby presence registration failed: $errorCode")
                schedulePresenceRetry()
            }
            override fun onServiceUnregistered(info: NsdServiceInfo) {
                if (registrationListener === this) registrationListener = null
                releaseMulticastLock()
                if (!shuttingDown) {
                    Log.w(TAG, "Nearby presence was unregistered; scheduling recovery")
                    schedulePresenceRetry()
                }
            }
            override fun onUnregistrationFailed(info: NsdServiceInfo, errorCode: Int) {
                if (registrationListener === this) registrationListener = null
                Log.w(TAG, "Nearby presence unregistration failed: $errorCode")
                if (!shuttingDown) schedulePresenceRetry()
            }
        }
        registrationListener = listener
        nsdManager = getSystemService(Context.NSD_SERVICE) as NsdManager
        try {
            nsdManager?.registerService(serviceInfo, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (error: Exception) {
            registrationListener = null
            releaseMulticastLock()
            Log.w(TAG, "Could not advertise Nearby presence", error)
            schedulePresenceRetry()
        }
    }

    private fun schedulePresenceRetry() {
        if (shuttingDown) return
        mainHandler.removeCallbacks(presenceRetry)
        val exponent = presenceRetryAttempt.coerceAtMost(4)
        val delayMs = (2_000L shl exponent).coerceAtMost(30_000L)
        presenceRetryAttempt += 1
        mainHandler.postDelayed(presenceRetry, delayMs)
    }

    private fun stopPresenceAdvertisement() {
        mainHandler.removeCallbacks(presenceRetry)
        val listener = registrationListener
        registrationListener = null
        if (listener != null) {
            try { nsdManager?.unregisterService(listener) } catch (_: Exception) { }
        }
        releaseMulticastLock()
    }

    private fun releaseMulticastLock() {
        multicastLock?.let { if (it.isHeld) it.release() }
        multicastLock = null
    }

    override fun onDestroy() {
        shuttingDown = true
        stopPresenceAdvertisement()
        worker.execute {
            server?.stop()
            server = null
            port = 0
            AirlingQuickSettingsTileService.requestRefresh(this@AirlingBackgroundService)
        }
        worker.shutdown()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        @Volatile internal var server: AndroidHostServer? = null
            private set
        @Volatile internal var port: Int = 0
            private set
        @Volatile internal var lastRemoteClipboardText: String? = null

        private const val TAG = "AirlingBackground"
        private const val CHANNEL_ID = "airling_connection"
        private const val NOTIFICATION_ID = 4318
        private const val PREFERENCES = "airling_preferences"
        private const val SERVICE_TYPE = "_airling._tcp."
    }
}
