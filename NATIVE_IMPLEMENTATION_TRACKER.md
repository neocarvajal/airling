# Airling Native Features — Implementation Tracker

Last updated: 2026-12-27
Scope: Native Airling capabilities (scrcpy is explicitly out of scope).

## Current milestone: Quick Connect

Goal: allow a previously paired Windows or Android device to connect securely to the other device, discover real capabilities, and support bidirectional file actions without repeating QR pairing.

### Phase 1 — Android inbound service
Status: **In progress — initial HTTPS listener implemented; pairing and transfer API pending**

- [x] Confirm Android currently advertises mDNS presence only; its current announcement is not a transfer endpoint.
- [x] Confirm Android already has an encrypted persistent session store backed by Android Keystore.
- [x] Confirm the existing Windows/Node host contract: HTTPS, one-time six-digit pairing code, bearer session token, authenticated transfers, and WebSocket events.
- [x] Define initial listener lifecycle: start while the app is foregrounded, bind on an ephemeral LAN port, and stop on activity pause. Background/foreground-service operation, screen-off behavior, and network-change recovery remain pending.
- [x] Add an Android Keystore-backed P-256 TLS identity with a stable public certificate and SHA-256 fingerprint helper (physical-device validation pending).
- [ ] Implement one-time pairing code creation/claim, expiry, rate limiting, token hashing, and revocation.
- [ ] Implement authenticated transfer list, upload, download, integrity verification, and event stream compatible with the current protocol.
- [ ] Add Android-side host UI for pairing/acceptance and transfer consent.
- [ ] Add tests for certificate stability, pairing expiry/replay/rate limits, authorization, and server lifecycle.
- [ ] Build and test on a physical Android device before marking complete.

### Phase 2 — Capability-aware mDNS
Status: **Pending**

- [ ] Advertise HTTPS and API paths only while the Android inbound service is actually running.
- [ ] Publish the real bound port and protocol metadata; do not advertise the placeholder port as a working endpoint.
- [ ] Ensure service removal on shutdown and recovery after Wi-Fi/network changes.
- [ ] Update Windows discovery to distinguish presence-only devices from connectable Airling hosts.
- [ ] Test duplicate service names, multiple addresses, stale records, and incompatible protocol versions.

### Phase 3 — Windows Quick Connect
Status: **Pending**

- [ ] Add explicit connect action for a discovered, compatible Android host.
- [ ] Verify the Android certificate fingerprint during the pairing ceremony; never bypass certificate checks.
- [ ] Claim the one-time pairing code and establish the authenticated session.
- [ ] Reuse existing transfer/event clients where protocol-compatible.
- [ ] Keep existing Android → Windows transfer flow unchanged.

### Phase 4 — Persistent Windows sessions
Status: **Pending**

- [ ] Store tokens and pinned certificate material using Windows-protected credential storage.
- [ ] Persist only the minimum device metadata needed for rediscovery.
- [ ] Restore sessions on startup and reconnect only after certificate and token validation.
- [ ] Handle revoked/expired sessions and provide an explicit forget-device action.

### Phase 5 — End-to-end validation
Status: **Pending**

- [ ] Android → Windows transfer regression.
- [ ] Windows → Android transfer.
- [ ] Pair once, restart both apps, reconnect without QR.
- [ ] Wi-Fi change, sleep/resume, host unavailable, and server restart.
- [ ] Invalid certificate, expired/replayed pairing code, revoked token, and rate-limit tests.
- [ ] Verify no transfer, Nearby, QR, or Store packaging regressions.

## Follow-on native roadmap

| Priority | Feature | Status | Dependency |
| --- | --- | --- | --- |
| 1 | Quick Connect | In progress | Phases 1–5 |
| 2 | Clipboard Sync | Pending | Authenticated bidirectional session |
| 3 | Request Files | Pending | Quick Connect + transfer consent |
| 4 | Device Presence | Pending | Capability-aware mDNS + session state |
| 5 | Find My Device | Pending | Presence + explicit user permissions |
| 6 | Notification Bridge | Backlog | Stable session, permissions, privacy controls |

## Engineering constraints

- Keep scrcpy separate; it is documented for a future version and is not part of this native milestone.
- Do not change the existing transfer protocol or QR flow unless compatibility requires a deliberate, tested change.
- Discovery is not authentication. Never treat an mDNS record as proof of identity.
- No silent pairing, permission bypass, or background behavior that Android does not support.
- Do not advertise a service until its endpoint is listening and ready.
- Keep secrets out of logs and persistent storage in plaintext.
- Preserve the current Microsoft Store 0.1.10 submission; do not bump the app version or rebuild release packages until the user decides the submission path.
- Build Android APK only after a meaningful Android implementation batch is ready for device testing. Build Windows only when Windows code changes need validation.

## Decision log

- 2026-12-27: Confirmed Android currently advertises presence only; it does not host the HTTPS transfer API.
- 2026-12-27: Confirmed Android already stores its outbound Windows pairing session with Android Keystore. This does not provide an inbound Android host service.
- 2026-12-27: Phase 1 must establish the Android HTTPS host and pairing contract before Windows Quick Connect can be completed.\n- 2026-12-27: Added the Android Keystore-backed TLS identity primitive.\n- 2026-12-27: Added an initial NanoHTTPD HTTPS listener exposing only `/health`; it starts while MainActivity is resumed and stops on pause. It is deliberately not advertised through mDNS because pairing and transfer routes are not implemented yet.
