# Android Client

The Android client is a native Kotlin application for secure local file transfers with the Airling Windows host.

## First launch and pairing

On first launch, Airling explains the same-Wi-Fi requirement and requests camera access. Once permission is granted, the camera preview and QR analyzer start automatically; the user does not need to press a separate scan button. Keep the Windows pairing QR inside the on-screen frame until Airling recognizes it.

If the camera cannot read the QR, use the manual fallback:

1. Expand **Manual pairing and certificate details** in the Windows pairing panel.
2. Copy the six-digit backup code and the public TLS certificate.
3. Enter the code and paste the certificate in Android, then choose **Pair with code**.
4. Keep both devices on the same local network while Airling discovers and verifies the Windows host.

The code is short-lived. Generate a fresh pairing QR/code on Windows if it expires. The certificate is public and may be copied; never share the server private key.

After pairing, Airling securely stores the bearer token and pinned certificate using AES-GCM backed by a non-exportable Android Keystore key. It reconnects automatically after app or PC restarts. A new QR scan is needed only after unlinking/revoking the pairing, reinstalling, or clearing app data.

## Security

The QR and manual flows use the same protocol. Airling validates the payload type, protocol version, expiry, certificate encoding, and SHA-256 fingerprint. It discovers the matching Airling service through Android Network Service Discovery, validates service TXT metadata and port, then claims the one-time code over HTTPS using the supplied certificate as an explicit trust anchor.

The OkHttp default hostname verifier remains enabled. The custom trust manager pins the exact certificate and checks its validity period; TLS hostname verification separately checks the certificate SAN against the discovered IPv4 address. mDNS is discovery only and is never treated as authentication.

The QR contains only public pairing material and a short-lived code. It never contains the host private key.

## Transfers

The Android client supports authenticated transfer listing, streaming file uploads, and verified streaming downloads. The Available to receive switch controls the live event connection and its setting persists. After selecting a file, the user can swipe it upward with a velocity-based launch gesture; a conventional Send a file action remains available. Incoming Windows transfers trigger a highlighted arrival row and automatic refresh. The WebSocket reconnects after interruptions and closes when the activity is destroyed. Background transfer delivery after the app is fully stopped remains a future milestone.

Uploads calculate SHA-256 before sending and the host response is checked against the original file metadata. Downloads are written to a temporary file and checked for the advertised size and SHA-256 before being copied to the user-selected destination.

## Development

Open this directory in Android Studio or build it with Gradle 8.11.1 and JDK 17:

    gradle --no-daemon assembleDebug
