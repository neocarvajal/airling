package com.airling.mobile

import android.Manifest
import android.animation.ValueAnimator
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ClipData
import android.content.ClipboardManager
import android.media.AudioManager
import android.media.ToneGenerator
import android.content.Intent
import android.content.ComponentName
import android.provider.Settings
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import android.os.Handler
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.os.Looper
import android.os.SystemClock
import android.graphics.Color
import android.graphics.drawable.Icon
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.widget.FrameLayout
import android.widget.ImageView
import android.view.Gravity
import android.view.WindowManager
import android.content.pm.PackageManager
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.service.quicksettings.TileService
import android.os.Bundle
import android.util.Base64
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.app.AlertDialog
import android.app.StatusBarManager
import android.widget.Switch
import android.widget.Spinner
import android.widget.AdapterView
import android.widget.LinearLayout
import android.view.View
import android.view.ViewGroup
import android.view.HapticFeedbackConstants
import android.view.animation.LinearInterpolator
import android.widget.ScrollView
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import okhttp3.WebSocket
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarkerResult
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.barcode.BarcodeScanner
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.Inet4Address
import javax.net.ssl.HttpsURLConnection
import java.net.URL
import javax.net.ssl.HostnameVerifier
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

class MainActivity : AppCompatActivity() {
    private lateinit var previewView: PreviewView
    private lateinit var statusText: TextView
    private lateinit var scanButton: Button
    private lateinit var manualPairingCode: EditText
    private lateinit var manualHostAddress: EditText
    private lateinit var discoveredDevicesContainer: LinearLayout
    private lateinit var rootScrollView: ScrollView
    private lateinit var manualVerificationPanel: View
    private lateinit var manualVerificationCode: TextView
    private lateinit var confirmManualPairButton: Button
    private lateinit var cancelManualPairButton: Button
    private var pendingManualHost: String? = null
    private lateinit var manualPairButton: Button
    private lateinit var manualPairingPanel: View
    private lateinit var cameraExecutor: ExecutorService
    private lateinit var gestureExecutor: ExecutorService
    @Volatile private var gestureLandmarker: HandLandmarker? = null
    @Volatile private var gestureDialog: android.app.Dialog? = null
    @Volatile private var gestureStatusLabel: TextView? = null
    @Volatile private var gestureProgressView: View? = null
    @Volatile private var gestureFileBadge: View? = null
    @Volatile private var gesturePreviewAnimator: ValueAnimator? = null
    @Volatile private var gestureStarted = false
    @Volatile private var gestureCaptured = false
    @Volatile private var gestureSending = false
    @Volatile private var gestureArmedAt = 0L
    @Volatile private var gestureFistStartedAt = 0L
    @Volatile private var gestureDepthStartedAt = 0L
    @Volatile private var gestureBaselinePalm = 0f
    private lateinit var networkExecutor: ExecutorService
    private lateinit var scanner: BarcodeScanner
    private lateinit var nsdManager: NsdManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private var discoveryTimeout: Runnable? = null
    private val scanBusy = AtomicBoolean(false)
    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private var discoveryMulticastLock: WifiManager.MulticastLock? = null
    private var presenceRegistrationListener: NsdManager.RegistrationListener? = null
    private var presenceMulticastLock: WifiManager.MulticastLock? = null
    private var pairingPayload: PairingPayload? = null
    private var sessionToken: String? = null
    private var transferClient: TransferClient? = null
    private lateinit var scannerContainer: View
    private lateinit var scanLine: View
    private var scanLineAnimator: ValueAnimator? = null
    private lateinit var transferPanel: View
    private lateinit var transferList: LinearLayout
    private lateinit var transferStatus: TextView
    private lateinit var transferProgressBar: android.widget.ProgressBar
    private lateinit var transferProgressDetails: TextView
    private lateinit var cancelTransferButton: Button
    private lateinit var receiveAnimationPanel: View
    private lateinit var receiveAnimationIcon: TextView
    private lateinit var receiveAnimationPreview: ImageView
    private lateinit var receiveAnimationLabel: TextView
    private var receiveOverlayDialog: android.app.Dialog? = null
    private var receiveOverlayDismiss: Runnable? = null
    private lateinit var receiveSwitch: Switch
    private lateinit var notificationBridgeSwitch: Switch
    private lateinit var notificationBridgeStatus: TextView
    private lateinit var notificationBridgeAppsButton: Button
    private var updatingNotificationBridgeUi = false
    private var pendingUploadUri: Uri? = null
    private var pendingDownload: AirlingTransfer? = null
    private var activeFileRequestId: String? = null
    private var activeFileRequestDialog: AlertDialog? = null
    private var eventsSocket: WebSocket? = null
    private var eventsRetryRunnable: Runnable? = null
    private var eventsActive = false
    private var eventsGeneration = 0
    private var eventsRetryAttempt = 0
    private var eventsConnectedAtMs = 0L
    private var uploadInProgress = false
    private val transferBusy = AtomicBoolean(false)
    private val transferRefreshPending = AtomicBoolean(false)
    private val locallyUploadedTransferIds = mutableSetOf<String>()
    private var lastArrivedTransferId: String? = null
    private var latestReceivedTransfer: AirlingTransfer? = null
    private var latestPreviewGeneration = 0
    private var receivingEnabled = true
    private var activityResumed = false
    private var clipboardSyncListener: ClipboardManager.OnPrimaryClipChangedListener? = null
    @Volatile private var lastSyncedClipboardText: String? = null
    private var applyingRemoteClipboard = false
    private val androidHostServer: AndroidHostServer?
        get() = AirlingBackgroundService.server
    private var pairingPromptDialog: AlertDialog? = null
    private var activePairingPromptId: String? = null
    private val pairingPromptCheckBusy = AtomicBoolean(false)
    private val fileRequestPoll = object : Runnable {
        override fun run() {
            if (!activityResumed) return
            val pending = try { androidHostServer?.getPendingFileRequests()?.firstOrNull() } catch (error: Exception) {
                android.util.Log.w("AirlingAndroidHost", "Could not check pending file requests", error); null
            }
            if (pending != null && !uploadInProgress && activeFileRequestDialog?.isShowing != true && activeFileRequestId == null) showFileRequestPrompt(pending)
            mainHandler.postDelayed(this, 1_200L)
        }
    }
    private fun showFileRequestPrompt(request: AndroidHostServer.PendingFileRequest) {
        if (isFinishing || isDestroyed || activeFileRequestDialog?.isShowing == true) return
        val dialog = AlertDialog.Builder(this)
            .setTitle("Request to send a file")
            .setMessage(request.requestedBy + " is asking you to choose a file to send to this PC. Nothing will be shared until you choose a file.")
            .setNegativeButton("Decline") { _, _ -> androidHostServer?.completeFileRequest(request.id) }
            .setPositiveButton("Choose file") { _, _ -> activeFileRequestId = request.id; fileRequestPicker.launch(arrayOf("*/*")) }
            .setOnCancelListener { androidHostServer?.completeFileRequest(request.id) }
            .create()
        activeFileRequestDialog = dialog
        dialog.setOnDismissListener { if (activeFileRequestDialog === dialog) activeFileRequestDialog = null }
        dialog.show()
    }

    private val pairingRequestPoll = object : Runnable {
        override fun run() {
            if (!activityResumed || !::networkExecutor.isInitialized || networkExecutor.isShutdown) return
            if (!pairingPromptCheckBusy.compareAndSet(false, true)) {
                mainHandler.postDelayed(this, 1_200L)
                return
            }
            networkExecutor.execute {
                val pending = try { androidHostServer?.getPendingPairingRequests().orEmpty().firstOrNull() }
                    catch (error: Exception) {
                        android.util.Log.w("AirlingAndroidHost", "Could not check pending pairing requests", error)
                        null
                    }
                pairingPromptCheckBusy.set(false)
                mainHandler.post {
                    if (activityResumed && pending != null) showPairingApprovalPrompt(pending)
                    if (activityResumed) mainHandler.postDelayed(this, 1_200L)
                }
            }
        }
    }
    private lateinit var nearbyConnectionPanel: View
    private lateinit var nearbyConnectionTitle: TextView
    private lateinit var nearbyConnectionStatus: TextView
    private lateinit var nearbyTransferStatus: TextView
    private lateinit var nearbyReceivedFiles: LinearLayout

    private val uploadPicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            pendingUploadUri = uri
            transferStatus.text = "File attached: ${selectedFileName(uri)}. Air Grab is starting…"
            showGestureSendDialog(uri)
        }
    }
    private val edgeTransferPicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) showEdgeTransferDrag(uri)
    }

    private val fileRequestPicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val requestId = activeFileRequestId
        activeFileRequestId = null
        if (uri != null && requestId != null) uploadSelectedFile(uri, edgeTransfer = true, fileRequestId = requestId)
        else if (requestId != null) { androidHostServer?.completeFileRequest(requestId); transferStatus.text = "File request cancelled." }
    }

    private val downloadPicker = registerForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val transfer = pendingDownload
        pendingDownload = null
        if (uri != null && transfer != null) saveDownloadedFile(uri, transfer)
    }

    private val cameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            if (gestureStarted && pendingUploadUri != null) startGestureCamera() else startCamera()
        } else {
            if (gestureStarted) gestureStatusLabel?.text = "Camera permission is required for gesture sending."
            else showStatus("Camera access is required to scan an Airling pairing QR.")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        val appearancePreferences = getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
        val savedTheme = when (appearancePreferences.getString("theme_mode", "light")) {
            "dark" -> "dark"
            else -> "light"
        }
        AppCompatDelegate.setDefaultNightMode(
            if (savedTheme == "dark") AppCompatDelegate.MODE_NIGHT_YES else AppCompatDelegate.MODE_NIGHT_NO
        )
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(R.layout.activity_main)
        val themeToggleButton = findViewById<LinearLayout>(R.id.themeToggleButton)
        val themeModeLabel = findViewById<TextView>(R.id.themeModeLabel)
        val themeSunIcon = findViewById<TextView>(R.id.themeSunIcon)
        val themeMoonIcon = findViewById<TextView>(R.id.themeMoonIcon)
        val isDarkTheme = savedTheme == "dark"
        themeModeLabel.text = if (isDarkTheme) "DARK" else "LIGHT"
        themeSunIcon.alpha = if (isDarkTheme) 0.45f else 1f
        themeMoonIcon.alpha = if (isDarkTheme) 1f else 0.45f
        themeSunIcon.setTextColor(themeColor(if (isDarkTheme) R.color.text_muted else R.color.accent))
        themeMoonIcon.setTextColor(themeColor(if (isDarkTheme) R.color.accent else R.color.text_muted))
        themeToggleButton.setOnClickListener {
            val current = if (appearancePreferences.getString("theme_mode", "light") == "dark") "dark" else "light"
            val next = if (current == "dark") "light" else "dark"
            appearancePreferences.edit().putString("theme_mode", next).apply()
            AppCompatDelegate.setDefaultNightMode(
                if (next == "dark") AppCompatDelegate.MODE_NIGHT_YES else AppCompatDelegate.MODE_NIGHT_NO
            )
        }
        val settingsHeaderButton = findViewById<LinearLayout>(R.id.settingsHeaderButton)
        val settingsSectionContent = findViewById<LinearLayout>(R.id.settingsSectionContent)
        val settingsChevron = findViewById<TextView>(R.id.settingsChevron)
        settingsHeaderButton.setOnClickListener {
            val opening = settingsSectionContent.visibility != View.VISIBLE
            settingsSectionContent.visibility = if (opening) View.VISIBLE else View.GONE
            settingsChevron.text = if (opening) "▴" else "▾"
        }
        previewView = findViewById(R.id.cameraPreview)
        statusText = findViewById(R.id.statusText)
        nearbyConnectionPanel = findViewById(R.id.nearbyConnectionPanel)
        nearbyConnectionTitle = findViewById(R.id.nearbyConnectionTitle)
        nearbyConnectionStatus = findViewById(R.id.nearbyConnectionStatus)
        nearbyTransferStatus = findViewById(R.id.nearbyTransferStatus)
        nearbyReceivedFiles = findViewById(R.id.nearbyReceivedFiles)
        val savedNearbyDevice = getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
            .getString("nearby_paired_device_name", null)
        if (!savedNearbyDevice.isNullOrBlank()) {
            nearbyConnectionTitle.text = "Paired with $savedNearbyDevice"
            nearbyConnectionStatus.text = "Secure Nearby pairing is active. Files sent from this PC will appear here."
            nearbyConnectionPanel.visibility = View.VISIBLE
        }
        scanButton = findViewById(R.id.scanButton)
        manualPairingCode = findViewById(R.id.manualPairingCode)
        manualHostAddress = findViewById(R.id.manualHostAddress)
        discoveredDevicesContainer = findViewById(R.id.discoveredDevicesContainer)
        rootScrollView = findViewById(R.id.rootScrollView)
        manualVerificationPanel = findViewById(R.id.manualVerificationPanel)
        manualVerificationCode = findViewById(R.id.manualVerificationCode)
        confirmManualPairButton = findViewById(R.id.confirmManualPairButton)
        cancelManualPairButton = findViewById(R.id.cancelManualPairButton)
        manualPairButton = findViewById(R.id.manualPairButton)
        manualPairingPanel = findViewById(R.id.manualPairingPanel)
        scannerContainer = findViewById(R.id.scannerContainer)
        scanLine = findViewById(R.id.scanLine)
        transferPanel = findViewById(R.id.transferPanel)
        transferList = findViewById(R.id.transferList)
        transferStatus = findViewById(R.id.transferStatus)
        transferProgressBar = findViewById(R.id.transferProgressBar)
        transferProgressDetails = findViewById(R.id.transferProgressDetails)
        cancelTransferButton = findViewById(R.id.cancelTransferButton)
        cancelTransferButton.setOnClickListener {
            val cancelled = transferClient?.cancelActiveTransfer() == true
            cancelTransferButton.isEnabled = false
            transferStatus.text = if (cancelled) "Cancelling transfer…" else "No active network transfer to cancel."
        }
        receiveAnimationPanel = findViewById(R.id.receiveAnimationPanel)
        receiveAnimationIcon = findViewById(R.id.receiveAnimationIcon)
        receiveAnimationPreview = findViewById(R.id.receiveAnimationPreview)
        receiveAnimationLabel = findViewById(R.id.receiveAnimationLabel)
        findViewById<Button>(R.id.receiveViewButton).setOnClickListener { latestReceivedTransfer?.let(::openReceivedTransfer) }
        findViewById<Button>(R.id.receiveSaveButton).setOnClickListener {
            latestReceivedTransfer?.let { transfer ->
                pendingDownload = transfer
                downloadPicker.launch(transfer.fileName)
            }
        }
        receiveSwitch = findViewById(R.id.receiveSwitch)
        notificationBridgeSwitch = findViewById(R.id.notificationBridgeSwitch)
        notificationBridgeStatus = findViewById(R.id.notificationBridgeStatus)
        notificationBridgeAppsButton = findViewById(R.id.notificationBridgeAppsButton)
        notificationBridgeSwitch.setOnCheckedChangeListener { _, enabled ->
            if (updatingNotificationBridgeUi) return@setOnCheckedChangeListener
            handleNotificationBridgeToggle(enabled)
        }
        notificationBridgeAppsButton.setOnClickListener {
            if (hasNotificationListenerAccess()) showNotificationAppPicker() else openNotificationListenerSettings()
        }
        findViewById<Button>(R.id.addAirlingTileButton).setOnClickListener { requestAirlingQuickSettingsTile() }
        receivingEnabled = getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
            .getBoolean("receiving_enabled", true)
        receiveSwitch.isChecked = receivingEnabled
        transferPanel.visibility = View.GONE
        findViewById<Button>(R.id.uploadButton).setOnClickListener { uploadPicker.launch(arrayOf("*/*")) }
        findViewById<Button>(R.id.edgeTransferButton).setOnClickListener { showEdgeTransferCategories() }
        findViewById<Button>(R.id.refreshButton).setOnClickListener { refreshTransfers() }
        findViewById<Button>(R.id.sharedFilesButton).setOnClickListener { showSharedFiles() }
        findViewById<Button>(R.id.activityHistoryButton).setOnClickListener { showActivityHistory() }
        receiveSwitch.setOnCheckedChangeListener { _, enabled ->
            receivingEnabled = enabled
            updateScreenAwakeState()
            getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
                .edit().putBoolean("receiving_enabled", enabled).apply()
            if (enabled && transferClient != null) {
                startEventStream()
                transferStatus.text = "Ready to receive. Listening for incoming files…"
            } else {
                stopEventStream()
                if (transferClient != null) transferStatus.text = "Receiving detection paused. You can still refresh and download files."
            }
        }
        nsdManager = getSystemService(Context.NSD_SERVICE) as NsdManager
        cameraExecutor = Executors.newSingleThreadExecutor()
        gestureExecutor = Executors.newSingleThreadExecutor()
        networkExecutor = Executors.newSingleThreadExecutor()
        networkExecutor.execute { cleanupExpiredPreviews() }
        val options = BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        scanner = BarcodeScanning.getClient(options)
        manualPairButton.setOnClickListener { pairUsingManualCode() }
        findViewById<Button>(R.id.discoverDevicesButton).setOnClickListener { discoverAvailableDevices() }
        manualPairingCode.setOnFocusChangeListener { view, hasFocus ->
            if (hasFocus) {
                // The first focus callback can run before Android resizes the
                // window for the IME. Scroll again after the keyboard is laid out.
                view.post {
                    rootScrollView.requestChildRectangleOnScreen(
                        view,
                        android.graphics.Rect(0, 0, view.width, view.height),
                        true
                    )
                }
            }
        }
        ViewCompat.setOnApplyWindowInsetsListener(rootScrollView) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bottomInset = maxOf(bars.bottom, ime.bottom)
            view.setPadding(view.paddingLeft, bars.top, view.paddingRight,
                bottomInset + (20 * resources.displayMetrics.density).toInt())
            if (ime.bottom > 0 && manualPairingCode.hasFocus()) {
                manualPairingCode.post {
                    rootScrollView.requestChildRectangleOnScreen(
                        manualPairingCode,
                        android.graphics.Rect(0, 0, manualPairingCode.width, manualPairingCode.height),
                        true
                    )
                }
            }
            insets
        }
        ViewCompat.requestApplyInsets(rootScrollView)
        manualPairingCode.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_DONE) {
                pairUsingManualCode()
                true
            } else false
        }
        confirmManualPairButton.setOnClickListener {
            val host = pendingManualHost
            val payload = pairingPayload
            if (host != null && payload?.certificate != null) {
                manualVerificationPanel.visibility = View.GONE
                pairWithHost(host, payload)
            }
        }
        cancelManualPairButton.setOnClickListener {
            pendingManualHost = null
            pairingPayload = null
            manualVerificationPanel.visibility = View.GONE
            scanBusy.set(false)
            showStatus("Pairing cancelled. You can scan the QR instead.")
        }
        scanButton.setOnClickListener {
            stopEventStream()
            pairingPayload = null
            sessionToken = null
            transferClient = null
            updateScreenAwakeState()
            transferPanel.visibility = View.GONE
            findViewById<View>(R.id.connectionIntro).visibility = View.VISIBLE
            scannerContainer.visibility = View.VISIBLE
            manualPairingPanel.visibility = View.VISIBLE
            scanBusy.set(false)
            showStatus("Point the camera at the QR displayed by your Airling host.")
            ensureCameraPermission()
        }
        restorePairedSession()
    }

    private fun restorePairedSession() {
        networkExecutor.execute {
            try {
                val stored = SecureSessionStore.load(this)
                if (stored == null) {
                    runOnUiThread { ensureCameraPermission() }
                    return@execute
                }
                val certificate = CertificateFactory.getInstance("X.509")
                    .generateCertificate(ByteArrayInputStream(stored.certificateDer)) as X509Certificate
                certificate.checkValidity()
                var activeHost = stored.host
                var client = TransferClient(activeHost, stored.port, certificate, stored.token)
                var reachable = false
                try {
                    client.listTransfers()
                    reachable = true
                } catch (error: Exception) {
                    if (error.message?.contains("session expired", ignoreCase = true) == true) {
                        SecureSessionStore.clear(this)
                        runOnUiThread {
                            showStatus("This pairing was revoked or expired. Scan the host QR to pair again.")
                            ensureCameraPermission()
                        }
                        return@execute
                    }
                    val discoveredHost = try {
                        discoverPairedHost(stored.serviceName, stored.port)
                    } catch (_: Exception) { null }
                    if (discoveredHost != null) {
                        activeHost = discoveredHost
                        client = TransferClient(activeHost, stored.port, certificate, stored.token)
                        try {
                            client.listTransfers()
                            reachable = true
                        } catch (retryError: Exception) {
                            if (retryError.message?.contains("session expired", ignoreCase = true) == true) {
                                SecureSessionStore.clear(this)
                                runOnUiThread {
                                    showStatus("This pairing was revoked or expired. Scan the host QR to pair again.")
                                    ensureCameraPermission()
                                }
                                return@execute
                            }
                        }
                        if (activeHost != stored.host) SecureSessionStore.save(this, stored.copy(host = activeHost))
                    }
                }
                transferClient = client
                sessionToken = stored.token
                runOnUiThread {
                    updateScreenAwakeState()
                    showStatus(if (reachable) {
                        "Reconnected securely to ${stored.serviceName}. No QR scan is needed."
                    } else {
                        "Your pairing is saved. The host is offline; Airling will reconnect when it is available."
                    })
                    scanButton.text = "Pair another device"
                    scannerContainer.visibility = View.GONE
                    manualPairingPanel.visibility = View.GONE
                    findViewById<View>(R.id.connectionIntro).visibility = View.GONE
                    transferPanel.visibility = View.VISIBLE
                    scanBusy.set(true)
                    refreshTransfers()
                    if (receivingEnabled) startEventStream()
                }
            } catch (_: Exception) {
                SecureSessionStore.clear(this)
                runOnUiThread {
                    showStatus("The saved pairing could not be read. Scan the host QR to pair again.")
                    ensureCameraPermission()
                }
            }
        }
    }
    @Suppress("DEPRECATION")
    private fun resolveNsdService(serviceInfo: NsdServiceInfo, listener: NsdManager.ResolveListener) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            nsdManager.resolveService(serviceInfo, ContextCompat.getMainExecutor(this), listener)
        } else {
            nsdManager.resolveService(serviceInfo, listener)
        }
    }

    @Suppress("DEPRECATION")
    private fun resolvedIpv4Address(serviceInfo: NsdServiceInfo): Inet4Address? {
        val addresses: List<java.net.InetAddress> = if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
        ) serviceInfo.hostAddresses else listOfNotNull(serviceInfo.host)
        return addresses.filterIsInstance<Inet4Address>().firstOrNull()
    }

    private fun applyImmersiveMode(targetWindow: android.view.Window) {
        val controller = WindowCompat.getInsetsController(targetWindow, targetWindow.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    private fun isAirlingService(serviceInfo: NsdServiceInfo): Boolean {
        // Android NSD implementations may expose the fully-qualified mDNS type
        // (_airling._tcp.local.) or the short DNS-SD type (_airling._tcp.).
        val discoveredType = serviceInfo.serviceType.trimEnd('.')
            .removeSuffix(".local")
        val expectedType = SERVICE_TYPE.trimEnd('.')
        return discoveredType.equals(expectedType, ignoreCase = true)
    }

    private fun discoverPairedHost(serviceName: String, expectedPort: Int): String? {
        val result = AtomicReference<String?>(null)
        val completed = CountDownLatch(1)
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) = Unit
            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (!isAirlingService(serviceInfo)) return
                try {
                    resolveNsdService(serviceInfo, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) { completed.countDown() }
                        override fun onServiceResolved(resolved: NsdServiceInfo) {
                            if (!resolved.serviceName.equals(serviceName, ignoreCase = true)) return
                            val attributes = resolved.attributes
                            val compatible = resolved.port == expectedPort &&
                                attributes["protocolVersion"]?.toString(Charsets.UTF_8) == "1" &&
                                attributes["scheme"]?.toString(Charsets.UTF_8) == "https" &&
                                attributes["httpPath"]?.toString(Charsets.UTF_8) == "/api/transfers" &&
                                attributes["eventsPath"]?.toString(Charsets.UTF_8) == "/api/events"
                            val address = resolvedIpv4Address(resolved)
                            if (compatible && address != null && address.isSiteLocalAddress) {
                                result.set(address.hostAddress)
                            }
                            completed.countDown()
                        }
                    })
                } catch (_: Exception) { completed.countDown() }
            }
            override fun onServiceLost(serviceInfo: NsdServiceInfo) = Unit
            override fun onDiscoveryStopped(serviceType: String) = Unit
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) { completed.countDown() }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
        }
        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
            completed.await(12, TimeUnit.SECONDS)
        } catch (_: Exception) {
            return null
        } finally {
            try { nsdManager.stopServiceDiscovery(listener) } catch (_: Exception) { }
        }
        return result.get()
    }

    private fun ensureCameraPermission() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCamera()
        } else cameraPermission.launch(Manifest.permission.CAMERA)
    }

    private fun startCamera() {
        val providerFuture = ProcessCameraProvider.getInstance(this)
        providerFuture.addListener({
            try {
                val provider = providerFuture.get()
                val preview = Preview.Builder().build().also { it.surfaceProvider = previewView.surfaceProvider }
                val analysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                analysis.setAnalyzer(cameraExecutor) { analyzeFrame(it) }
                provider.unbindAll()
                provider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
                startScannerAnimation()
            } catch (error: Exception) {
                showStatus("Could not start the camera: ${error.message ?: "unknown error"}")
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun startScannerAnimation() {
        if (!::scanLine.isInitialized || !scannerContainer.isShown) return
        scanLineAnimator?.cancel()
        scanLine.visibility = View.VISIBLE
        val travel = 92f * resources.displayMetrics.density
        scanLineAnimator = ValueAnimator.ofFloat(-travel, travel).apply {
            duration = 1350L
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
            interpolator = LinearInterpolator()
            addUpdateListener { scanLine.translationY = it.animatedValue as Float }
            start()
        }
    }

    private fun stopScannerAnimation() {
        scanLineAnimator?.cancel()
        scanLineAnimator = null
        if (::scanLine.isInitialized) scanLine.visibility = View.GONE
    }

    private fun stopPairingCamera() {
        if (!::previewView.isInitialized) return
        val providerFuture = ProcessCameraProvider.getInstance(this)
        providerFuture.addListener({
            try {
                providerFuture.get().unbindAll()
            } catch (_: Exception) {
                // Pairing continues over the network even if camera shutdown fails.
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun vibrateForQrRead() {
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        if (vibrator.hasVibrator()) {
            vibrator.vibrate(VibrationEffect.createOneShot(90L, VibrationEffect.DEFAULT_AMPLITUDE))
        } else {
            scannerContainer.performHapticFeedback(HapticFeedbackConstants.CONFIRM)
        }
    }

    private fun analyzeFrame(imageProxy: ImageProxy) {
        val mediaImage = imageProxy.image
        if (mediaImage == null || scanBusy.get()) {
            imageProxy.close()
            return
        }
        scanner.process(InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees))
            .addOnSuccessListener { barcodes ->
                val raw = barcodes.firstOrNull { it.format == Barcode.FORMAT_QR_CODE }?.rawValue
                if (!raw.isNullOrBlank() && scanBusy.compareAndSet(false, true)) {
                    runOnUiThread { handleScannedQr(raw) }
                }
            }
            .addOnFailureListener { /* Blurry frames are expected while moving the camera. */ }
            .addOnCompleteListener { imageProxy.close() }
    }

    private fun pairUsingManualCode() {
        val code = manualPairingCode.text.toString().trim()
        if (!code.matches(Regex("[0-9]{6}"))) {
            manualPairingCode.error = "Enter all 6 digits"
            manualPairingCode.requestFocus()
            manualPairingCode.post {
                val keyboard = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
                keyboard.showSoftInput(manualPairingCode, InputMethodManager.SHOW_IMPLICIT)
                manualPairingCode.requestRectangleOnScreen(
                    android.graphics.Rect(0, 0, manualPairingCode.width, manualPairingCode.height),
                    true
                )
            }
            showStatus("Enter the six-digit code displayed on Windows.")
            return
        }
        manualPairingCode.error = null
        val keyboard = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        keyboard.hideSoftInputFromWindow(manualPairingCode.windowToken, 0)
        try {
            if (!scanBusy.compareAndSet(false, true)) {
                showStatus("Pairing is already in progress.")
                return
            }
            val existingPayload = pairingPayload
            val payload = if (existingPayload != null &&
                existingPayload.code == code &&
                existingPayload.expiresAtUnixMs > System.currentTimeMillis()
            ) existingPayload else PairingPayload(
                serviceName = "Airling Windows",
                port = 4318,
                code = code,
                expiresAtUnixMs = System.currentTimeMillis() + 180_000,
                certificate = null,
                fingerprint = ""
            )
            pairingPayload = payload
            manualVerificationPanel.visibility = View.GONE
            val enteredHost = manualHostAddress.text.toString().trim()
            if (enteredHost.isNotBlank()) {
                connectToHostAddress(enteredHost, payload)
            } else {
                showStatus("Finding your Airling PC and preparing a secure identity check…")
                startServiceDiscovery(payload.serviceName)
            }
        } catch (error: Exception) {
            showStatus(error.message ?: "Could not start manual pairing.")
        }
    }

    private fun discoverAvailableDevices() {
        stopServiceDiscovery()
        scanBusy.set(true)
        discoveredDevicesContainer.removeAllViews()
        showStatus("Searching for Airling devices on your local network…")
        val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        discoveryMulticastLock = wifiManager.createMulticastLock("airling-device-list").apply {
            setReferenceCounted(false)
            acquire()
        }
        val found = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
        val queuedServices = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
        val pendingServices = java.util.ArrayDeque<NsdServiceInfo>()
        var resolutionInProgress = false
        var resolveNext: (() -> Unit)? = null
        resolveNext = {
            if (!resolutionInProgress && pendingServices.isNotEmpty()) {
                val candidate = pendingServices.removeFirst()
                resolutionInProgress = true
                try {
                    // Android NSD permits only one active resolveService request.
                    // Queue advertisements so nearby devices are resolved reliably.
                    resolveNsdService(candidate, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                            resolutionInProgress = false
                            resolveNext?.invoke()
                        }
                        override fun onServiceResolved(resolved: NsdServiceInfo) {
                            try {
                                val address = resolvedIpv4Address(resolved) ?: return
                                if (!address.isSiteLocalAddress || resolved.port != 4318) return
                                val attrs = resolved.attributes
                                val compatible = attrs["protocolVersion"]?.toString(Charsets.UTF_8) == "1" &&
                                    attrs["scheme"]?.toString(Charsets.UTF_8) == "https" &&
                                    attrs["httpPath"]?.toString(Charsets.UTF_8) == "/api/transfers" &&
                                    attrs["eventsPath"]?.toString(Charsets.UTF_8) == "/api/events"
                                if (!compatible) return
                                val host = address.hostAddress ?: return
                                val identity = "${resolved.serviceName}|$host"
                                if (!found.add(identity)) return
                                runOnUiThread {
                                    val item = Button(this@MainActivity).apply {
                                        text = "${resolved.serviceName}  ·  $host"
                                        isAllCaps = false
                                        setOnClickListener {
                                            manualHostAddress.setText(host)
                                            showStatus("Selected ${resolved.serviceName}. Enter the six-digit code shown on Windows.")
                                        }
                                    }
                                    discoveredDevicesContainer.addView(item)
                                    showStatus("Found ${found.size} network address(es) for Airling devices.")
                                }
                            } finally {
                                resolutionInProgress = false
                                resolveNext?.invoke()
                            }
                        }
                    })
                } catch (_: Exception) {
                    resolutionInProgress = false
                    resolveNext?.invoke()
                }
            }
        }
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) {
                runOnUiThread { showStatus("Scanning your Wi-Fi network for Airling devices…") }
            }
            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (!isAirlingService(serviceInfo)) return
                val serviceKey = serviceInfo.serviceName.lowercase()
                if (!queuedServices.add(serviceKey)) return
                pendingServices.addLast(serviceInfo)
                resolveNext?.invoke()
            }
            override fun onServiceLost(serviceInfo: NsdServiceInfo) = Unit
            override fun onDiscoveryStopped(serviceType: String) = Unit
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                runOnUiThread {
                    scanBusy.set(false)
                    showStatus("Device discovery failed. Check Wi-Fi and local network permissions.")
                }
                stopServiceDiscovery()
            }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
        }
        discoveryListener = listener
        discoveryTimeout = Runnable {
            stopServiceDiscovery()
            scanBusy.set(false)
            if (found.isEmpty()) showStatus("No Airling devices found. You can still enter the PC address manually.")
            else showStatus("Discovery finished. Select a device and enter its pairing code.")
        }
        mainHandler.postDelayed(discoveryTimeout!!, 12_000)
        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (error: Exception) {
            stopServiceDiscovery()
            showStatus("Could not search for nearby devices: ${error.message}")
        }
    }
    private fun connectToHostAddress(
        host: String,
        payload: PairingPayload,
        fallbackToDiscovery: Boolean = false
    ) {
        if (!host.matches(Regex("(?i)[a-z0-9.-]{1,253}"))) {
            if (fallbackToDiscovery) {
                showStatus("Finding the Airling PC on your local network…")
                startServiceDiscovery(payload.serviceName)
            } else {
                scanBusy.set(false)
                showStatus("Enter a valid local IP address or host name.")
            }
            return
        }
        showStatus("Connecting to the scanned Airling host and completing secure pairing…")
        networkExecutor.execute {
            try {
                val certificate = retrieveHostCertificate(host, payload.port)
                if (payload.fingerprint.isNotBlank()) {
                    val actualFingerprint = sha256Fingerprint(certificate)
                    require(normalizeFingerprint(actualFingerprint) == normalizeFingerprint(payload.fingerprint)) {
                        "TLS certificate mismatch for $host:${payload.port}. Expected ${payload.fingerprint}; received $actualFingerprint."
                    }
                    val verifiedPayload = payload.copy(certificate = certificate)
                    pairingPayload = verifiedPayload
                    pairWithHost(host, verifiedPayload)
                } else {
                    showManualVerification(host, payload, certificate)
                }
            } catch (error: Exception) {
                if (fallbackToDiscovery && payload.expiresAtUnixMs > System.currentTimeMillis()) {
                    runOnUiThread {
                        val directError = error.message ?: error.javaClass.simpleName
                        showStatus("Direct connection failed: $directError. Checking the local network…")
                        startServiceDiscovery(payload.serviceName, directError)
                    }
                } else {
                    runOnUiThread {
                        scanBusy.set(false)
                        showStatus(error.message ?: "Could not verify the selected Airling host.")
                    }
                }
            }
        }
    }

    private fun retrieveHostCertificate(host: String, port: Int): X509Certificate {
        val trustAll = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        val context = SSLContext.getInstance("TLS")
        context.init(null, arrayOf(trustAll), SecureRandom())
        val connection = (URL("https://$host:$port/health").openConnection() as HttpsURLConnection).apply {
            sslSocketFactory = context.socketFactory
            hostnameVerifier = HostnameVerifier { _, _ -> true }
            connectTimeout = 5000
            readTimeout = 5000
            requestMethod = "GET"
        }
        try {
            connection.connect()
            val certificate = connection.serverCertificates.firstOrNull() as? X509Certificate
                ?: throw IllegalStateException("The Airling host did not provide a valid TLS certificate.")
            certificate.checkValidity()
            return certificate
        } finally {
            connection.disconnect()
        }
    }

    private fun verificationNumber(certificate: X509Certificate): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(certificate.encoded)
        val number = (((digest[0].toLong() and 0xff) shl 24) or
            ((digest[1].toLong() and 0xff) shl 16) or
            ((digest[2].toLong() and 0xff) shl 8) or
            (digest[3].toLong() and 0xff)) % 1_000_000L
        return "%06d".format(number)
    }

    private fun showManualVerification(host: String, payload: PairingPayload, certificate: X509Certificate) {
        val fingerprint = sha256Fingerprint(certificate)
        val updated = payload.copy(certificate = certificate, fingerprint = fingerprint)
        pairingPayload = updated
        pendingManualHost = host
        runOnUiThread {
            manualVerificationCode.text = verificationNumber(certificate)
            manualVerificationPanel.visibility = View.VISIBLE
            showStatus("Compare the security number with the one shown in Airling on Windows.")
        }
    }

    private fun String.isValidIpv4Address(): Boolean {
        val octets = split(".")
        return octets.size == 4 && octets.all { part ->
            part.isNotEmpty() && part.length <= 3 && part.all(Char::isDigit) &&
                part.toIntOrNull()?.let { it in 0..255 } == true
        }
    }

    private fun handleScannedQr(raw: String) {
        try {
            val json = JSONObject(raw)
            require(json.optString("kind") == "airling.pairing") { "This is not an Airling pairing QR." }
            require(json.optString("protocolVersion") == "1") { "This QR uses an unsupported Airling protocol version." }
            val serviceName = json.getString("serviceName")
            val port = json.getInt("port")
            val code = json.getString("code")
            val expiresAt = json.getLong("expiresAtUnixMs")
            val fingerprint = json.getString("fingerprintSha256")
            val hostAddress = json.optString("hostAddress").trim()
            require(port in 1..65535 && json.getString("scheme") == "https") { "The pairing endpoint is invalid." }
            require(json.getString("httpPath") == "/api/transfers" && json.getString("eventsPath") == "/api/events") {
                "The QR advertises unsupported Airling endpoints."
            }
            require(serviceName.isNotBlank() && code.matches(Regex("[0-9]{6}")) && expiresAt > System.currentTimeMillis()) {
                "The pairing QR is invalid or has expired."
            }
            require(fingerprint.matches(Regex("(?i)([0-9a-f]{2}:){31}[0-9a-f]{2}"))) {
                "The QR does not contain a valid host certificate fingerprint."
            }
            stopScannerAnimation()
            vibrateForQrRead()
            val payload = PairingPayload(serviceName, port, code, expiresAt, null, normalizeFingerprint(fingerprint))
            pairingPayload = payload

            // A QR scan is the complete pairing action. Do not copy its contents
            // into the manual fallback fields or leave the camera scanning behind.
            scannerContainer.visibility = View.GONE
            manualPairingPanel.visibility = View.GONE
            stopPairingCamera()

            if (hostAddress.isValidIpv4Address()) {
                showStatus("QR recognized. Pairing with the Windows PC automatically…")
                connectToHostAddress(hostAddress, payload, fallbackToDiscovery = true)
            } else {
                showStatus("QR recognized. Finding the Windows PC and pairing automatically…")
                startServiceDiscovery(serviceName)
            }
        } catch (error: Exception) {
            scanBusy.set(false)
            showStatus(error.message ?: "Could not read the Airling pairing QR.")
        }
    }

    private fun startServiceDiscovery(expectedName: String, directConnectionError: String? = null) {
        stopServiceDiscovery()
        // Android Wi-Fi firmware commonly filters multicast packets while the
        // screen is idle. Hold a multicast lock for the short mDNS discovery
        // window so NSD can receive the host's _airling._tcp advertisement.
        val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        discoveryMulticastLock = wifiManager.createMulticastLock("airling-mdns-discovery").apply {
            setReferenceCounted(false)
            acquire()
        }
        val resolving = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) {
                runOnUiThread { showStatus("Looking for the QR host on your local network…") }
            }
            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (!isAirlingService(serviceInfo) ||
                    !serviceInfo.serviceName.equals(expectedName, ignoreCase = true)
                ) return
                val serviceKey = serviceInfo.serviceName.lowercase()
                if (!resolving.add(serviceKey)) return
                runOnUiThread { showStatus("Found the host. Verifying its network identity…") }
                try {
                    resolveNsdService(serviceInfo, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                        resolving.remove(serviceInfo.serviceName.lowercase())
                    }
                    override fun onServiceResolved(resolved: NsdServiceInfo) {
                        resolving.remove(resolved.serviceName.lowercase())
                        val payload = pairingPayload ?: return
                        if (!resolved.serviceName.equals(expectedName, ignoreCase = true)) return
                        val address = resolvedIpv4Address(resolved)
                        val attributes = resolved.attributes
                        val validTxt = attributes["protocolVersion"]?.toString(Charsets.UTF_8) == "1" &&
                            attributes["scheme"]?.toString(Charsets.UTF_8) == "https" &&
                            attributes["httpPath"]?.toString(Charsets.UTF_8) == "/api/transfers" &&
                            attributes["eventsPath"]?.toString(Charsets.UTF_8) == "/api/events"
                        if (!validTxt || resolved.port != payload.port || address == null || !address.isSiteLocalAddress) {
                            stopServiceDiscovery()
                            runOnUiThread {
                                scanBusy.set(false)
                                showStatus("The discovered service does not match the secure pairing details.")
                            }
                            return
                        }
                        stopServiceDiscovery()
                        val host = address.hostAddress ?: return
                        if (payload.certificate == null) {
                            networkExecutor.execute {
                                try {
                                    val certificate = retrieveHostCertificate(host, payload.port)
                                    if (payload.fingerprint.isNotBlank()) {
                                        val actualFingerprint = sha256Fingerprint(certificate)
                                        require(normalizeFingerprint(actualFingerprint) == normalizeFingerprint(payload.fingerprint)) {
                                            "TLS certificate mismatch for $host:${payload.port}. Expected ${payload.fingerprint}; received $actualFingerprint."
                                        }
                                        val verifiedPayload = payload.copy(certificate = certificate)
                                        pairingPayload = verifiedPayload
                                        pairWithHost(host, verifiedPayload)
                                    } else {
                                        showManualVerification(host, payload, certificate)
                                    }
                                } catch (error: Exception) {
                                    runOnUiThread {
                                        scanBusy.set(false)
                                        showStatus(error.message ?: "Could not verify the Airling host.")
                                    }
                                }
                            }
                        } else {
                            pairWithHost(host, payload)
                        }
                    }
                    })
                } catch (_: Exception) {
                    resolving.remove(serviceKey)
                }
            }
            override fun onServiceLost(serviceInfo: NsdServiceInfo) = Unit
            override fun onDiscoveryStopped(serviceType: String) = Unit
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                stopServiceDiscovery()
                runOnUiThread {
                    scanBusy.set(false)
                    showStatus("Local device discovery failed. Check Wi-Fi and local network permissions.")
                }
            }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = stopServiceDiscovery()
        }
        discoveryListener = listener
        discoveryTimeout = Runnable {
            stopServiceDiscovery()
            scanBusy.set(false)
            val discoveryError = "No matching Airling host was found. Check that both devices share the same Wi-Fi network and that visibility is enabled on Windows."
            showStatus(
                if (directConnectionError.isNullOrBlank()) discoveryError
                else "Direct connection failed: $directConnectionError. $discoveryError"
            )
        }
        mainHandler.postDelayed(discoveryTimeout!!, 15_000)
        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (error: Exception) {
            stopServiceDiscovery()
            scanBusy.set(false)
            showStatus("Could not search for nearby Airling devices: ${error.message}")
        }
    }

    private fun pairWithHost(host: String, payload: PairingPayload) {
        networkExecutor.execute {
            try {
                require(payload.expiresAtUnixMs > System.currentTimeMillis()) {
                    "The pairing code expired. Generate a new QR on the host."
                }
                val certificate = payload.certificate ?: throw IllegalStateException("Confirm the host security number before pairing.")
                val trustManager = PinnedCertificateTrustManager(certificate, payload.fingerprint)
                val sslContext = SSLContext.getInstance("TLS")
                sslContext.init(null, arrayOf(trustManager), SecureRandom())
                val client = OkHttpClient.Builder().sslSocketFactory(sslContext.socketFactory, trustManager).build()
                val body = JSONObject().put("code", payload.code).toString()
                    .toRequestBody("application/json; charset=utf-8".toMediaType())
                val request = Request.Builder()
                    .url("https://$host:${payload.port}/api/pairing/claim")
                    .post(body)
                    .build()
                client.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        throw IllegalStateException(
                            if (response.code == 401) "The pairing code is invalid or expired."
                            else if (response.code == 429) "Too many attempts. Wait before trying again."
                            else "The host rejected pairing (HTTP ${response.code})."
                        )
                    }
                    val responseJson = JSONObject(response.body?.string() ?: "{}")
                    val token = responseJson.getString("token")
                    require(responseJson.optString("tokenType") == "Bearer" && token.isNotBlank()) {
                        "The host returned an invalid session token."
                    }
                    SecureSessionStore.save(this@MainActivity, StoredAirlingSession(
                        host, payload.port, payload.serviceName, certificate.encoded, token
                    ))
                    sessionToken = token
                    transferClient = TransferClient(host, payload.port, certificate, token)
                }
                runOnUiThread {
                    showStatus("Securely paired with ${payload.serviceName}. This device will reconnect without another QR scan.")
                    scanButton.text = "Pair another device"
                    scannerContainer.visibility = View.GONE
                    manualPairingPanel.visibility = View.GONE
                    findViewById<View>(R.id.connectionIntro).visibility = View.GONE
                    transferPanel.visibility = View.VISIBLE
                    scanBusy.set(true)
                    receiveSwitch.isChecked = true
                    updateScreenAwakeState()
                    refreshTransfers()
                    if (receivingEnabled) startEventStream()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    scanBusy.set(false)
                    showStatus(error.message ?: "Secure pairing failed.")
                }
            }
        }
    }


    private fun createTransferPreview(uri: Uri, fileName: String): View {
        val extension = fileName.substringAfterLast('.', "").lowercase()
        val preview = FrameLayout(this).apply {
            background = android.graphics.drawable.GradientDrawable().apply {
                setColor(themeColor(R.color.surface))
                cornerRadius = 16.toDp().toFloat()
                setStroke(1.toDp(), themeColor(R.color.surface_outline))
            }
            clipToOutline = true
            layoutParams = LinearLayout.LayoutParams(92.toDp(), 96.toDp()).apply {
                marginEnd = 12.toDp()
            }
        }
        val image = ImageView(this).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            contentDescription = "Preview of $fileName"
        }
        preview.addView(image, FrameLayout.LayoutParams(-1, -1))
        val label = TextView(this).apply {
            text = extension.uppercase().ifBlank { "FILE" }.take(5)
            textSize = 10f
            gravity = Gravity.CENTER
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            background = android.graphics.drawable.GradientDrawable().apply {
                setColor(when (extension) {
                    "pdf" -> Color.rgb(190, 42, 45)
                    "xls", "xlsx", "csv" -> Color.rgb(35, 125, 76)
                    "doc", "docx" -> Color.rgb(35, 91, 170)
                    "ppt", "pptx" -> Color.rgb(191, 83, 47)
                    else -> Color.rgb(36, 105, 111)
                })
                cornerRadius = 7.toDp().toFloat()
            }
            setPadding(7.toDp(), 4.toDp(), 7.toDp(), 4.toDp())
        }
        preview.addView(label, FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.END).apply {
            setMargins(0, 0, 7.toDp(), 7.toDp())
        })
        if (extension in setOf("jpg", "jpeg", "png", "webp", "gif", "bmp")) {
            try {
                contentResolver.openInputStream(uri)?.use { stream ->
                    val bitmap = android.graphics.BitmapFactory.decodeStream(stream)
                    if (bitmap != null) image.setImageBitmap(bitmap)
                }
            } catch (_: Exception) { }
        } else if (extension == "pdf") {
            try {
                val file = java.io.File(cacheDir, "preview-${uri.lastPathSegment?.hashCode() ?: fileName.hashCode()}.pdf")
                if (!file.exists()) contentResolver.openInputStream(uri)?.use { input ->
                    file.outputStream().use { output -> input.copyTo(output) }
                }
                if (file.exists()) {
                    android.os.ParcelFileDescriptor.open(file, android.os.ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                        android.graphics.pdf.PdfRenderer(descriptor).use { renderer ->
                            if (renderer.pageCount > 0) renderer.openPage(0).use { page ->
                                val bitmap = android.graphics.Bitmap.createBitmap(
                                    360, (360f * page.height / page.width).toInt().coerceAtLeast(1),
                                    android.graphics.Bitmap.Config.ARGB_8888
                                )
                                page.render(bitmap, null, null, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                                image.setImageBitmap(bitmap)
                            }
                        }
                    }
                }
            } catch (_: Exception) { }
        }
        return preview
    }

    private fun showFileDetails(
        fileName: String,
        size: Long,
        timestamp: String,
        action: String,
        transfer: AirlingTransfer? = null
    ) {
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(24.toDp(), 18.toDp(), 24.toDp(), 8.toDp())
        }
        content.addView(TextView(this).apply {
            text = fileTypeIcon(fileName)
            textSize = 38f
            gravity = Gravity.CENTER
            setTextColor(themeColor(R.color.accent))
            background = android.graphics.drawable.GradientDrawable().apply {
                setColor(themeColor(R.color.surface_control))
                cornerRadius = 22.toDp().toFloat()
                setStroke(1.toDp(), themeColor(R.color.accent))
            }
            layoutParams = LinearLayout.LayoutParams(84.toDp(), 88.toDp()).apply { bottomMargin = 16.toDp() }
        })
        content.addView(TextView(this).apply {
            text = fileName
            textSize = 17f
            gravity = Gravity.CENTER
            maxLines = 3
            setTextColor(themeColor(R.color.text_primary))
            typeface = android.graphics.Typeface.DEFAULT_BOLD
        })
        content.addView(TextView(this).apply {
            text = "${formatBytes(size)}  ·  $timestamp\n$action"
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(themeColor(R.color.text_secondary))
            setPadding(0, 10.toDp(), 0, 18.toDp())
        })
        val builder = AlertDialog.Builder(this)
            .setTitle("File details")
            .setView(content)
            .setNegativeButton("Close", null)
        if (transfer != null) {
            builder.setNeutralButton("Save to this phone") { _, _ ->
                pendingDownload = transfer
                downloadPicker.launch(transfer.fileName)
            }
            builder.setPositiveButton("View") { _, _ -> openReceivedTransfer(transfer) }
        } else {
            builder.setPositiveButton("OK", null)
        }
        val dialog = builder.create()
        dialog.show()
        dialog.window?.setLayout(
            (resources.displayMetrics.widthPixels * .88f).toInt(),
            WindowManager.LayoutParams.WRAP_CONTENT
        )
        dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.setTextColor(themeColor(R.color.accent))
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE)?.setTextColor(themeColor(R.color.text_secondary))
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL)?.setTextColor(themeColor(R.color.accent))
    }

    private fun refreshTransfers() {
        val client = transferClient ?: return
        transferStatus.text = "Refreshing shared files…"
        networkExecutor.execute {
            try {
                val sentIds = readActivityEntries().let { entries ->
                    (0 until entries.length()).mapNotNull { index ->
                        val entry = entries.optJSONObject(index) ?: return@mapNotNull null
                        if (entry.optString("action") == "Sent to PC") entry.optString("transferId") else null
                    }.toSet()
                }
                val pinnedId = latestReceivedTransfer?.id
                val items = client.listTransfers().filter { it.id != pinnedId && it.id !in sentIds && it.id !in locallyUploadedTransferIds }
                runOnUiThread {
                    transferList.removeAllViews()
                    transferStatus.text = if (items.isEmpty()) {
                        "No shared files yet."
                    } else {
                        "${items.size} shared files · Open Shared files to browse"
                    }
                    findViewById<Button>(R.id.sharedFilesButton).text =
                        if (items.isEmpty()) "Shared files" else "Shared files · ${items.size}"
                }
            } catch (error: Exception) {
                runOnUiThread { transferStatus.text = error.message ?: "Could not load shared files." }
            }
        }
    }

    private fun showSharedFiles() {
        val client = transferClient ?: return
        val loading = TextView(this).apply {
            text = "Loading shared files…"
            textSize = 14f
            gravity = Gravity.CENTER
            setTextColor(themeColor(R.color.text_secondary))
            setPadding(24.toDp(), 36.toDp(), 24.toDp(), 36.toDp())
        }
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            clipToPadding = false
            setPadding(0, 6.toDp(), 0, 8.toDp())
            addView(list)
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("Shared files")
            .setView(scroll)
            .setNegativeButton("Close", null)
            .create()
        list.addView(loading)
        dialog.show()
        dialog.window?.setLayout(
            (resources.displayMetrics.widthPixels * .94f).toInt(),
            (resources.displayMetrics.heightPixels * .78f).toInt()
        )
        networkExecutor.execute {
            try {
                val sentIds = readActivityEntries().let { entries ->
                    (0 until entries.length()).mapNotNull { index ->
                        val entry = entries.optJSONObject(index) ?: return@mapNotNull null
                        if (entry.optString("action") == "Sent to PC") entry.optString("transferId") else null
                    }.toSet()
                }
                val pinnedId = latestReceivedTransfer?.id
                val items = client.listTransfers().filter { it.id != pinnedId && it.id !in sentIds && it.id !in locallyUploadedTransferIds }
                runOnUiThread {
                    if (!dialog.isShowing) return@runOnUiThread
                    list.removeAllViews()
                    if (items.isEmpty()) {
                        list.addView(TextView(this).apply {
                            text = "No shared files yet. Files received from your PC will appear here."
                            textSize = 13f
                            gravity = Gravity.CENTER
                            setTextColor(themeColor(R.color.text_secondary))
                            setPadding(24.toDp(), 48.toDp(), 24.toDp(), 48.toDp())
                        })
                    } else {
                        items.forEach { transfer ->
                            val row = LinearLayout(this).apply {
                                orientation = LinearLayout.HORIZONTAL
                                gravity = Gravity.CENTER_VERTICAL
                                setPadding(14.toDp(), 13.toDp(), 14.toDp(), 13.toDp())
                                background = android.graphics.drawable.GradientDrawable().apply {
                                    setColor(themeColor(R.color.surface))
                                    cornerRadius = 17.toDp().toFloat()
                                    setStroke(1.toDp(), themeColor(R.color.surface_outline))
                                }
                                isClickable = true
                                isFocusable = true
                                layoutParams = LinearLayout.LayoutParams(
                                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
                                ).apply { bottomMargin = 9.toDp() }
                                setOnClickListener {
                                    showFileDetails(transfer.fileName, transfer.size, transfer.createdAt, "Received from PC", transfer)
                                }
                            }
                            val icon = TextView(this).apply {
                                text = fileTypeIcon(transfer.fileName)
                                textSize = 24f
                                gravity = Gravity.CENTER
                                setTextColor(themeColor(R.color.accent))
                                background = android.graphics.drawable.GradientDrawable().apply {
                                    setColor(themeColor(R.color.surface_control))
                                    cornerRadius = 13.toDp().toFloat()
                                }
                                layoutParams = LinearLayout.LayoutParams(52.toDp(), 54.toDp()).apply {
                                    marginEnd = 13.toDp()
                                }
                            }
                            val info = LinearLayout(this).apply {
                                orientation = LinearLayout.VERTICAL
                                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                            }
                            info.addView(TextView(this).apply {
                                text = transfer.fileName
                                textSize = 14f
                                maxLines = 2
                                ellipsize = android.text.TextUtils.TruncateAt.END
                                setTextColor(themeColor(R.color.text_primary))
                                typeface = android.graphics.Typeface.DEFAULT_BOLD
                            })
                            info.addView(TextView(this).apply {
                                text = "${formatBytes(transfer.size)} · ${transfer.createdAt}"
                                textSize = 11f
                                setTextColor(themeColor(R.color.text_secondary))
                                setPadding(0, 5.toDp(), 0, 0)
                            })
                            row.addView(icon)
                            row.addView(info)
                            row.addView(TextView(this).apply {
                                text = "›"
                                textSize = 28f
                                setTextColor(themeColor(R.color.accent))
                                setPadding(8.toDp(), 0, 2.toDp(), 0)
                            })
                            list.addView(row)
                            if (transfer.id == lastArrivedTransferId) {
                                row.alpha = 0f
                                row.translationY = 14f
                                row.animate().alpha(1f).translationY(0f).setDuration(360).start()
                            }
                        }
                        lastArrivedTransferId = null
                    }
                    transferStatus.text = if (items.isEmpty()) "No shared files yet." else "${items.size} shared files"
                    findViewById<Button>(R.id.sharedFilesButton).text =
                        if (items.isEmpty()) "Shared files" else "Shared files · ${items.size}"
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (!dialog.isShowing) return@runOnUiThread
                    list.removeAllViews()
                    list.addView(TextView(this).apply {
                        text = error.message ?: "Could not load shared files."
                        setTextColor(themeColor(R.color.status_error))
                        setPadding(20.toDp(), 24.toDp(), 20.toDp(), 24.toDp())
                    })
                }
            }
        }
    }

    private fun fileTypeIcon(fileName: String): String {
        return when (fileName.substringAfterLast('.', "").lowercase()) {
            "pdf" -> "PDF"
            "doc", "docx", "odt", "rtf" -> "DOC"
            "xls", "xlsx", "csv" -> "XLS"
            "ppt", "pptx" -> "PPT"
            "zip", "rar", "7z", "tar", "gz" -> "ZIP"
            "png", "jpg", "jpeg", "gif", "webp", "svg", "heic" -> "IMG"
            "mp4", "mov", "mkv", "avi", "webm" -> "VID"
            "mp3", "wav", "flac", "m4a", "ogg" -> "AUD"
            "js", "ts", "tsx", "jsx", "py", "rs", "java", "kt", "json", "html", "css" -> "CODE"
            else -> fileName.substringAfterLast('.', "FILE").take(4).uppercase()
        }
    }

    private fun fileTypeColor(fileName: String): Int {
        val extension = fileName.substringAfterLast('.', "").lowercase()
        val color = when (extension) {
            "pdf" -> "#E2231A"
            "xls", "xlsx", "csv" -> "#217346"
            "doc", "docx", "odt", "rtf" -> "#185ABD"
            "ppt", "pptx" -> "#D24726"
            "png", "jpg", "jpeg", "gif", "webp", "svg", "heic" -> "#8B5CF6"
            "zip", "rar", "7z", "tar", "gz" -> "#D69B32"
            else -> "#168F91"
        }
        return android.graphics.Color.parseColor(color)
    }

    private data class TransferRateSample(
        var lastBytes: Long = 0,
        var lastAtMs: Long = 0,
        var lastUiAtMs: Long = 0,
        var speedBytesPerSecond: Double = 0.0
    )

    private fun updateTransferProgress(
        fileName: String,
        direction: String,
        transferred: Long,
        total: Long,
        sample: TransferRateSample
    ) {
        val now = android.os.SystemClock.elapsedRealtime()
        val elapsed = if (sample.lastAtMs > 0) (now - sample.lastAtMs) / 1000.0 else 0.0
        val delta = (transferred - sample.lastBytes).coerceAtLeast(0)
        if (elapsed > 0 && delta > 0) {
            val instant = delta / elapsed
            sample.speedBytesPerSecond = if (sample.speedBytesPerSecond > 0) {
                sample.speedBytesPerSecond * 0.68 + instant * 0.32
            } else instant
        }
        sample.lastBytes = transferred
        sample.lastAtMs = now
        if (now - sample.lastUiAtMs < 120 && transferred < total) return
        sample.lastUiAtMs = now
        val percent = if (total > 0) ((transferred * 1000L) / total).toInt().coerceIn(0, 1000) else 0
        val remaining = (total - transferred).coerceAtLeast(0)
        val speed = sample.speedBytesPerSecond
        val rate = if (speed > 0) "${formatBytes(speed.toLong())}/s" else "Calculating speed…"
        val eta = if (remaining == 0L && total > 0) "Verifying integrity…"
            else if (speed > 1.0) {
                formatDuration((remaining / speed).toLong()) + " left"
            } else "Calculating time…"
        mainHandler.post {
            transferProgressBar.visibility = View.VISIBLE
            transferProgressDetails.visibility = View.VISIBLE
            cancelTransferButton.visibility = if (transferred < total) View.VISIBLE else View.GONE
            transferProgressBar.progress = percent
            transferProgressDetails.text = "$direction · $rate · $eta"
            val completed = if (total > 0) (transferred * 100 / total).coerceIn(0, 100) else 0
            transferStatus.text = "$direction · $completed% · ${formatBytes(transferred)} / ${formatBytes(total)}"
            receiveAnimationLabel.text = "$fileName · $completed%"
        }
    }

    private fun hideTransferProgress() {
        mainHandler.post {
            transferProgressBar.visibility = View.GONE
            transferProgressDetails.visibility = View.GONE
            cancelTransferButton.visibility = View.GONE
            cancelTransferButton.isEnabled = true
        }
    }

    private fun showLatestReceivedTransfer(transfer: AirlingTransfer, loadPreview: Boolean = true) {
        latestReceivedTransfer = transfer
        latestPreviewGeneration += 1
        val generation = latestPreviewGeneration
        receiveAnimationPanel.visibility = View.VISIBLE
        findViewById<Button>(R.id.receiveViewButton).visibility = View.VISIBLE
        findViewById<Button>(R.id.receiveSaveButton).visibility = View.VISIBLE
        showIncomingFileBounce(transfer.fileName, "Arrived from your PC", immersive = true)
        receiveAnimationPanel.alpha = 0f
        receiveAnimationPanel.translationY = 12f
        receiveAnimationPanel.animate().alpha(1f).translationY(0f).setDuration(260).start()

        if (!loadPreview) {
            receiveAnimationLabel.text = "${transfer.fileName} · Ready to view or save"
            return
        }
        val extension = transfer.fileName.substringAfterLast('.', "").lowercase()
        if (transfer.size > 20L * 1024L * 1024L ||
            extension !in setOf("pdf", "png", "jpg", "jpeg", "webp", "bmp", "gif")
        ) {
            receiveAnimationLabel.text = "${transfer.fileName} · Ready to view or save"
            return
        }
        val client = transferClient ?: return
        networkExecutor.execute {
            val previewFile = java.io.File(cacheDir, "airling-preview-${transfer.id}.part")
            try {
                client.download(transfer, previewFile) { _, _ -> }
                val bitmap = createReceivePreview(previewFile)
                mainHandler.post {
                    if (generation != latestPreviewGeneration || latestReceivedTransfer?.id != transfer.id) {
                        previewFile.delete()
                        return@post
                    }
                    if (bitmap != null) {
                        receiveAnimationPreview.setImageBitmap(bitmap)
                        receiveAnimationPreview.visibility = View.VISIBLE
                        receiveAnimationIcon.visibility = View.GONE
                    }
                    receiveAnimationLabel.text = "${transfer.fileName} · Ready to view or save"
                }
                previewFile.delete()
            } catch (_: Exception) {
                previewFile.delete()
                mainHandler.post {
                    if (generation == latestPreviewGeneration && latestReceivedTransfer?.id == transfer.id) {
                        receiveAnimationLabel.text = "${transfer.fileName} · Ready to view or save"
                    }
                }
            }
        }
    }

    private fun createReceivePreview(file: java.io.File): Bitmap? {
        return try {
            val extension = file.extension.lowercase()
            if (extension == "pdf") {
                val descriptor = android.os.ParcelFileDescriptor.open(file, android.os.ParcelFileDescriptor.MODE_READ_ONLY)
                descriptor.use { parcel ->
                    android.graphics.pdf.PdfRenderer(parcel).use { renderer ->
                        if (renderer.pageCount == 0) return null
                        renderer.openPage(0).use { page ->
                            val scale = minOf(420f / page.width.coerceAtLeast(1), 520f / page.height.coerceAtLeast(1))
                            val width = (page.width * scale).toInt().coerceAtLeast(1)
                            val height = (page.height * scale).toInt().coerceAtLeast(1)
                            Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { bitmap ->
                                bitmap.eraseColor(android.graphics.Color.WHITE)
                                page.render(bitmap, null, null, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            }
                        }
                    }
                }
            } else if (extension in setOf("png", "jpg", "jpeg", "webp", "bmp", "gif")) {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(file.absolutePath, bounds)
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
                var sample = 1
                while (bounds.outWidth / sample > 420 || bounds.outHeight / sample > 520) sample *= 2
                BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply {
                    inSampleSize = sample
                    inPreferredConfig = Bitmap.Config.RGB_565
                })
            } else null
        } catch (_: Exception) {
            null
        }
    }

    private fun showIncomingFileBounce(
        fileName: String,
        message: String,
        immersive: Boolean = false,
        previewBitmap: Bitmap? = null
    ) {
        if (immersive) {
            showImmersiveReceiveAnimation(fileName, message)
            return
        }
        if (previewBitmap != null) {
            receiveAnimationPreview.setImageBitmap(previewBitmap)
            receiveAnimationPreview.visibility = View.VISIBLE
            receiveAnimationIcon.visibility = View.GONE
        } else {
            receiveAnimationPreview.setImageDrawable(null)
            receiveAnimationPreview.visibility = View.GONE
            receiveAnimationIcon.visibility = View.VISIBLE
            receiveAnimationIcon.text = fileTypeIcon(fileName)
        }
        receiveAnimationLabel.text = "$fileName · $message"
        receiveAnimationPanel.visibility = View.VISIBLE
        receiveAnimationPanel.alpha = 1f
        receiveAnimationIcon.animate().cancel()
        receiveAnimationIcon.scaleX = 0.55f
        receiveAnimationIcon.scaleY = 0.55f
        receiveAnimationIcon.rotation = -9f
        receiveAnimationIcon.animate()
            .scaleX(1.16f).scaleY(1.16f).rotation(5f)
            .setDuration(260)
            .setInterpolator(android.view.animation.OvershootInterpolator(2.2f))
            .withEndAction {
                receiveAnimationIcon.animate()
                    .scaleX(1f).scaleY(1f).rotation(0f)
                    .setDuration(150)
                    .setInterpolator(android.view.animation.OvershootInterpolator(1.5f))
                    .start()
            }
            .start()
        receiveAnimationPanel.alpha = 0f
        receiveAnimationPanel.translationY = 10f
        receiveAnimationPanel.animate().alpha(1f).translationY(0f).setDuration(220).start()
    }

    private fun showImmersiveReceiveAnimation(fileName: String, message: String) {
        mainHandler.post {
            receiveOverlayDismiss?.let(mainHandler::removeCallbacks)
            receiveOverlayDialog?.dismiss()

            val density = resources.displayMetrics.density
            fun dp(value: Int) = (value * density).toInt()
            val extension = fileName.substringAfterLast('.', "FILE").uppercase().take(8)
            val accent = fileTypeColor(fileName)
            val root = android.widget.FrameLayout(this).apply {
                setBackgroundColor(android.graphics.Color.argb(224, 7, 14, 29))
                isClickable = true
            }
            val card = android.widget.LinearLayout(this).apply {
                orientation = android.widget.LinearLayout.VERTICAL
                gravity = android.view.Gravity.CENTER
                setPadding(dp(28), dp(30), dp(28), dp(26))
                background = android.graphics.drawable.GradientDrawable().apply {
                    setColor(themeColor(R.color.screen_background))
                    cornerRadius = dp(28).toFloat()
                    setStroke(dp(1), android.graphics.Color.argb(190, android.graphics.Color.red(accent), android.graphics.Color.green(accent), android.graphics.Color.blue(accent)))
                }
                elevation = dp(24).toFloat()
            }
            val eyebrow = TextView(this).apply {
                text = "AIRLING · FILE RECEIVED"
                textSize = 10f
                letterSpacing = .16f
                setTextColor(themeColor(R.color.accent))
                gravity = android.view.Gravity.CENTER
            }
            val document = android.widget.LinearLayout(this).apply {
                orientation = android.widget.LinearLayout.VERTICAL
                gravity = android.view.Gravity.CENTER
                setPadding(dp(18), dp(16), dp(18), dp(16))
                background = android.graphics.drawable.GradientDrawable().apply {
                    setColor(themeColor(R.color.surface))
                    cornerRadius = dp(22).toFloat()
                    setStroke(dp(2), accent)
                }
                elevation = dp(14).toFloat()
            }
            val vectorDocument = object : View(this) {
                private val paper = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                    color = android.graphics.Color.rgb(248, 250, 255)
                    style = android.graphics.Paint.Style.FILL
                }
                private val outline = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                    color = accent
                    style = android.graphics.Paint.Style.STROKE
                    strokeWidth = 4.5f
                    strokeJoin = android.graphics.Paint.Join.ROUND
                }
                private val foldPaint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                    color = android.graphics.Color.argb(
                        48,
                        android.graphics.Color.red(accent),
                        android.graphics.Color.green(accent),
                        android.graphics.Color.blue(accent)
                    )
                    style = android.graphics.Paint.Style.FILL
                }
                private val detail = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                    color = accent
                    alpha = 175
                    strokeWidth = 4f
                    strokeCap = android.graphics.Paint.Cap.ROUND
                }
                private val badgePaint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                    color = accent
                    textAlign = android.graphics.Paint.Align.CENTER
                    textSize = 13f
                    typeface = android.graphics.Typeface.create("sans-serif", android.graphics.Typeface.BOLD)
                }

                override fun onDraw(canvas: android.graphics.Canvas) {
                    super.onDraw(canvas)
                    val checkpoint = canvas.save()
                    canvas.scale(width / 180f, height / 160f)
                    val page = android.graphics.Path().apply {
                        moveTo(43f, 10f)
                        lineTo(112f, 10f)
                        lineTo(145f, 43f)
                        lineTo(145f, 149f)
                        quadTo(145f, 155f, 138f, 155f)
                        lineTo(43f, 155f)
                        quadTo(36f, 155f, 36f, 148f)
                        lineTo(36f, 17f)
                        quadTo(36f, 10f, 43f, 10f)
                        close()
                    }
                    canvas.drawPath(page, paper)
                    canvas.drawPath(page, outline)
                    val foldedCorner = android.graphics.Path().apply {
                        moveTo(112f, 11f)
                        lineTo(112f, 39f)
                        quadTo(112f, 44f, 118f, 44f)
                        lineTo(144f, 44f)
                        close()
                    }
                    canvas.drawPath(foldedCorner, foldPaint)
                    canvas.drawLine(112f, 12f, 112f, 38f, outline)
                    canvas.drawLine(113f, 43f, 143f, 43f, outline)
                    canvas.drawLine(58f, 69f, 119f, 69f, detail)
                    canvas.drawLine(58f, 86f, 119f, 86f, detail)
                    canvas.drawLine(58f, 103f, 105f, 103f, detail)
                    val badge = android.graphics.RectF(77f, 119f, 132f, 143f)
                    canvas.drawRoundRect(badge, 7f, 7f, foldPaint)
                    canvas.drawRoundRect(badge, 7f, 7f, outline)
                    canvas.drawText(extension.take(5), badge.centerX(), 136f, badgePaint)
                    canvas.restoreToCount(checkpoint)
                }
            }.apply {
                elevation = dp(8).toFloat()
                contentDescription = "$extension document"
            }
            val format = TextView(this).apply {
                text = extension
                textSize = 10f
                letterSpacing = .12f
                setTextColor(accent)
                gravity = android.view.Gravity.CENTER
                setPadding(dp(8), dp(5), dp(8), dp(5))
                background = android.graphics.drawable.GradientDrawable().apply {
                    setColor(android.graphics.Color.argb(32, android.graphics.Color.red(accent), android.graphics.Color.green(accent), android.graphics.Color.blue(accent)))
                    cornerRadius = dp(7).toFloat()
                    setStroke(dp(1), android.graphics.Color.argb(125, android.graphics.Color.red(accent), android.graphics.Color.green(accent), android.graphics.Color.blue(accent)))
                }
            }
            val line = View(this).apply {
                setBackgroundColor(android.graphics.Color.argb(90, android.graphics.Color.red(accent), android.graphics.Color.green(accent), android.graphics.Color.blue(accent)))
            }
            val title = TextView(this).apply {
                text = fileName
                textSize = 17f
                maxLines = 3
                gravity = android.view.Gravity.CENTER
                setTextColor(themeColor(R.color.text_primary))
                setPadding(0, dp(16), 0, 0)
            }
        val status = TextView(this).apply {
                text = message
                textSize = 14f
                gravity = android.view.Gravity.CENTER
                setTextColor(themeColor(R.color.text_secondary))
                setPadding(0, dp(12), 0, 0)
            }
            document.addView(vectorDocument, android.widget.LinearLayout.LayoutParams(dp(142), dp(126)))
            vectorDocument.scaleX = .72f
            vectorDocument.scaleY = .72f
            vectorDocument.rotation = -8f
            vectorDocument.animate()
                .scaleX(1.08f).scaleY(1.08f).rotation(3f)
                .setDuration(520)
                .setInterpolator(android.view.animation.OvershootInterpolator(1.35f))
                .withEndAction {
                    vectorDocument.animate()
                        .scaleX(1f).scaleY(1f).rotation(0f)
                        .setDuration(220)
                        .setInterpolator(android.view.animation.DecelerateInterpolator())
                        .start()
                }
                .start()
            document.addView(format)
            document.addView(line, android.widget.LinearLayout.LayoutParams(dp(112), dp(1)).apply {
                topMargin = dp(13)
            })
            document.addView(title)
            card.addView(eyebrow)
            card.addView(document, android.widget.LinearLayout.LayoutParams(dp(252), android.view.ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(26)
            })
            card.addView(status)
            val cardParams = android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
                android.view.Gravity.CENTER
            ).apply {
                leftMargin = dp(24)
                rightMargin = dp(24)
            }
            root.addView(card, cardParams)

            val dialog = android.app.Dialog(this).apply {
                setContentView(root)
                setCancelable(false)
                window?.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(android.graphics.Color.TRANSPARENT))
                window?.setLayout(
                    android.view.WindowManager.LayoutParams.MATCH_PARENT,
                    android.view.WindowManager.LayoutParams.MATCH_PARENT
                )
                window?.setDimAmount(0f)
            }
            receiveOverlayDialog = dialog
            dialog.setOnDismissListener {
                if (receiveOverlayDialog === dialog) receiveOverlayDialog = null
            }
            dialog.show()
            dialog.window?.setLayout(
                android.view.WindowManager.LayoutParams.MATCH_PARENT,
                android.view.WindowManager.LayoutParams.MATCH_PARENT
            )
            dialog.window?.let(::applyImmersiveMode)
            card.alpha = 0f
            card.scaleX = .72f
            card.scaleY = .72f
            card.translationY = dp(22).toFloat()
            card.animate()
                .alpha(1f).scaleX(1f).scaleY(1f).translationY(0f)
                .setDuration(620)
                .setInterpolator(android.view.animation.OvershootInterpolator(1.25f))
                .start()
            val dismiss = Runnable {
                if (receiveOverlayDialog === dialog) {
                    card.animate()
                        .alpha(0f).scaleX(.78f).scaleY(.78f).translationY(dp(18).toFloat())
                        .setDuration(240)
                        .withEndAction {
                            if (receiveOverlayDialog === dialog) dialog.dismiss()
                        }
                        .start()
                }
            }
            receiveOverlayDismiss = dismiss
            mainHandler.postDelayed(dismiss, 2350)
        }
    }

    private fun readActivityEntries(): org.json.JSONArray {
        val preferences = getSharedPreferences("airling_activity", Context.MODE_PRIVATE)
        val raw = preferences.getString("entries", "[]") ?: "[]"
        return try {
            org.json.JSONArray(raw)
        } catch (_: Exception) {
            val editor = preferences.edit().putString("entries", "[]")
            if (!preferences.contains("entries_corrupt_backup")) {
                editor.putString("entries_corrupt_backup", raw)
            }
            editor.apply()
            org.json.JSONArray()
        }
    }

    private fun recordActivity(action: String, transfer: AirlingTransfer) {
        val preferences = getSharedPreferences("airling_activity", Context.MODE_PRIVATE)
        val entries = readActivityEntries()
        if (action == "Received from PC") {
            for (index in 0 until entries.length()) {
                if (entries.optJSONObject(index)?.optString("transferId") == transfer.id &&
                    entries.optJSONObject(index)?.optString("action") == action
                ) return
            }
        }
        val entry = JSONObject().apply {
            put("action", action)
            put("fileName", transfer.fileName)
            put("size", transfer.size)
            put("transferId", transfer.id)
            put("occurredAt", System.currentTimeMillis())
        }
        val updated = org.json.JSONArray().put(entry)
        for (index in 0 until minOf(entries.length(), 199)) {
            updated.put(entries.getJSONObject(index))
        }
        preferences.edit().putString("entries", updated.toString()).apply()
    }

    private fun requestAirlingQuickSettingsTile() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val statusBarManager = getSystemService(StatusBarManager::class.java)

            statusBarManager.requestAddTileService(
                ComponentName(this, AirlingQuickSettingsTileService::class.java),
                "Airling",
                Icon.createWithResource(this, R.drawable.ic_airling_tile),
                ContextCompat.getMainExecutor(this)
            ) { result: Int ->
                when (result) {
                    StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED ->
                        showStatus("Airling was added to Quick Settings.")

                    StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED ->
                        showStatus("Airling is already in Quick Settings.")

                    else ->
                        showStatus("The Airling tile was not added. You can add it from Quick Settings Edit.")
                }
            }
        } else {
            AlertDialog.Builder(this)
                .setTitle("Add Airling to Quick Settings")
                .setMessage("Open Android Quick Settings, tap Edit, then drag the Airling tile into your active tiles. Tap it later to start or pause the background connection.")
                .setPositiveButton("Got it", null)
                .show()
        }
    }

    private fun handleNotificationBridgeToggle(enabled: Boolean) {
        val preferences = getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
        if (!enabled) {
            preferences.edit().putBoolean("notification_bridge_enabled", false).apply()
            refreshNotificationBridgeControls()
            return
        }
        if (!hasNotificationListenerAccess()) {
            preferences.edit().putBoolean("notification_bridge_pending_enable", true).apply()
            updatingNotificationBridgeUi = true
            notificationBridgeSwitch.isChecked = false
            updatingNotificationBridgeUi = false
            openNotificationListenerSettings()
            return
        }
        preferences.edit().putBoolean("notification_bridge_enabled", true).apply()
        refreshNotificationBridgeControls()
        if (allowedNotificationPackages().isEmpty()) showNotificationAppPicker()
    }

    private fun openNotificationListenerSettings() {
        try {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        } catch (error: Exception) {
            showStatus("Android could not open Notification Access settings: " + (error.message ?: "unknown error"))
        }
    }

    private fun hasNotificationListenerAccess(): Boolean {
        val enabled = Settings.Secure.getString(contentResolver, "enabled_notification_listeners").orEmpty()
        val expected = ComponentName(this, AirlingNotificationListenerService::class.java)
        return enabled.split(':').any { ComponentName.unflattenFromString(it) == expected }
    }

    private fun allowedNotificationPackages(): Set<String> = getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
        .getStringSet("notification_bridge_allowed_packages", emptySet()).orEmpty().toSet()

    private fun refreshNotificationBridgeControls(processPendingEnable: Boolean = false) {
        if (!::notificationBridgeSwitch.isInitialized) return
        val preferences = getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
        val hasAccess = hasNotificationListenerAccess()
        if (processPendingEnable && preferences.getBoolean("notification_bridge_pending_enable", false)) {
            preferences.edit()
                .putBoolean("notification_bridge_pending_enable", false)
                .putBoolean("notification_bridge_enabled", hasAccess)
                .apply()
            if (hasAccess && allowedNotificationPackages().isEmpty()) {
                mainHandler.post { if (!isFinishing && !isDestroyed) showNotificationAppPicker() }
            }
        }
        if (!hasAccess && preferences.getBoolean("notification_bridge_enabled", false)) {
            preferences.edit().putBoolean("notification_bridge_enabled", false).apply()
        }
        val enabled = hasAccess && preferences.getBoolean("notification_bridge_enabled", false)
        val allowedCount = allowedNotificationPackages().size
        updatingNotificationBridgeUi = true
        notificationBridgeSwitch.isChecked = enabled
        notificationBridgeSwitch.isEnabled = true
        notificationBridgeAppsButton.isEnabled = hasAccess
        updatingNotificationBridgeUi = false
        notificationBridgeStatus.text = when {
            !hasAccess -> "Notification access is off. Enable it in Android Settings to continue."
            !enabled -> "Off · No notifications are shared."
            allowedCount == 0 -> "On, but no apps are allowed yet."
            else -> "On · Sharing notifications from $allowedCount selected apps."
        }
    }

    private fun showNotificationAppPicker() {
        if (!hasNotificationListenerAccess()) {
            openNotificationListenerSettings()
            return
        }
        val launcherIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = packageManager.queryIntentActivities(launcherIntent, PackageManager.MATCH_DEFAULT_ONLY)
            .mapNotNull { info ->
                val packageId = info.activityInfo?.packageName ?: return@mapNotNull null
                if (packageId == packageName) return@mapNotNull null
                val label = info.loadLabel(packageManager)?.toString()?.takeIf { it.isNotBlank() } ?: packageId
                packageId to label
            }
            .distinctBy { it.first }
            .sortedBy { it.second.lowercase() }
        if (apps.isEmpty()) {
            showStatus("No launchable apps were found to add to Notification Bridge.")
            return
        }
        val selected = allowedNotificationPackages().toMutableSet()
        val labels = apps.map { it.second }.toTypedArray()
        val checked = apps.map { it.first in selected }.toBooleanArray()
        AlertDialog.Builder(this)
            .setTitle("Choose apps to share")
            .setMessage("Only notifications from the apps you select will be sent to your paired Windows PC. Notification titles and text may contain private information.")
            .setMultiChoiceItems(labels, checked) { _, index, isChecked ->
                val packageId = apps[index].first
                if (isChecked) selected.add(packageId) else selected.remove(packageId)
            }
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Save") { _, _ ->
                getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
                    .edit().putStringSet("notification_bridge_allowed_packages", selected.toSet()).apply()
                refreshNotificationBridgeControls()
            }
            .show()
    }
    private fun showActivityHistory() {
        val entries = readActivityEntries()
        val historyItems = (0 until entries.length()).mapNotNull { index ->
            val entry = entries.optJSONObject(index) ?: return@mapNotNull null
            entry
        }
        val search = EditText(this).apply {
            hint = "Search files or actions"
            setSingleLine(true)
            imeOptions = EditorInfo.IME_ACTION_SEARCH
            setPadding(14.toDp(), 8.toDp(), 14.toDp(), 8.toDp())
        }
        val filterRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        val list = android.widget.ListView(this)
        val adapter = android.widget.ArrayAdapter(this, android.R.layout.simple_list_item_1, mutableListOf<String>())
        list.adapter = adapter
        val empty = TextView(this).apply {
            text = "No activity matches your search."
            gravity = Gravity.CENTER
            setTextColor(themeColor(R.color.text_secondary))
            textSize = 13f
        }
        list.emptyView = empty
        var selectedFilter = "all"
        val buttons = linkedMapOf<String, Button>()
        fun updateList() {
            val query = search.text?.toString().orEmpty().trim().lowercase()
            val filtered = historyItems.filter { entry ->
                val action = entry.optString("action", "File activity")
                val isSent = action == "Sent to PC"
                val directionMatches = selectedFilter == "all" ||
                    (selectedFilter == "sent" && isSent) ||
                    (selectedFilter == "received" && !isSent)
                directionMatches && (entry.optString("fileName").lowercase().contains(query) || action.lowercase().contains(query))
            }
            adapter.clear()
            adapter.addAll(filtered.map { entry ->
                val action = entry.optString("action", "File activity")
                val time = java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT)
                    .format(java.util.Date(entry.optLong("occurredAt", 0)))
                "$action\n${entry.optString("fileName", "File")} · ${formatBytes(entry.optLong("size", 0))}\n$time"
            })
            adapter.notifyDataSetChanged()
            list.setOnItemClickListener { _, _, position, _ ->
                val entry = filtered[position]
                val time = java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT)
                    .format(java.util.Date(entry.optLong("occurredAt", 0)))
                showFileDetails(
                    entry.optString("fileName", "File"),
                    entry.optLong("size", 0),
                    time,
                    entry.optString("action", "File activity")
                )
            }
        }
        listOf("all" to "All", "received" to "Received", "sent" to "Sent").forEach { (key, label) ->
            val button = Button(this).apply {
                text = label
                isAllCaps = false
                textSize = 11f
                minWidth = 0
                setPadding(dp(6), 0, dp(6), 0)
                backgroundTintList = android.content.res.ColorStateList.valueOf(themeColor(R.color.accent))
                setTextColor(themeColor(R.color.on_accent))
                setOnClickListener {
                    selectedFilter = key
                    buttons.forEach { (filter, control) ->
                        control.isSelected = filter == selectedFilter
                        control.backgroundTintList = android.content.res.ColorStateList.valueOf(
                            themeColor(if (control.isSelected) R.color.accent else R.color.surface_control)
                        )
                        control.setTextColor(themeColor(if (control.isSelected) R.color.on_accent else R.color.text_primary))
                        control.alpha = 1f
                    }
                    updateList()
                }
            }
            buttons[key] = button
            filterRow.addView(button, LinearLayout.LayoutParams(0, 42.toDp(), 1f))
        }
        search.addTextChangedListener(object : android.text.TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = updateList()
            override fun afterTextChanged(s: android.text.Editable?) = Unit
        })
        updateList()
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(14.toDp(), 4.toDp(), 14.toDp(), 4.toDp())
            addView(search, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
            addView(filterRow, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
            addView(list, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("Recent activity · ${historyItems.size}")
            .setView(content)
            .setNegativeButton("Close", null)
            .create()
        dialog.show()
        dialog.window?.setLayout(
            (resources.displayMetrics.widthPixels * .94f).toInt(),
            (resources.displayMetrics.heightPixels * .80f).toInt()
        )
    }

    private fun cleanupExpiredPreviews() {
        val now = System.currentTimeMillis()
        val previewExpiration = now - 7L * 24 * 60 * 60 * 1000
        val partialExpiration = now - 24L * 60 * 60 * 1000
        val previewDirectory = java.io.File(cacheDir, "previews")
        previewDirectory.listFiles()?.forEach { file ->
            if (file.isFile && file.lastModified() < previewExpiration) file.delete()
        }
        // Downloads interrupted by a process kill cannot run their normal finally
        // cleanup. Remove only Airling's own UUID-named staging files after 24 hours.
        cacheDir.listFiles()?.forEach { file ->
            if (file.isFile &&
                file.name.matches(Regex("airling-[0-9a-fA-F-]{36}\\.part")) &&
                file.lastModified() < partialExpiration
            ) {
                file.delete()
            }
        }
    }

    private fun openReceivedTransfer(transfer: AirlingTransfer) {
        val client = transferClient ?: run {
            transferStatus.text = "Reconnect to your PC before opening this file."
            return
        }
        if (!transferBusy.compareAndSet(false, true)) {
            transferStatus.text = "Another transfer is already in progress."
            return
        }
        client.beginDownloadPreparation()
        showIncomingFileBounce(transfer.fileName, "Preparing secure preview…")
        transferStatus.text = "Downloading ${transfer.fileName} for preview…"
        networkExecutor.execute {
            val temporary = java.io.File(cacheDir, "airling-${transfer.id}.part")
            var previewFile: java.io.File? = null
            try {
                val progressSample = TransferRateSample()
                client.download(transfer, temporary) { received, total ->
                    updateTransferProgress(transfer.fileName, "Preparing preview", received, total, progressSample)
                    // UI updates are throttled by updateTransferProgress.
                }
                hideTransferProgress()
                val previewDirectory = java.io.File(cacheDir, "previews")
                if (!previewDirectory.exists() && !previewDirectory.mkdirs()) {
                    throw IllegalStateException("Airling could not prepare its private preview storage.")
                }
                val extension = transfer.fileName.substringAfterLast('.', "")
                    .lowercase().filter { it.isLetterOrDigit() }.take(10)
                val previewName = if (extension.isNotEmpty()) "${transfer.id}.$extension" else transfer.id
                val destinationFile = java.io.File(previewDirectory, previewName)
                previewFile = destinationFile
                temporary.copyTo(destinationFile, overwrite = true)
                temporary.delete()
                val contentUri = FileProvider.getUriForFile(
                    this,
                    "${applicationContext.packageName}.fileprovider",
                    destinationFile
                )
                val mimeType = MimeTypeMap.getSingleton()
                    .getMimeTypeFromExtension(extension) ?: "application/octet-stream"
                runOnUiThread {
                    val intent = Intent(Intent.ACTION_VIEW).apply {
                        setDataAndType(contentUri, mimeType)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    try {
                        startActivity(intent)
                        recordActivity("Opened from PC", transfer)
                        transferStatus.text = "Opened ${transfer.fileName}. A private preview copy is kept temporarily by Airling."
                        showIncomingFileBounce(transfer.fileName, "Ready to view ✓")
                    } catch (_: ActivityNotFoundException) {
                        destinationFile.delete()
                        transferStatus.text = "No app can open this file type. Use Save to this phone to choose another app or location."
                        showIncomingFileBounce(transfer.fileName, "Ready to save")
                    }
                }
            } catch (error: Exception) {
                temporary.delete()
                previewFile?.delete()
                hideTransferProgress()
                runOnUiThread {
                    transferStatus.text = if (client.consumeCancellation()) "Transfer cancelled. The incomplete preview was removed." else error.message ?: "Could not open the received file."
                    showIncomingFileBounce(transfer.fileName, "Preview unavailable")
                }
            } finally {
                finishTransfer()
            }
        }
    }
    private fun saveDownloadedFile(uri: Uri, transfer: AirlingTransfer) {
        val client = transferClient ?: return
        if (!transferBusy.compareAndSet(false, true)) {
            transferStatus.text = "Another transfer is already in progress."
            return
        }
        client.beginDownloadPreparation()
        showIncomingFileBounce(transfer.fileName, "Starting secure download…")
        transferStatus.text = "Downloading ${transfer.fileName}…"
        networkExecutor.execute {
            val temporary = java.io.File(cacheDir, "airling-${transfer.id}.part")
            try {
                val progressSample = TransferRateSample()
                client.download(transfer, temporary) { received, total ->
                    updateTransferProgress(transfer.fileName, "Receiving", received, total, progressSample)
                    // UI updates are throttled by updateTransferProgress.
                }
                hideTransferProgress()
                contentResolver.openOutputStream(uri, "w")?.use { output ->
                    temporary.inputStream().use { input -> input.copyTo(output) }
                } ?: throw IllegalStateException("Could not write to the selected destination.")
                val previewBitmap = createReceivePreview(temporary)
                temporary.delete()
                runOnUiThread {
                    recordActivity("Saved to phone", transfer)
                    showIncomingFileBounce(transfer.fileName, "Received and verified ✓", previewBitmap = previewBitmap)
                    transferStatus.text = "Saved and verified ${transfer.fileName}."
                }
            } catch (error: Exception) {
                temporary.delete()
                hideTransferProgress()
                runOnUiThread { transferStatus.text = if (client.consumeCancellation()) "Transfer cancelled. The incomplete download was removed." else error.message ?: "Download failed." }
            } finally {
                finishTransfer()
            }
        }
    }

    private fun finishTransfer() {
        transferBusy.set(false)
        if (transferRefreshPending.compareAndSet(true, false)) {
            mainHandler.post {
                if (transferClient != null) refreshTransfers()
            }
        }
    }

    private fun selectedFileName(uri: Uri): String {
        return try {
            val cursor = contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME),
                null,
                null,
                null
            ) ?: return "Selected file"

            cursor.use { result ->
                val index = result.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (result.moveToFirst() && index >= 0) {
                    result.getString(index)?.takeIf(String::isNotBlank) ?: "Selected file"
                } else {
                    "Selected file"
                }
            }
        } catch (_: Exception) {
            "Selected file"
        }
    }

    private fun showEdgeTransferCategories() {
        val categories = arrayOf("Documents", "Images", "Videos", "Audio", "Any file")
        val mimeTypes = arrayOf(
            arrayOf("application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "text/*"),
            arrayOf("image/*"),
            arrayOf("video/*"),
            arrayOf("audio/*"),
            arrayOf("*/*")
        )
        AlertDialog.Builder(this)
            .setTitle("Edge Transfer · Choose a category")
            .setItems(categories) { _, which -> edgeTransferPicker.launch(mimeTypes[which]) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun showEdgeTransferDrag(uri: Uri) {
        val fileName = selectedFileName(uri)
        val extension = fileName.substringAfterLast('.', "FILE").uppercase().take(5)
        val accent = when (extension.lowercase()) {
            "pdf" -> Color.rgb(218, 61, 70)
            "xls", "xlsx", "csv" -> Color.rgb(31, 139, 91)
            "jpg", "jpeg", "png", "webp" -> Color.rgb(67, 139, 215)
            else -> Color.rgb(29, 157, 151)
        }
        val root = FrameLayout(this).apply {
            background = android.graphics.drawable.GradientDrawable(
                android.graphics.drawable.GradientDrawable.Orientation.TL_BR,
                intArrayOf(themeColor(R.color.surface), themeColor(R.color.screen_background), themeColor(R.color.screen_background))
            )
            isFocusableInTouchMode = true
        }
        val ambientBackdrop = object : View(this) {
            private val gridPaint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.argb(17, 95, 224, 222)
                strokeWidth = dp(1).toFloat()
            }
            private val glowPaint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
            private val railPaint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                style = android.graphics.Paint.Style.STROKE
                strokeWidth = dp(2).toFloat()
                strokeCap = android.graphics.Paint.Cap.ROUND
            }
            override fun onDraw(canvas: android.graphics.Canvas) {
                super.onDraw(canvas)
                val w = width.toFloat()
                val h = height.toFloat()
                val step = dp(28).toFloat()
                var x = 0f
                while (x <= w) {
                    canvas.drawLine(x, 0f, x, h, gridPaint)
                    x += step
                }
                var y = 0f
                while (y <= h) {
                    canvas.drawLine(0f, y, w, y, gridPaint)
                    y += step
                }
                val accentColor = themeColor(R.color.accent)
                glowPaint.shader = android.graphics.RadialGradient(
                    w * .5f, h * .48f, w * .72f,
                    intArrayOf(Color.argb(38, Color.red(accentColor), Color.green(accentColor), Color.blue(accentColor)),
                        Color.argb(0, Color.red(accentColor), Color.green(accentColor), Color.blue(accentColor))),
                    null, android.graphics.Shader.TileMode.CLAMP
                )
                canvas.drawRect(0f, 0f, w, h, glowPaint)
                glowPaint.shader = null
                val railTop = h * .16f
                val railBottom = h * .84f
                listOf(dp(13).toFloat(), w - dp(13).toFloat()).forEach { railX ->
                    railPaint.color = Color.argb(90, Color.red(accentColor), Color.green(accentColor), Color.blue(accentColor))
                    canvas.drawLine(railX, railTop, railX, railBottom, railPaint)
                    val inward = if (railX < w / 2f) 1f else -1f
                    railPaint.color = Color.argb(150, Color.red(accentColor), Color.green(accentColor), Color.blue(accentColor))
                    canvas.drawLine(railX, h * .5f - dp(17), railX + inward * dp(22), h * .5f - dp(17), railPaint)
                    canvas.drawLine(railX, h * .5f + dp(17), railX + inward * dp(22), h * .5f + dp(17), railPaint)
                    for (index in 0..5) {
                        val tickY = h * (.24f + index * .105f)
                        railPaint.strokeWidth = dp(1).toFloat()
                        railPaint.color = Color.argb(75, Color.red(accentColor), Color.green(accentColor), Color.blue(accentColor))
                        canvas.drawLine(railX, tickY, railX + inward * dp(7), tickY, railPaint)
                    }
                }
            }
        }.apply { isClickable = false; importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
        root.addView(ambientBackdrop, FrameLayout.LayoutParams(-1, -1))
        val instruction = TextView(this).apply {
            text = "EDGE TRANSFER"
            textSize = 11f
            letterSpacing = .2f
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setTextColor(themeColor(R.color.accent))
        }
        val subtitle = TextView(this).apply {
            text = "Drag the file to the glowing edge to send it to your PC"
            textSize = 14f
            gravity = Gravity.CENTER
            setTextColor(themeColor(R.color.text_secondary))
            setPadding(dp(28), dp(8), dp(28), dp(8))
        }
        val halo = object : View(this) {
            var active = false
            var activeSide = "right"
            var progress = 0f
            var focusY = 0.5f
            private val glassFill = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                style = android.graphics.Paint.Style.FILL
            }
            private val glassStroke = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                style = android.graphics.Paint.Style.STROKE
                strokeWidth = dp(1).toFloat()
            }
            private val lensFill = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                style = android.graphics.Paint.Style.FILL
            }
            private val lensStroke = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                style = android.graphics.Paint.Style.STROKE
                strokeWidth = dp(2).toFloat()
            }
            private val glow = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                style = android.graphics.Paint.Style.STROKE
                strokeCap = android.graphics.Paint.Cap.ROUND
                strokeJoin = android.graphics.Paint.Join.ROUND
            }
            override fun onDraw(canvas: android.graphics.Canvas) {
                super.onDraw(canvas)
                val w = width.toFloat()
                val h = height.toFloat()
                if (w <= 0f || h <= 0f) return
                val accentColor = themeColor(R.color.accent)
                val red = Color.red(accentColor)
                val green = Color.green(accentColor)
                val blue = Color.blue(accentColor)
                val top = h * .22f
                val bottom = h * .78f
                val phase = (android.os.SystemClock.elapsedRealtime() % 1100L) / 1100f
                listOf("left", "right").forEach { side ->
                    val selected = active && side == activeSide
                    val inward = if (side == "left") 1f else -1f
                    val edgeX = if (side == "left") dp(12).toFloat() else w - dp(12).toFloat()
                    val glassWidth = dp(if (selected) 42 else 30).toFloat()
                    val glassRect = if (side == "left") {
                        android.graphics.RectF(edgeX, h * .19f, edgeX + glassWidth, h * .81f)
                    } else {
                        android.graphics.RectF(edgeX - glassWidth, h * .19f, edgeX, h * .81f)
                    }
                    val glassAlpha = if (selected) (22 + progress * 38).toInt() else 12
                    glassFill.shader = android.graphics.LinearGradient(
                        glassRect.left, glassRect.top, glassRect.right, glassRect.bottom,
                        intArrayOf(
                            Color.argb(glassAlpha + 10, 255, 255, 255),
                            Color.argb(glassAlpha, red, green, blue),
                            Color.argb(5, 255, 255, 255)
                        ),
                        null,
                        android.graphics.Shader.TileMode.CLAMP
                    )
                    canvas.drawRoundRect(glassRect, dp(18).toFloat(), dp(18).toFloat(), glassFill)
                    glassFill.shader = null
                    glassStroke.color = Color.argb(if (selected) 150 else 58, 235, 250, 255)
                    glassStroke.setShadowLayer(dp(if (selected) 15 else 5).toFloat(), 0f, 0f,
                        Color.argb(if (selected) 115 else 30, red, green, blue))
                    canvas.drawRoundRect(glassRect, dp(18).toFloat(), dp(18).toFloat(), glassStroke)
                    glassStroke.clearShadowLayer()
                    val highlightX = if (side == "left") glassRect.left + dp(5) else glassRect.right - dp(5)
                    glassStroke.strokeWidth = dp(if (selected) 2 else 1).toFloat()
                    glassStroke.color = Color.argb(if (selected) 125 else 42, 255, 255, 255)
                    canvas.drawLine(highlightX, glassRect.top + dp(20), highlightX,
                        glassRect.bottom - dp(20), glassStroke)
                    if (selected) {
                        val lensX = edgeX + inward * dp(19)
                        val lensY = (h * focusY).coerceIn(glassRect.top + dp(30), glassRect.bottom - dp(30))
                        val lensRadius = (dp(27) + progress * dp(20)).toFloat()
                        lensFill.shader = android.graphics.RadialGradient(
                            lensX - lensRadius * .28f, lensY - lensRadius * .32f, lensRadius * 1.35f,
                            intArrayOf(
                                Color.argb(105, 255, 255, 255),
                                Color.argb(48, red, green, blue),
                                Color.argb(0, red, green, blue)
                            ),
                            floatArrayOf(0f, .58f, 1f),
                            android.graphics.Shader.TileMode.CLAMP
                        )
                        canvas.drawCircle(lensX, lensY, lensRadius, lensFill)
                        lensFill.shader = null
                        lensStroke.color = Color.argb(165, 226, 252, 255)
                        lensStroke.setShadowLayer(dp(13).toFloat(), 0f, 0f, Color.argb(150, red, green, blue))
                        canvas.drawCircle(lensX, lensY, lensRadius, lensStroke)
                        lensStroke.clearShadowLayer()
                        lensStroke.color = Color.argb(115, 255, 255, 255)
                        canvas.drawArc(
                            android.graphics.RectF(lensX - lensRadius * .72f, lensY - lensRadius * .72f,
                                lensX + lensRadius * .72f, lensY + lensRadius * .72f),
                            205f, 105f, false, lensStroke
                        )
                    }
                    val edgePath = android.graphics.Path().apply {
                        moveTo(edgeX, h * .34f)
                        cubicTo(edgeX + inward * dp(68), h * .37f,
                            edgeX + inward * dp(68), h * .63f, edgeX, h * .66f)
                    }
                    glow.color = Color.argb(
                        if (selected) (150 + progress * 90).toInt().coerceIn(0, 240) else 42,
                        red, green, blue
                    )
                    glow.strokeWidth = dp(if (selected) 3 else 1).toFloat()
                    glow.setShadowLayer(dp(if (selected) 22 else 7).toFloat(), 0f, 0f,
                        Color.argb(if (selected) 190 else 45, red, green, blue))
                    glow.pathEffect = android.graphics.DashPathEffect(
                        floatArrayOf(dp(if (selected) 4 else 2).toFloat(), dp(if (selected) 10 else 14).toFloat()),
                        if (selected) -phase * dp(48) else 0f
                    )
                    canvas.drawPath(edgePath, glow)

                    val railPath = android.graphics.Path().apply {
                        moveTo(edgeX, top)
                        lineTo(edgeX, bottom)
                    }
                    glow.pathEffect = android.graphics.DashPathEffect(
                        floatArrayOf(dp(2).toFloat(), dp(9).toFloat()), if (selected) -phase * dp(36) else 0f
                    )
                    glow.strokeWidth = dp(if (selected) 2 else 1).toFloat()
                    glow.color = Color.argb(if (selected) 190 else 48, red, green, blue)
                    canvas.drawPath(railPath, glow)
                    glow.pathEffect = null

                    val bracket = dp(if (selected) 28 else 17).toFloat()
                    glow.strokeWidth = dp(if (selected) 3 else 1).toFloat()
                    glow.color = Color.argb(if (selected) 220 else 65, red, green, blue)
                    canvas.drawLine(edgeX, top, edgeX + inward * bracket, top, glow)
                    canvas.drawLine(edgeX, bottom, edgeX + inward * bracket, bottom, glow)

                    if (selected) {
                        val measure = android.graphics.PathMeasure(edgePath, false)
                        val length = measure.length
                        val segmentLength = length * .24f
                        val segmentStart = (length - segmentLength) * phase
                        val energySegment = android.graphics.Path()
                        measure.getSegment(segmentStart, segmentStart + segmentLength, energySegment, true)
                        glow.pathEffect = null
                        glow.strokeWidth = dp(5).toFloat()
                        glow.color = Color.argb(235, red, green, blue)
                        glow.setShadowLayer(dp(26).toFloat(), 0f, 0f, Color.argb(220, red, green, blue))
                        canvas.drawPath(energySegment, glow)
                    }
                    glow.clearShadowLayer()
                }
            }
        }.apply { setLayerType(View.LAYER_TYPE_SOFTWARE, null) }
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(25), dp(22), dp(25), dp(22))
            background = android.graphics.drawable.GradientDrawable(
                android.graphics.drawable.GradientDrawable.Orientation.TL_BR,
                intArrayOf(themeColor(R.color.surface_alt), themeColor(R.color.surface))
            ).apply {
                cornerRadius = dp(28).toFloat()
                setStroke(dp(1), Color.argb(135, Color.red(themeColor(R.color.accent)),
                    Color.green(themeColor(R.color.accent)), Color.blue(themeColor(R.color.accent))))
            }
            elevation = dp(18).toFloat()
        }
        val document = object : View(this) {
            private val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
            override fun onDraw(canvas: android.graphics.Canvas) {
                super.onDraw(canvas)
                val w = width.toFloat()
                val h = height.toFloat()
                val page = android.graphics.RectF(w * .18f, h * .04f, w * .82f, h * .96f)
                paint.style = android.graphics.Paint.Style.FILL
                paint.color = Color.WHITE
                paint.setShadowLayer(dp(10).toFloat(), 0f, dp(5).toFloat(), Color.argb(45, 31, 61, 84))
                canvas.drawRoundRect(page, dp(11).toFloat(), dp(11).toFloat(), paint)
                paint.clearShadowLayer()
                paint.color = Color.argb(255, Color.red(accent), Color.green(accent), Color.blue(accent))
                val fold = android.graphics.Path().apply {
                    moveTo(page.right - dp(22), page.top)
                    lineTo(page.right, page.top + dp(22))
                    lineTo(page.right - dp(22), page.top + dp(22))
                    close()
                }
                canvas.drawPath(fold, paint)
                paint.color = Color.argb(24, Color.red(accent), Color.green(accent), Color.blue(accent))
                canvas.drawRoundRect(page.left + dp(9), page.top + dp(37), page.right - dp(9), page.bottom - dp(12), dp(6).toFloat(), dp(6).toFloat(), paint)
                paint.color = accent
                paint.textAlign = android.graphics.Paint.Align.CENTER
                paint.typeface = android.graphics.Typeface.create("sans-serif-black", android.graphics.Typeface.BOLD)
                paint.textSize = dp(13).toFloat()
                canvas.drawText(extension, page.centerX(), page.top + dp(29), paint)
                paint.color = Color.argb(90, 60, 84, 103)
                paint.strokeWidth = dp(2).toFloat()
                val lineLeft = page.left + dp(17)
                val lineRight = page.right - dp(17)
                canvas.drawLine(lineLeft, page.top + dp(53), lineRight, page.top + dp(53), paint)
                canvas.drawLine(lineLeft, page.top + dp(63), lineRight - dp(10), page.top + dp(63), paint)
                canvas.drawLine(lineLeft, page.top + dp(73), lineRight - dp(18), page.top + dp(73), paint)
            }
        }
        val name = TextView(this).apply {
            text = fileName
            textSize = 15f
            maxLines = 2
            gravity = Gravity.CENTER
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setTextColor(themeColor(R.color.text_primary))
            setPadding(0, dp(13), 0, dp(5))
        }
        val meta = TextView(this).apply {
            text = "Drag to either edge"
            textSize = 11f
            gravity = Gravity.CENTER
            setTextColor(themeColor(R.color.text_secondary))
        }
        card.addView(document, LinearLayout.LayoutParams(dp(112), dp(126)))
        card.addView(name, LinearLayout.LayoutParams(dp(244), -2))
        card.addView(meta)
        root.addView(halo, FrameLayout.LayoutParams(-1, -1))
        root.addView(instruction, FrameLayout.LayoutParams(-1, -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
            topMargin = dp(70)
        })
        root.addView(subtitle, FrameLayout.LayoutParams(-1, -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
            topMargin = dp(104)
        })
        val cardParams = FrameLayout.LayoutParams(-2, -2, Gravity.CENTER)
        root.addView(card, cardParams)
        val dialog = android.app.Dialog(this)
        dialog.setContentView(root)
        dialog.setCancelable(true)
        dialog.window?.apply {
            setBackgroundDrawableResource(android.R.color.transparent)
            setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
            addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            applyImmersiveMode(this)
        }
        var downRawX = 0f
        var startX = 0f
        var sending = false
        var lastAuraUpdateAt = 0L
        var lastAuraProgress = 0f
        var lastAuraY = 0.5f
        var lastAuraSide = "right"
        fun queueAuraUpdate(phase: String, y: Float, progress: Float, side: String = lastAuraSide) {
            val client = transferClient ?: return
            networkExecutor.execute {
                runCatching { client.notifyEdgeTransferUpdate(fileName, y, progress, phase, side) }
            }
        }
        card.setOnTouchListener { view, event ->
            when (event.actionMasked) {
                android.view.MotionEvent.ACTION_DOWN -> {
                    downRawX = event.rawX
                    startX = view.x
                    view.animate().scaleX(1.035f).scaleY(1.035f).setDuration(100).start()
                    true
                }
                android.view.MotionEvent.ACTION_MOVE -> {
                    val delta = event.rawX - downRawX
                    view.x = (startX + delta).coerceIn(0f, (root.width - view.width).toFloat())
                    val edgeDistance = dp(300).toFloat().coerceAtLeast(1f)
                    val centerX = view.x + view.width / 2f
                    val side = if (centerX < root.width / 2f) "left" else "right"
                    val progress = if (side == "left") {
                        ((edgeDistance - view.x) / edgeDistance).coerceIn(0f, 1f)
                    } else {
                        ((view.x + view.width - (root.width - edgeDistance)) / edgeDistance).coerceIn(0f, 1f)
                    }
                    lastAuraSide = side
                    val nearEdge = progress > 0.58f
                    halo.activeSide = side
                    halo.progress = progress
                    if (halo.active != nearEdge) {
                        halo.active = nearEdge
                        halo.animate().alpha(if (nearEdge) 1f else .62f).setDuration(90).start()
                    }
                    halo.invalidate()
                    val y = ((view.y + view.height / 2f) / root.height.coerceAtLeast(1)).coerceIn(0f, 1f)
                    halo.focusY = y
                    halo.invalidate()
                    lastAuraY = y
                    val wasNearEdge = lastAuraProgress > 0.02f
                    lastAuraProgress = progress
                    val now = android.os.SystemClock.elapsedRealtime()
                    if ((progress > 0.02f || wasNearEdge) && now - lastAuraUpdateAt >= 33L) {
                        lastAuraUpdateAt = now
                        queueAuraUpdate(if (progress > 0.02f) "drag" else "cancel", y, progress, side)
                    }
                    meta.text = if (nearEdge) "Release to send to your PC" else "Drag to either edge";
                    true
                }
                android.view.MotionEvent.ACTION_UP -> {
                    val crossedLeft = view.x <= dp(42)
                    val crossedRight = view.x + view.width >= root.width - dp(42)
                    val crossed = crossedLeft || crossedRight
                    lastAuraSide = if (crossedLeft) "left" else "right"
                    if (crossed && !sending) {
                        sending = true
                        halo.animate().alpha(1f).setDuration(100).start()
                        queueAuraUpdate("drop", lastAuraY, 1f, lastAuraSide)
                        val exitDistance = if (crossedLeft) -view.x - view.width.toFloat()
                            else root.width - view.x
                        view.animate().translationX(exitDistance)
                            .alpha(0f).scaleX(.72f).scaleY(.72f).setDuration(180).withEndAction {
                                dialog.dismiss()
                                uploadSelectedFile(uri, edgeTransfer = true)
                            }.start()
                    } else {
                        queueAuraUpdate("cancel", lastAuraY, 0f)
                        view.animate().x(startX).scaleX(1f).scaleY(1f).setDuration(240)
                            .setInterpolator(android.view.animation.OvershootInterpolator(1.08f)).start()
                        halo.active = false
                        halo.progress = 0f
                        halo.invalidate()
                        }
                    true
                }
                android.view.MotionEvent.ACTION_CANCEL -> {
                    queueAuraUpdate("cancel", lastAuraY, 0f)
                    view.animate().x(startX).scaleX(1f).scaleY(1f).setDuration(170).start()
                    halo.active = false
                    halo.progress = 0f
                    halo.invalidate()
                    true
                }
                else -> true
            }
        }
        dialog.show()
        dialog.window?.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
    }

    private fun showGestureSendDialog(uri: Uri) {
        val fileName = selectedFileName(uri)
        val accent = when (fileName.substringAfterLast('.', "").lowercase()) {
            "pdf" -> Color.rgb(226, 35, 26)
            "xls", "xlsx", "csv" -> Color.rgb(33, 115, 70)
            "doc", "docx", "odt", "rtf" -> Color.rgb(24, 90, 189)
            "ppt", "pptx" -> Color.rgb(210, 71, 38)
            else -> themeColor(R.color.accent)
        }
        stopGestureCamera()
        gestureStarted = true
        gestureCaptured = false
        gestureSending = false
        gestureArmedAt = 0L
        gestureFistStartedAt = 0L
        gestureDepthStartedAt = 0L
        gestureBaselinePalm = 0f

        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, 0)
            setBackgroundColor(themeColor(R.color.screen_background))
        }
        val heading = TextView(this).apply {
            text = "AIRLING · AIR GRAB"
            textSize = 11f
            letterSpacing = .18f
            setTextColor(themeColor(R.color.accent))
            gravity = Gravity.CENTER
        }
        val fileLabel = TextView(this).apply {
            text = fileName
            textSize = 18f
            maxLines = 2
            gravity = Gravity.CENTER
            setTextColor(themeColor(R.color.text_primary))
            setPadding(0, dp(10), 0, dp(12))
        }
        val status = TextView(this).apply {
            textSize = 16f
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setTextColor(themeColor(R.color.text_primary))
            setPadding(dp(16), dp(16), dp(16), dp(14))
            background = android.graphics.drawable.GradientDrawable().apply {
                setColor(themeColor(R.color.surface_control))
                cornerRadius = dp(14).toFloat()
                setStroke(dp(1), themeColor(R.color.accent))
            }
            elevation = dp(3).toFloat()
            visibility = View.GONE
            isClickable = true
            isFocusable = true
            setOnClickListener {
                val current = text?.toString().orEmpty()
                text = when {
                    current.contains("open hand", ignoreCase = true) || current.contains("close your fist", ignoreCase = true) -> "Hold your open hand in view, close your fist to grab, then pull your fist away to send."
                    current.contains("captured", ignoreCase = true) || current.contains("moving away", ignoreCase = true) -> "Keep your fist closed. Moving it away pulls the file out; holding still will not send."
                    current.contains("sending", ignoreCase = true) -> "Airling is securely transferring the selected file to your paired Windows PC."
                    else -> "Tap for gesture help. Open hand: prepare · closed fist: grab · pull away: send."
                }
            }
        }
        gestureStatusLabel = status
        val progress = View(this).apply {
            background = android.graphics.drawable.GradientDrawable().apply {
                setColor(accent)
                cornerRadius = dp(4).toFloat()
            }
            scaleX = 0f
            pivotX = 0f
        }
        gestureProgressView = progress
        val progressTrack = FrameLayout(this).apply {
            setBackgroundColor(themeColor(R.color.surface_control))
            addView(progress, FrameLayout.LayoutParams(-1, dp(5)))
        }
        val cancel = Button(this).apply {
            text = "Cancelar archivo"
            isAllCaps = false
            setTextColor(themeColor(R.color.text_primary))
            backgroundTintList = android.content.res.ColorStateList.valueOf(themeColor(R.color.surface_control))
            setOnClickListener {
                pendingUploadUri = null
                gestureStarted = false
                stopGestureCamera()
                gestureDialog?.dismiss()
                gestureDialog = null
                transferStatus.text = "No file attached. Choose Examinar / Adjuntar archivo when ready."
            }
        }
        val gestureContent = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(22), dp(18), dp(22), dp(18))
            addView(heading, LinearLayout.LayoutParams(-1, -2))
            addView(fileLabel, LinearLayout.LayoutParams(-1, -2))
            val selectedPreview = createTransferPreview(uri, fileName).apply {
                elevation = dp(12).toFloat()
                pivotX = dp(95).toFloat()
                pivotY = dp(87).toFloat()
            }
            gestureFileBadge = selectedPreview
            addView(selectedPreview, LinearLayout.LayoutParams(
                dp(220), dp(190)
            ).apply {
                topMargin = dp(16)
                bottomMargin = dp(18)
                gravity = Gravity.CENTER_HORIZONTAL
            })
            addView(status, LinearLayout.LayoutParams(-1, -2))
            addView(progressTrack, LinearLayout.LayoutParams(-1, dp(5)).apply { bottomMargin = dp(16) })
            addView(cancel, LinearLayout.LayoutParams(-1, dp(50)))
        }
        panel.addView(gestureContent, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
        ))

        panel.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        panel.background = android.graphics.drawable.GradientDrawable(
            android.graphics.drawable.GradientDrawable.Orientation.TL_BR,
            intArrayOf(themeColor(R.color.screen_background), themeColor(R.color.surface), themeColor(R.color.screen_background))
        )
        val dialog = android.app.Dialog(this, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
        dialog.setContentView(panel)
        dialog.setCancelable(false)
        dialog.window?.apply {
            setBackgroundDrawableResource(android.R.color.transparent)
            setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
            addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            addFlags(WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN)
            addFlags(WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
            decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            )
            applyImmersiveMode(this)
        }
        dialog.setOnDismissListener {
            if (gestureDialog === dialog) {
                gestureDialog = null
                gestureStatusLabel = null
                gestureProgressView = null
                gestureFileBadge = null
                gesturePreviewAnimator?.cancel()
                gesturePreviewAnimator = null
            }
        }
        gestureDialog = dialog
        dialog.show()
        val previewAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 1250L
            repeatMode = ValueAnimator.REVERSE
            repeatCount = ValueAnimator.INFINITE
            addUpdateListener { animator ->
                val phase = animator.animatedValue as Float
                val preview = gestureFileBadge ?: return@addUpdateListener
                preview.translationY = -dp(7).toFloat() * phase
                preview.scaleX = 1f + .018f * phase
                preview.scaleY = 1f + .018f * phase
                preview.alpha = .94f + .06f * phase
            }
        }
        gesturePreviewAnimator = previewAnimator
        previewAnimator.start()
        dialog.window?.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
        panel.alpha = 0f
        panel.scaleX = .88f
        panel.scaleY = .88f
        panel.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(380).start()
        startGestureCamera()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun themeColor(colorId: Int): Int = resources.getColor(colorId, theme)

    private fun showGestureInstruction(message: String) {
        mainHandler.post {
            val label = gestureStatusLabel ?: return@post
            label.text = message
            if (label.visibility != View.VISIBLE) {
                label.alpha = 0f
                label.visibility = View.VISIBLE
                label.animate().alpha(1f).setDuration(180).start()
            }
        }
    }

    private fun hideGestureInstruction() {
        mainHandler.post {
            gestureStatusLabel?.let { label ->
                label.animate().cancel()
                label.visibility = View.GONE
            }
        }
    }

    private fun startGestureCamera() {
        if (!gestureStarted || pendingUploadUri == null) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            showGestureInstruction("Camera permission is required for gesture sending.")
            cameraPermission.launch(Manifest.permission.CAMERA)
            return
        }
        hideGestureInstruction()
        gestureExecutor.execute {
            try {
                val model = java.io.File(cacheDir, "airling-hand-landmarker.task")
                if (!model.exists() || model.length() < 1_000_000L) {
                    val temporaryModel = java.io.File(cacheDir, "airling-hand-landmarker.download")
                    val connection = URL("https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task")
                        .openConnection() as HttpsURLConnection
                    try {
                        connection.connectTimeout = 15000
                        connection.readTimeout = 30000
                        connection.inputStream.use { input ->
                            temporaryModel.outputStream().use { output -> input.copyTo(output) }
                        }
                        if (temporaryModel.length() < 1_000_000L) throw IllegalStateException("Hand tracking model download was incomplete.")
                        if (model.exists()) model.delete()
                        if (!temporaryModel.renameTo(model)) throw IllegalStateException("Could not cache the hand tracking model.")
                    } finally {
                        connection.disconnect()
                    }
                }
                if (model.length() < 1_000_000L) throw IllegalStateException("Hand tracking model download was incomplete.")
                gestureLandmarker?.close()
                val options = HandLandmarker.HandLandmarkerOptions.builder()
                    .setBaseOptions(BaseOptions.builder().setModelAssetPath(model.absolutePath).build())
                    .setRunningMode(RunningMode.LIVE_STREAM)
                    .setNumHands(1)
                    .setResultListener { result, inputImage ->
                        try { onGestureLandmarks(result) } finally { inputImage.close() }
                    }
                    .setErrorListener { error ->
                        mainHandler.postDelayed({ showGestureInstruction("Hand tracking error: " + (error.message ?: "try again")) }, 0L)
                    }
                    .build()
                gestureLandmarker = HandLandmarker.createFromOptions(this, options)
                mainHandler.post {
                    if (gestureStarted && gestureDialog?.isShowing == true) bindGestureCamera()
                }
            } catch (error: Exception) {
                mainHandler.post {
                    showGestureInstruction("Could not start gesture camera: " + (error.message ?: "unknown error"))
                }
            }
        }
    }

    private fun bindGestureCamera() {
        val providerFuture = ProcessCameraProvider.getInstance(this)
        providerFuture.addListener({
            try {
                val provider = providerFuture.get()
                val analysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                analysis.setAnalyzer(gestureExecutor) { imageProxy ->
                    try {
                        val sourceBitmap = imageProxy.toBitmap()
                        val rotation = imageProxy.imageInfo.rotationDegrees
                        val bitmap = if (rotation != 0) {
                            android.graphics.Bitmap.createBitmap(
                                sourceBitmap, 0, 0, sourceBitmap.width, sourceBitmap.height,
                                android.graphics.Matrix().apply { postRotate(rotation.toFloat()) }, true
                            )
                        } else sourceBitmap
                        val mpImage = BitmapImageBuilder(bitmap).build()
                        gestureLandmarker?.detectAsync(mpImage, SystemClock.uptimeMillis())
                    } catch (_: Exception) {
                        mainHandler.postDelayed({ showGestureInstruction("Hand tracking is warming up. Keep your hand in view.") }, 0L)
                    } finally {
                        imageProxy.close()
                    }
                }
                provider.unbindAll()
                provider.bindToLifecycle(this, CameraSelector.DEFAULT_FRONT_CAMERA, analysis)
                hideGestureInstruction()
            } catch (error: Exception) {
                showGestureInstruction("Could not open front camera: " + (error.message ?: "unknown error"))
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun onGestureLandmarks(result: HandLandmarkerResult) {
        val hand = result.landmarks().firstOrNull()
        val now = SystemClock.uptimeMillis()
        if (hand == null || hand.size < 21) {
            gestureCaptured = false
            gestureArmedAt = 0L
            gestureFistStartedAt = 0L
            gestureDepthStartedAt = 0L
            gestureBaselinePalm = 0f
            mainHandler.post {
                gestureFileBadge?.animate()?.scaleX(1f)?.scaleY(1f)?.translationY(0f)?.alpha(1f)?.rotation(0f)?.setDuration(160)?.start()
                gestureProgressView?.scaleX = .08f
                showGestureInstruction("Hand lost · restart the sequence: open hand, close fist, then pull away.")
            }
            return
        }
        mainHandler.post { gestureStatusLabel?.visibility = View.VISIBLE }
        fun distance(a: Int, b: Int): Float {
            val dx = hand[a].x() - hand[b].x()
            val dy = hand[a].y() - hand[b].y()
            return kotlin.math.sqrt(dx * dx + dy * dy)
        }
        val extended = listOf(8 to 6, 12 to 10, 16 to 14, 20 to 18).count { (tip, pip) ->
            distance(tip, 0) > distance(pip, 0) * 1.12f
        }
        val palmWidth = distance(5, 17).coerceAtLeast(.001f)
        val open = extended >= 3
        val fist = extended <= 1

        if (!gestureCaptured) {
            if (open && !fist) {
                gestureFistStartedAt = 0L
                if (gestureArmedAt == 0L) {
                    gestureArmedAt = now
                    mainHandler.post { showGestureInstruction("Open hand detected · keep it open, then close your fist.") }
                }
                return
            }
            if (fist && gestureArmedAt > 0L && now - gestureArmedAt >= 350L) {
                if (gestureFistStartedAt == 0L) {
                    gestureFistStartedAt = now
                    mainHandler.post { showGestureInstruction("Fist detected · hold it steady to grab the file.") }
                }
                if (now - gestureFistStartedAt >= 450L) {
                    gestureCaptured = true
                    gestureBaselinePalm = palmWidth
                    gestureDepthStartedAt = 0L
                    mainHandler.post {
                        gesturePreviewAnimator?.cancel()
                        gesturePreviewAnimator = null
                        showGestureInstruction("File captured · keep your fist closed and move it away from the phone.")
                        gestureFileBadge?.animate()?.cancel()
                        gestureFileBadge?.animate()?.scaleX(1.12f)?.scaleY(1.12f)?.rotation(-2f)?.setDuration(220)?.setInterpolator(android.view.animation.OvershootInterpolator(1.8f))?.withEndAction {
                            gestureFileBadge?.animate()?.scaleX(1f)?.scaleY(1f)?.rotation(0f)?.setDuration(180)?.start()
                        }?.start()
                        gestureProgressView?.animate()?.scaleX(1f)?.setDuration(180)?.start()
                    }
                }
                return
            }
            gestureArmedAt = 0L
            gestureFistStartedAt = 0L
            mainHandler.post { showGestureInstruction("Show an open hand first, then close and hold your fist.") }
            return
        }

        if (!fist) {
            gestureDepthStartedAt = 0L
            if (open) {
                gestureCaptured = false
                gestureArmedAt = now
                gestureFistStartedAt = 0L
                gestureBaselinePalm = 0f
                mainHandler.post {
                    gestureFileBadge?.animate()?.scaleX(1f)?.scaleY(1f)?.translationY(0f)?.setDuration(160)?.start()
                    gestureProgressView?.animate()?.scaleX(.08f)?.setDuration(160)?.start()
                    showGestureInstruction("Open hand detected · close and hold your fist to grab again.")
                }
            } else {
                mainHandler.post {
                    gestureFileBadge?.animate()?.scaleX(1f)?.scaleY(1f)?.translationY(0f)?.setDuration(160)?.start()
                    gestureProgressView?.animate()?.scaleX(.08f)?.setDuration(160)?.start()
                    showGestureInstruction("Keep your fist closed while moving it away. Open hand cancels the grab.")
                }
            }
            return
        }

        if (gestureCaptured && fist && !gestureSending) {
            val ratio = palmWidth / gestureBaselinePalm.coerceAtLeast(.001f)
            val depthMoved = ratio <= .70f
            if (depthMoved) {
                if (gestureDepthStartedAt == 0L) gestureDepthStartedAt = now
                val pullProgress = ((.70f - ratio) / .32f).coerceIn(0f, 1f)
                mainHandler.post {
                    showGestureInstruction("Pulling file out · " + (pullProgress * 100).toInt() + "% · keep your fist closed")
                    val scale = 1f + pullProgress * .72f
                    gestureFileBadge?.scaleX = scale
                    gestureFileBadge?.scaleY = scale
                    gestureFileBadge?.translationY = -dp((pullProgress * 64f).toInt()).toFloat()
                    gestureFileBadge?.alpha = 1f - (pullProgress * .12f)
                    gestureProgressView?.scaleX = pullProgress.coerceAtLeast(.08f)
                }
                if (now - gestureDepthStartedAt >= 450L) {
                    gestureSending = true
                    mainHandler.post {
                        showGestureInstruction("File pulled out · sending securely to your Windows PC…")
                        val dialog = gestureDialog
                        val preview = gestureFileBadge
                        preview?.animate()?.cancel()
                        preview?.animate()
                            ?.scaleX(2.35f)?.scaleY(2.35f)
                            ?.translationY(-dp(230).toFloat())
                            ?.alpha(0f)?.setDuration(420)
                            ?.setInterpolator(android.view.animation.AccelerateInterpolator(1.25f))
                            ?.withEndAction {
                                val uriToSend = pendingUploadUri
                                pendingUploadUri = null
                                dialog?.dismiss()
                                stopGestureCamera()
                                if (uriToSend != null) uploadSelectedFile(uriToSend)
                            }?.start()
                    }
                }
            } else {
                gestureDepthStartedAt = 0L
                mainHandler.post {
                    gestureFileBadge?.animate()?.scaleX(1f)?.scaleY(1f)?.translationY(0f)?.alpha(1f)?.setDuration(180)?.start()
                    gestureProgressView?.animate()?.scaleX(.08f)?.setDuration(180)?.start()
                    showGestureInstruction("Captured · keep your fist closed and pull farther away.")
                }
            }
        }
    }

    private fun stopGestureCamera() {
        gestureStarted = false
        try {
            if (::gestureExecutor.isInitialized) {
                gestureExecutor.execute {
                    gestureLandmarker?.close()
                    gestureLandmarker = null
                }
            }
            val providerFuture = ProcessCameraProvider.getInstance(this)
            providerFuture.addListener({ try { providerFuture.get().unbindAll() } catch (_: Exception) { } },
                ContextCompat.getMainExecutor(this))
        } catch (_: Exception) { }
    }

    private fun uploadSelectedFile(uri: Uri, edgeTransfer: Boolean = false, fileRequestId: String? = null) {
        val client = transferClient
        if (client == null) {
            transferStatus.text = "Not connected to your PC. Pair Airling again before sending."
            return
        }
        if (!transferBusy.compareAndSet(false, true)) {
            transferStatus.text = "Another transfer is already in progress."
            return
        }
        uploadInProgress = true
        client.beginUploadPreparation()
        val fileName = selectedFileName(uri)
        transferStatus.text = "Preparing $fileName…"
        transferProgressBar.progress = 0
        transferProgressBar.visibility = View.VISIBLE
        transferProgressDetails.text = "Preparing file · calculating integrity checksum"
        transferProgressDetails.visibility = View.VISIBLE
        cancelTransferButton.text = "Cancel"
        cancelTransferButton.isEnabled = true
        cancelTransferButton.visibility = View.VISIBLE
        networkExecutor.execute {
            try {
                val preparationSample = TransferRateSample()
                val transferSample = TransferRateSample()
                val uploaded = client.upload(
                    this,
                    uri,
                    { prepared, total ->
                        updateTransferProgress(fileName, "Preparing", prepared, total, preparationSample)
                    },
                    { sent, total ->
                        updateTransferProgress(fileName, "Sending", sent, total, transferSample)
                    }
                )
                hideTransferProgress()
                runOnUiThread {
                    uploadInProgress = false
                    locallyUploadedTransferIds.add(uploaded.id)
                    if (locallyUploadedTransferIds.size > 100) {
                        locallyUploadedTransferIds.remove(locallyUploadedTransferIds.first())
                    }
                    recordActivity("Sent to PC", uploaded)
                    fileRequestId?.let { androidHostServer?.completeFileRequest(it) }
                    transferStatus.text = "Sent and verified ${uploaded.fileName}."
                    refreshTransfers()
                }
            } catch (error: Exception) {
                hideTransferProgress()
                runOnUiThread {
                    uploadInProgress = false
                    fileRequestId?.let { androidHostServer?.completeFileRequest(it) }
                    transferStatus.text = if (client.consumeCancellation()) "Transfer cancelled. The incomplete upload was discarded." else error.message ?: "Upload failed."
                }
            } finally {
                mainHandler.post {
                    uploadInProgress = false
                    finishTransfer()
                }
            }
        }
    }

    private fun updateScreenAwakeState() {
        if (activityResumed && receivingEnabled && transferClient != null) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun playFileReceivedSound() {
        try {
            val tone = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 75)
            tone.startTone(ToneGenerator.TONE_PROP_ACK, 260)
            mainHandler.postDelayed({ tone.release() }, 400)
        } catch (_: RuntimeException) {
            // Audio feedback must never interrupt file reception.
        }
    }

    private fun startEventStream() {
        stopEventStream()
        if (!receivingEnabled) return
        eventsActive = true
        eventsRetryAttempt = 0
        connectEventStream()
    }

    private fun connectEventStream() {
        if (!eventsActive) return
        val client = transferClient ?: return
        val generation = ++eventsGeneration
        eventsSocket = client.listenEvents(
            onTransferCreated = { transfer ->
                mainHandler.post {
                    if (!eventsActive || generation != eventsGeneration) return@post
                    // An event can arrive while another transfer owns the single
                    // network worker. Defer the list refresh instead of dropping
                    // the event and leaving the transfer list stale.
                    if (transferBusy.get()) {
                        // Ignore the host echo of this phone's own upload.
                        if (!uploadInProgress && transfer.id !in locallyUploadedTransferIds) {
                            playFileReceivedSound()
                            lastArrivedTransferId = transfer.id
                            recordActivity("Received from PC", transfer)
                            showLatestReceivedTransfer(transfer, loadPreview = false)
                            transferStatus.text = "Received from your PC: ${transfer.fileName}"
                        }
                        transferRefreshPending.set(true)
                        return@post
                    }
                    if (transfer.id !in locallyUploadedTransferIds) {
                        playFileReceivedSound()
                        lastArrivedTransferId = transfer.id
                        recordActivity("Received from PC", transfer)
                        showLatestReceivedTransfer(transfer)
                        transferStatus.text = "Received from your PC: ${transfer.fileName}"
                    }
                    refreshTransfers()
                }
            },
            onConnected = {
                mainHandler.post {
                    if (!eventsActive || generation != eventsGeneration) return@post
                    eventsConnectedAtMs = android.os.SystemClock.elapsedRealtime()
                    if (!transferBusy.get() &&
                        (transferStatus.text.toString().contains("reconnect", true) ||
                            transferStatus.text.toString().contains("connection interrupted", true))
                    ) {
                        transferStatus.text = "Ready to receive. Listening for incoming files…"
                    }
                    // Reconcile the transfer list after every reconnect so files
                    // created while this device was offline are not missed.
                    if (transferBusy.get()) transferRefreshPending.set(true)
                    else refreshTransfers()
                }
            },
            onDisconnected = {
                mainHandler.post {
                    if (!eventsActive || generation != eventsGeneration) return@post
                    eventsSocket = null
                    eventsRetryRunnable?.let(mainHandler::removeCallbacks)
                    if (eventsConnectedAtMs > 0L &&
                        android.os.SystemClock.elapsedRealtime() - eventsConnectedAtMs >= 30_000L
                    ) {
                        eventsRetryAttempt = 0
                    }
                    eventsConnectedAtMs = 0L
                    if (!transferBusy.get()) {
                        transferStatus.text = "Connection interrupted. Reconnecting to your PC…"
                    }
                    val exponent = eventsRetryAttempt.coerceAtMost(4)
                    val delayMs = minOf(2500L * (1L shl exponent), 30_000L)
                    eventsRetryAttempt = (eventsRetryAttempt + 1).coerceAtMost(5)
                    eventsRetryRunnable = Runnable {
                        if (eventsActive && generation == eventsGeneration) connectEventStream()
                    }
                    mainHandler.postDelayed(eventsRetryRunnable!!, delayMs)
                }
            }
        )
    }

    private fun stopEventStream() {
        eventsActive = false
        eventsGeneration += 1
        eventsRetryAttempt = 0
        eventsConnectedAtMs = 0L
        eventsRetryRunnable?.let(mainHandler::removeCallbacks)
        eventsRetryRunnable = null
        eventsSocket?.close(1000, "Activity stopped")
        eventsSocket = null
    }

    private fun Int.toDp(): Int = (this * resources.displayMetrics.density).toInt()

    private fun formatDuration(totalSeconds: Long): String {
        val seconds = totalSeconds.coerceAtLeast(0)
        val hours = seconds / 3600
        val minutes = (seconds % 3600) / 60
        val remainder = seconds % 60
        return when {
            hours > 0 -> "${hours}h ${minutes}m"
            minutes > 0 -> "${minutes}m ${remainder}s"
            else -> "${remainder}s"
        }
    }

    private fun formatBytes(bytes: Long): String = when {
        bytes < 1024 -> "$bytes B"
        bytes < 1024 * 1024 -> "%.1f KB".format(bytes / 1024.0)
        bytes < 1024L * 1024L * 1024L -> "%.1f MB".format(bytes / (1024.0 * 1024.0))
        else -> "%.2f GB".format(bytes / (1024.0 * 1024.0 * 1024.0))
    }

    private fun parseCertificate(pem: String): X509Certificate {
        require(pem.contains("-----BEGIN CERTIFICATE-----") && pem.length <= 32_768) {
            "The QR does not contain a valid public TLS certificate."
        }
        val encoded = pem.replace("-----BEGIN CERTIFICATE-----", "")
            .replace("-----END CERTIFICATE-----", "")
            .filterNot { it.isWhitespace() }
        val der = Base64.decode(encoded, Base64.DEFAULT)
        return CertificateFactory.getInstance("X.509")
            .generateCertificate(ByteArrayInputStream(der)) as X509Certificate
    }

    private fun sha256Fingerprint(certificate: X509Certificate): String =
        MessageDigest.getInstance("SHA-256").digest(certificate.encoded)
            .joinToString(":") { "%02X".format(it) }

    private fun showStatus(message: String) {
        if (!::statusText.isInitialized) return
        statusText.text = message

        val normalized = message.lowercase()
        val isSuccess = listOf("securely paired", "reconnected securely", "connected", "successfully").any(normalized::contains)
        val isError = listOf("could not", "failed", "invalid", "expired", "rejected", "does not match", "offline", "cancelled", "no matching").any(normalized::contains)
        val isPending = listOf("finding", "looking for", "verifying", "preparing", "compare the security", "point the camera", "searching").any(normalized::contains)

        val color = when {
            isSuccess -> themeColor(R.color.status_success)
            isError -> themeColor(R.color.status_error)
            isPending -> themeColor(R.color.status_pending)
            else -> themeColor(R.color.text_secondary)
        }
        val backgroundColor = when {
            isSuccess -> themeColor(R.color.status_success_bg)
            isError -> themeColor(R.color.status_error_bg)
            isPending -> themeColor(R.color.status_pending_bg)
            else -> themeColor(R.color.surface)
        }
        statusText.setTextColor(color)
        statusText.background = android.graphics.drawable.GradientDrawable().apply {
            setColor(backgroundColor)
            cornerRadius = 12f * resources.displayMetrics.density
            setStroke((1 * resources.displayMetrics.density).toInt().coerceAtLeast(1), color)
        }
        val horizontal = (12 * resources.displayMetrics.density).toInt()
        val vertical = (10 * resources.displayMetrics.density).toInt()
        statusText.setPadding(horizontal, vertical, horizontal, vertical)
        statusText.contentDescription = when {
            isSuccess -> "Connection successful. $message"
            isError -> "Connection failed. $message"
            isPending -> "Connection in progress. $message"
            else -> message
        }
        statusText.animate().cancel()
        statusText.alpha = 0.72f
        statusText.translationY = 4f
        statusText.animate().alpha(1f).translationY(0f).setDuration(260).start()
    }

    private fun startAndroidPresenceAdvertisement(port: Int, fingerprint: String) {
        if (presenceRegistrationListener != null || !::nsdManager.isInitialized || port !in 1..65535) return
        val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        presenceMulticastLock = wifiManager.createMulticastLock("airling-android-presence").apply {
            setReferenceCounted(false)
            acquire()
        }
        val service = NsdServiceInfo().apply {
            serviceName = "Airling Android " + Build.MODEL.take(32)
            serviceType = SERVICE_TYPE
            // Advertise only after the HTTPS listener is live. DNS-SD TXT keys
            // are limited to nine characters, so use compact interoperable keys.
            this.port = port
            setAttribute("device", "android")
            setAttribute("proto", "1")
            setAttribute("state", "running")
            setAttribute("scheme", "https")
            setAttribute("path", "/api/transfers")
            setAttribute("pair", "/api/pairing/request")
            setAttribute("caps", "pair,approval,transfer-list,upload,download")
            setAttribute("fp", fingerprint.replace(":", ""))
        }
        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(serviceInfo: NsdServiceInfo) {
                presenceRegistrationListener = this
            }
            override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                if (presenceRegistrationListener === this) presenceRegistrationListener = null
                releasePresenceMulticastLock()
                android.util.Log.w("AirlingAndroidHost", "mDNS registration failed: $errorCode")
            }
            override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) {
                if (presenceRegistrationListener === this) presenceRegistrationListener = null
            }
            override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                if (presenceRegistrationListener === this) presenceRegistrationListener = null
                android.util.Log.w("AirlingAndroidHost", "mDNS unregistration failed: $errorCode")
            }
        }
        presenceRegistrationListener = listener
        try {
            nsdManager.registerService(service, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (error: Exception) {
            presenceRegistrationListener = null
            releasePresenceMulticastLock()
            android.util.Log.w("AirlingAndroidHost", "Could not advertise Android host over mDNS", error)
        }
    }

    private fun stopAndroidPresenceAdvertisement() {
        val listener = presenceRegistrationListener
        presenceRegistrationListener = null
        if (listener != null) {
            try { nsdManager.unregisterService(listener) } catch (_: Exception) { }
        }
        releasePresenceMulticastLock()
    }

    private fun releasePresenceMulticastLock() {
        presenceMulticastLock?.let { lock ->
            if (lock.isHeld) lock.release()
        }
        presenceMulticastLock = null
    }

    private fun stopServiceDiscovery() {
        discoveryTimeout?.let(mainHandler::removeCallbacks)
        discoveryTimeout = null
        val listener = discoveryListener
        discoveryListener = null
        if (listener != null) {
            try {
                nsdManager.stopServiceDiscovery(listener)
            } catch (_: IllegalArgumentException) {
                // The system may already have stopped this discovery session.
            }
        }
        discoveryMulticastLock?.let { lock ->
            if (lock.isHeld) lock.release()
        }
        discoveryMulticastLock = null
    }

    private data class ClaimedWindowsSession(
        val host: String,
        val port: Int,
        val serviceName: String,
        val certificate: X509Certificate,
        val token: String
    )

    private fun claimWindowsHostSession(
        request: AndroidHostServer.PairingRequestPrompt
    ): ClaimedWindowsSession {
        val pinnedCertificate = AtomicReference<X509Certificate?>()
        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                throw CertificateException("Airling does not accept client certificates.")
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val leaf = chain?.firstOrNull()
                    ?: throw CertificateException("The Windows host sent no TLS certificate.")
                leaf.checkValidity()
                val fingerprint = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                    .joinToString("") { "%02X".format(it) }
                if (fingerprint != request.hostFingerprint) {
                    throw CertificateException("The Windows host certificate does not match the Nearby pairing request.")
                }
                pinnedCertificate.set(leaf)
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> =
                pinnedCertificate.get()?.let { arrayOf(it) } ?: emptyArray()
        }
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf(trustManager), SecureRandom())
        val client = OkHttpClient.Builder()
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            .build()
        val body = JSONObject().put("code", request.hostPairingCode).toString()
            .toRequestBody("application/json; charset=utf-8".toMediaType())
        val claimRequest = Request.Builder()
            .url("https://${request.hostAddress}:${request.hostPort}/api/pairing/claim")
            .post(body)
            .build()
        val responseBody = client.newCall(claimRequest).execute().use { response ->
            if (!response.isSuccessful) {
                throw IllegalStateException(
                    if (response.code == 401) "The Windows pairing credential expired. Start Nearby pairing again."
                    else "Windows could not complete secure pairing (HTTP ${response.code})."
                )
            }
            JSONObject(response.body?.string() ?: "{}")
        }
        val token = responseBody.optString("token")
        require(responseBody.optString("tokenType") == "Bearer" && token.isNotBlank()) {
            "Windows returned an invalid session credential."
        }
        val certificate = pinnedCertificate.get()
            ?: throw CertificateException("The Windows host certificate could not be verified.")
        return ClaimedWindowsSession(
            request.hostAddress,
            request.hostPort,
            "Airling Windows",
            certificate,
            token
        )
    }

    private fun revokeWindowsHostSession(session: ClaimedWindowsSession) {
        try {
            val fingerprint = MessageDigest.getInstance("SHA-256").digest(session.certificate.encoded)
                .joinToString(":") { "%02X".format(it) }
            val trustManager = PinnedCertificateTrustManager(session.certificate, fingerprint)
            val sslContext = SSLContext.getInstance("TLS")
            sslContext.init(null, arrayOf(trustManager), SecureRandom())
            val client = OkHttpClient.Builder()
                .sslSocketFactory(sslContext.socketFactory, trustManager)
                .build()
            val body = "".toRequestBody("application/json; charset=utf-8".toMediaType())
            val request = Request.Builder()
                .url("https://${session.host}:${session.port}/api/pairing/revoke")
                .header("Authorization", "Bearer ${session.token}")
                .post(body)
                .build()
            client.newCall(request).execute().close()
        } catch (error: Exception) {
            android.util.Log.w("AirlingPairing", "Could not revoke the incomplete Windows pairing session", error)
        }
    }

    private fun showPairingApprovalPrompt(request: AndroidHostServer.PairingRequestPrompt) {
        if (isFinishing || isDestroyed || pairingPromptDialog?.isShowing == true) return
        if (activePairingPromptId == request.id) return
        activePairingPromptId = request.id
        val server = androidHostServer ?: run {
            activePairingPromptId = null
            return
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("Connection request")
            .setMessage("${request.deviceName} wants to pair with this phone. Approve only if you recognize this device.")
            .setPositiveButton("Approve") { _, _ ->
                networkExecutor.execute {
                    val previousStoredSession = try { SecureSessionStore.load(this@MainActivity) } catch (_: Exception) { null }
                    var claimed: ClaimedWindowsSession? = null
                    val approved = try {
                        val newSession = claimWindowsHostSession(request)
                        claimed = newSession
                        SecureSessionStore.save(this@MainActivity, StoredAirlingSession(
                            newSession.host,
                            newSession.port,
                            newSession.serviceName,
                            newSession.certificate.encoded,
                            newSession.token
                        ))
                        server.approvePairingRequest(request.id)
                    } catch (error: Exception) {
                        android.util.Log.w("AirlingPairing", "Bidirectional Nearby pairing failed", error)
                        false
                    }
                    val completedSession = claimed
                    if (!approved) {
                        if (previousStoredSession != null) {
                            try { SecureSessionStore.save(this@MainActivity, previousStoredSession) }
                            catch (error: Exception) { android.util.Log.w("AirlingPairing", "Could not restore the previous pairing", error) }
                        } else {
                            SecureSessionStore.clear(this@MainActivity)
                        }
                        completedSession?.let(::revokeWindowsHostSession)
                    } else if (completedSession != null) {
                        sessionToken = completedSession.token
                        transferClient = TransferClient(
                            completedSession.host, completedSession.port,
                            completedSession.certificate, completedSession.token
                        )
                    }
                    mainHandler.post {
                        pairingPromptDialog = null
                        activePairingPromptId = null
                        if (approved && completedSession != null) {
                            getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
                                .edit().putString("nearby_paired_device_name", request.deviceName).apply()
                            nearbyConnectionTitle.text = "Paired with ${request.deviceName}"
                            nearbyConnectionStatus.text = "Secure Nearby pairing complete. Both devices can now send and receive files."
                            nearbyConnectionPanel.visibility = View.GONE
                            showStatus("Airling is securely paired with ${request.deviceName}.")
                            scanButton.text = "Pair another device"
                            scannerContainer.visibility = View.GONE
                            manualPairingPanel.visibility = View.GONE
                            findViewById<View>(R.id.connectionIntro).visibility = View.GONE
                            transferPanel.visibility = View.VISIBLE
                            scanBusy.set(true)
                            receiveSwitch.isChecked = true
                            updateScreenAwakeState()
                            refreshTransfers()
                            if (receivingEnabled) startEventStream()
                        } else {
                            showStatus("Could not complete bidirectional pairing. Check that both devices are on the same network and try Nearby again.")
                        }
                    }
                }
            }
            .setNegativeButton("Reject") { _, _ ->
                networkExecutor.execute {
                    try { server.rejectPairingRequest(request.id) } catch (_: Exception) { }
                    mainHandler.post {
                        pairingPromptDialog = null
                        activePairingPromptId = null
                        showStatus("Connection request rejected.")
                    }
                }
            }
            .setOnCancelListener {
                pairingPromptDialog = null
                activePairingPromptId = null
            }
            .create()
        pairingPromptDialog = dialog
        dialog.setCancelable(false)
        dialog.show()
    }

    private fun openNearbyReceivedFile(id: String, fileName: String) {
        val file = androidHostServer?.getReceivedTransferFile(id) ?: run {
            showStatus("This received file is no longer available.")
            return
        }
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
        val extension = fileName.substringAfterLast('.', "").lowercase()
        val mimeType = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "*/*"
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mimeType)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            showStatus("No app is available to open ${fileName}.")
        }
    }

    private fun showNearbyTransferReceived(transfer: AndroidHostServer.TransferRecord) {
        nearbyConnectionPanel.visibility = View.VISIBLE
        nearbyTransferStatus.text = "Received ${transfer.fileName}"
        val entry = TextView(this).apply {
            text = "${transfer.fileName}  ·  ${(transfer.size / 1024.0).let { if (it < 1024) String.format("%.0f KB", it) else String.format("%.1f MB", it / 1024.0) }}"
            textSize = 12f
            setTextColor(themeColor(R.color.text_primary))
            val verticalPadding = (10 * resources.displayMetrics.density).toInt()
            setPadding(0, verticalPadding, 0, verticalPadding)
            isClickable = true
            isFocusable = true
            contentDescription = "Received file ${transfer.fileName}. Tap to open."
            setOnClickListener { openNearbyReceivedFile(transfer.id, transfer.fileName) }
        }
        nearbyReceivedFiles.addView(entry, 0)
        while (nearbyReceivedFiles.childCount > 5) {
            nearbyReceivedFiles.removeViewAt(nearbyReceivedFiles.childCount - 1)
        }
        nearbyConnectionStatus.text = "Windows is paired securely. Your received files are saved in Airling."
        showStatus("Received from your PC: ${transfer.fileName}")
        android.widget.Toast.makeText(this, "Received ${transfer.fileName}", android.widget.Toast.LENGTH_LONG).show()
    }

    private fun queueClipboardSync(text: String) {
        if (!activityResumed || text.isBlank() || text == lastSyncedClipboardText) return
        if (!getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
                .getBoolean("clipboard_sync_enabled", true)) return
        if (!::networkExecutor.isInitialized || networkExecutor.isShutdown) return

        networkExecutor.execute {
            if (text == lastSyncedClipboardText) return@execute
            try {
                val stored = SecureSessionStore.load(this) ?: return@execute
                val certificate = CertificateFactory.getInstance("X.509")
                    .generateCertificate(ByteArrayInputStream(stored.certificateDer)) as X509Certificate
                TransferClient(stored.host, stored.port, certificate, stored.token).sendClipboardText(text)
                lastSyncedClipboardText = text
                android.util.Log.i("AirlingClipboard", "Clipboard text synced to Windows")
            } catch (error: Exception) {
                android.util.Log.w("AirlingClipboard", "Could not sync clipboard to Windows; waiting to retry", error)
                mainHandler.postDelayed({
                    if (!activityResumed || clipboardSyncListener == null) return@postDelayed
                    val currentClip = (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip
                        ?: return@postDelayed
                    if (currentClip.itemCount == 0) return@postDelayed
                    val currentText = currentClip.getItemAt(0).coerceToText(this).toString()
                    if (currentText == text && currentText != lastSyncedClipboardText) {
                        queueClipboardSync(currentText)
                    }
                }, 1_500L)
            }
        }
    }

    private fun installClipboardSyncListener() {
        if (clipboardSyncListener != null) return
        val preferences = getSharedPreferences("airling_preferences", Context.MODE_PRIVATE)
        if (!preferences.getBoolean("clipboard_sync_enabled", true)) return
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val listener = ClipboardManager.OnPrimaryClipChangedListener {
            if (!activityResumed || applyingRemoteClipboard) return@OnPrimaryClipChangedListener
            val clip = clipboard.primaryClip ?: return@OnPrimaryClipChangedListener
            if (clip.itemCount == 0) return@OnPrimaryClipChangedListener
            val text = clip.getItemAt(0).coerceToText(this).toString()
            if (text == AirlingBackgroundService.lastRemoteClipboardText) {
                AirlingBackgroundService.lastRemoteClipboardText = null
                return@OnPrimaryClipChangedListener
            }
            if (text.isBlank() || text.toByteArray(Charsets.UTF_8).size > 32 * 1024 ||
                text == lastSyncedClipboardText ||
                text.any { it.isISOControl() && it !in setOf('\n', '\r', '\t') }) return@OnPrimaryClipChangedListener
            AirlingBackgroundService.lastRemoteClipboardText = null
            queueClipboardSync(text)
        }
        clipboardSyncListener = listener
        clipboard.addPrimaryClipChangedListener(listener)
        val currentClip = clipboard.primaryClip
        if (currentClip != null && currentClip.itemCount > 0) {
            val currentText = currentClip.getItemAt(0).coerceToText(this).toString()
            if (currentText == AirlingBackgroundService.lastRemoteClipboardText) {
                AirlingBackgroundService.lastRemoteClipboardText = null
            } else if (currentText.isNotBlank() && currentText != lastSyncedClipboardText &&
                currentText.toByteArray(Charsets.UTF_8).size <= 32 * 1024 &&
                currentText.none { it.isISOControl() && it !in setOf('\n', '\r', '\t') }) {
                queueClipboardSync(currentText)
            }
        }
    }

    private fun removeClipboardSyncListener() {
        val listener = clipboardSyncListener ?: return
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.removePrimaryClipChangedListener(listener)
        clipboardSyncListener = null
    }

    override fun onResume() {
        super.onResume()
        activityResumed = true
        refreshNotificationBridgeControls(processPendingEnable = true)
        updateScreenAwakeState()
        installClipboardSyncListener()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(
                this,
                Intent(this, AirlingBackgroundService::class.java)
            )
        } else {
            startService(Intent(this, AirlingBackgroundService::class.java))
        }
        mainHandler.postDelayed(pairingRequestPoll, 900L)
        mainHandler.postDelayed(fileRequestPoll, 900L)
    }

    override fun onPause() {
        activityResumed = false
        removeClipboardSyncListener()
        mainHandler.removeCallbacks(pairingRequestPoll)
        mainHandler.removeCallbacks(fileRequestPoll)
        activeFileRequestDialog?.dismiss()
        activeFileRequestDialog = null
        pairingPromptDialog?.dismiss()
        pairingPromptDialog = null
        activePairingPromptId = null
        updateScreenAwakeState()
        super.onPause()
    }

    override fun onDestroy() {
        receiveOverlayDismiss?.let(mainHandler::removeCallbacks)
        receiveOverlayDismiss = null
        receiveOverlayDialog?.dismiss()
        receiveOverlayDialog = null
        stopScannerAnimation()
        stopServiceDiscovery()
        stopEventStream()
        transferClient = null
        stopGestureCamera()
        if (::cameraExecutor.isInitialized) cameraExecutor.shutdown()
        if (::gestureExecutor.isInitialized) gestureExecutor.shutdown()
        if (::networkExecutor.isInitialized) networkExecutor.shutdown()
        if (::scanner.isInitialized) scanner.close()
        super.onDestroy()
    }

    private data class PairingPayload(
        val serviceName: String,
        val port: Int,
        val code: String,
        val expiresAtUnixMs: Long,
        val certificate: X509Certificate?,
        val fingerprint: String
    )

    private class PinnedCertificateTrustManager(
        private val pinnedCertificate: X509Certificate,
        private val expectedFingerprint: String
    ) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            throw CertificateException("Airling does not accept client certificates.")
        }

        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            val leaf = chain?.firstOrNull() ?: throw CertificateException("The host sent no TLS certificate.")
            leaf.checkValidity()
            val fingerprint = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                .joinToString(":") { "%02X".format(it) }
            if (normalizeFingerprint(fingerprint) != normalizeFingerprint(expectedFingerprint) ||
                !leaf.encoded.contentEquals(pinnedCertificate.encoded)
            ) throw CertificateException("The host certificate does not match the QR code.")
        }

        override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf(pinnedCertificate)
    }

    companion object {
        private const val SERVICE_TYPE = "_airling._tcp."

        private fun normalizeFingerprint(value: String): String =
            value.replace(":", "").replace(" ", "").uppercase()
    }
}
