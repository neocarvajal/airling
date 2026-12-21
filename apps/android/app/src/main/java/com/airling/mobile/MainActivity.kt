package com.airling.mobile

import android.Manifest
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.content.pm.PackageManager
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Bundle
import android.util.Base64
import android.widget.Button
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import com.google.mlkit.vision.barcode.Barcode
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.Inet4Address
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

class MainActivity : AppCompatActivity() {
    private lateinit var previewView: PreviewView
    private lateinit var statusText: TextView
    private lateinit var scanButton: Button
    private lateinit var cameraExecutor: ExecutorService
    private lateinit var networkExecutor: ExecutorService
    private lateinit var scanner: BarcodeScanner
    private lateinit var nsdManager: NsdManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private var discoveryTimeout: Runnable? = null
    private val scanBusy = AtomicBoolean(false)
    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private var pairingPayload: PairingPayload? = null
    private var sessionToken: String? = null

    private val cameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startCamera()
        else showStatus("Camera access is required to scan an Airling pairing QR.")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        previewView = findViewById(R.id.cameraPreview)
        statusText = findViewById(R.id.statusText)
        scanButton = findViewById(R.id.scanButton)
        nsdManager = getSystemService(Context.NSD_SERVICE) as NsdManager
        cameraExecutor = Executors.newSingleThreadExecutor()
        networkExecutor = Executors.newSingleThreadExecutor()
        val options = BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        scanner = BarcodeScanning.getClient(options)
        scanButton.setOnClickListener {
            pairingPayload = null
            sessionToken = null
            scanBusy.set(false)
            showStatus("Point the camera at the QR displayed by your Airling host.")
            ensureCameraPermission()
        }
        ensureCameraPermission()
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
            } catch (error: Exception) {
                showStatus("Could not start the camera: ${error.message ?: "unknown error"}")
            }
        }, ContextCompat.getMainExecutor(this))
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

    private fun handleScannedQr(raw: String) {
        try {
            val json = JSONObject(raw)
            require(json.optString("kind") == "airling.pairing") { "This is not an Airling pairing QR." }
            require(json.optString("protocolVersion") == "1") { "This QR uses an unsupported Airling protocol version." }
            val serviceName = json.getString("serviceName")
            val port = json.getInt("port")
            val code = json.getString("code")
            val expiresAt = json.getLong("expiresAtUnixMs")
            val certificatePem = json.getString("certificatePem")
            val fingerprint = json.getString("fingerprintSha256")
            require(port in 1..65535 && json.getString("scheme") == "https") { "The pairing endpoint is invalid." }
            require(json.getString("httpPath") == "/api/transfers" && json.getString("eventsPath") == "/api/events") {
                "The QR advertises unsupported Airling endpoints."
            }
            require(serviceName.isNotBlank() && code.matches(Regex("[0-9]{6}")) && expiresAt > System.currentTimeMillis()) {
                "The pairing QR is invalid or has expired."
            }
            val certificate = parseCertificate(certificatePem)
            certificate.checkValidity()
            val actualFingerprint = sha256Fingerprint(certificate)
            require(actualFingerprint.equals(normalizeFingerprint(fingerprint), ignoreCase = true)) {
                "The QR certificate fingerprint does not match its certificate."
            }
            pairingPayload = PairingPayload(serviceName, port, code, expiresAt, certificate, actualFingerprint)
            showStatus("QR verified. Looking for $serviceName on your local network…")
            startServiceDiscovery(serviceName)
        } catch (error: Exception) {
            scanBusy.set(false)
            showStatus(error.message ?: "Could not read the Airling pairing QR.")
        }
    }

    private fun startServiceDiscovery(expectedName: String) {
        stopServiceDiscovery()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) = Unit
            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (serviceInfo.serviceName != expectedName || serviceInfo.serviceType != SERVICE_TYPE) return
                runOnUiThread { showStatus("Found the host. Verifying its network identity…") }
                nsdManager.resolveService(serviceInfo, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                        runOnUiThread {
                            scanBusy.set(false)
                            showStatus("Could not resolve the host. Check that both devices share the same Wi-Fi network.")
                        }
                    }
                    override fun onServiceResolved(resolved: NsdServiceInfo) {
                        val payload = pairingPayload ?: return
                        val address = resolved.host
                        val attributes = resolved.attributes
                        val validTxt = attributes["protocolVersion"]?.toString(Charsets.UTF_8) == "1" &&
                            attributes["scheme"]?.toString(Charsets.UTF_8) == "https" &&
                            attributes["httpPath"]?.toString(Charsets.UTF_8) == "/api/transfers" &&
                            attributes["eventsPath"]?.toString(Charsets.UTF_8) == "/api/events"
                        if (!validTxt || resolved.port != payload.port || address !is Inet4Address || !address.isSiteLocalAddress) {
                            stopServiceDiscovery()
                            runOnUiThread {
                                scanBusy.set(false)
                                showStatus("The discovered service does not match the secure pairing details.")
                            }
                            return
                        }
                        stopServiceDiscovery()
                        pairWithHost(address.hostAddress ?: return, payload)
                    }
                })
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
            showStatus("No matching Airling host was found. Make sure local network visibility is enabled on the host.")
        }
        mainHandler.postDelayed(discoveryTimeout!!, 12_000)
        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (error: Exception) {
            discoveryListener = null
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
                val trustManager = PinnedCertificateTrustManager(payload.certificate, payload.fingerprint)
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
                    sessionToken = token
                }
                runOnUiThread {
                    showStatus("Securely paired with ${payload.serviceName}. Your session token stays in memory.")
                    scanButton.text = "Pair another device"
                    scanBusy.set(true)
                }
            } catch (error: Exception) {
                runOnUiThread {
                    scanBusy.set(false)
                    showStatus(error.message ?: "Secure pairing failed.")
                }
            }
        }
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

    private fun normalizeFingerprint(value: String): String =
        value.replace(":", "").replace(" ", "").uppercase()

    private fun showStatus(message: String) {
        if (::statusText.isInitialized) statusText.text = message
    }

    private fun stopServiceDiscovery() {
        discoveryTimeout?.let(mainHandler::removeCallbacks)
        discoveryTimeout = null
        val listener = discoveryListener ?: return
        discoveryListener = null
        try {
            nsdManager.stopServiceDiscovery(listener)
        } catch (_: IllegalArgumentException) {
            // The system may already have stopped this discovery session.
        }
    }

    override fun onDestroy() {
        stopServiceDiscovery()
        if (::cameraExecutor.isInitialized) cameraExecutor.shutdown()
        if (::networkExecutor.isInitialized) networkExecutor.shutdown()
        if (::scanner.isInitialized) scanner.close()
        super.onDestroy()
    }

    private data class PairingPayload(
        val serviceName: String,
        val port: Int,
        val code: String,
        val expiresAtUnixMs: Long,
        val certificate: X509Certificate,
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
            if (!fingerprint.equals(expectedFingerprint, ignoreCase = true) ||
                !leaf.encoded.contentEquals(pinnedCertificate.encoded)
            ) throw CertificateException("The host certificate does not match the QR code.")
        }

        override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf(pinnedCertificate)
    }

    companion object {
        private const val SERVICE_TYPE = "_airling._tcp."
    }
}
