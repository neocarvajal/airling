# Android Client

The Android client is a native Kotlin application for secure local file transfers with the Airling Windows host. QR pairing remains the fastest path. If scanning is unavailable, enter the six-digit backup code, let Airling retrieve the host certificate, and compare the six-digit security number shown on both devices before confirming. Certificate copying is not required.

## First launch and pairing

On first launch, Airling explains the same-Wi-Fi requirement and requests camera access. Once permission is granted, the camera preview and QR analyzer start automatically; the user does not need to press a separate scan button. Keep the Windows pairing QR inside the on-screen frame until Airling recognizes it.

If the camera cannot read the QR, use any of the alternative pairing paths:

1. Tap **Find nearby Airling devices** on Android and select the Windows host when it appears. This uses local mDNS discovery and does not pair by itself.
2. If discovery is unavailable, enter the Windows PC's local IP address or host name in the optional address field.
3. On Windows, expand **Pair a new device**, generate a fresh QR/code, and expand the manual pairing details if needed.
4. Enter the six-digit backup code in Android.
5. Compare the six-digit security number shown in Android with the number displayed by Windows.
6. Confirm only when both numbers match. Airling then pins the retrieved certificate and completes pairing.
7. Keep both devices on the same local network. The code is single-use and expires after two minutes.

The code is short-lived. Generate a fresh pairing QR/code on Windows if it expires. The certificate is public and may be copied; never share the server private key.

After pairing, Airling securely stores the bearer token and pinned certificate using AES-GCM backed by a non-exportable Android Keystore key. It reconnects automatically after app or PC restarts. A new QR scan is needed only after unlinking/revoking the pairing, reinstalling, or clearing app data.

## Security

The QR flow validates the payload type, protocol version, expiry, certificate encoding, and SHA-256 fingerprint. The manual flow discovers the Airling service through Android Network Service Discovery, retrieves its TLS certificate for a one-time identity comparison, and displays a short verification number derived from the certificate SHA-256 digest. The user must compare that number with the Windows display before the app pins the certificate and claims the one-time code over HTTPS. The temporary certificate retrieval is not trusted for pairing by itself; the comparison is required before the pinned HTTPS claim.

The OkHttp default hostname verifier remains enabled. The custom trust manager pins the exact certificate and checks its validity period; TLS hostname verification separately checks the certificate SAN against the discovered IPv4 address. mDNS is discovery only and is never treated as authentication.

The QR contains only public pairing material and a short-lived code. It never contains the host private key.

## Transfers

The Android client supports authenticated transfer listing, streaming file uploads, and verified streaming downloads. The Available to receive switch controls the live event connection and its setting persists. After selecting a file, the user can swipe it upward with a velocity-based launch gesture; a conventional Send a file action remains available. Incoming Windows transfers trigger a highlighted arrival row and automatic refresh. The WebSocket reconnects after interruptions and closes when the activity is destroyed. Background transfer delivery after the app is fully stopped remains a future milestone.

Uploads calculate SHA-256 before sending and the host response is checked against the original file metadata. Downloads are written to a temporary file and checked for the advertised size and SHA-256 before being copied to the user-selected destination.

## Development

Open this directory in Android Studio or build it with Gradle 8.11.1 and JDK 17:

    gradle --no-daemon assembleDebug
