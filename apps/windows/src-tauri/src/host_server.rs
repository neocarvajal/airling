use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    net::{TcpStream, UdpSocket},
    sync::Mutex,
    thread,
    time::Duration,
};
use native_tls::TlsConnector;
use qrcodegen::{QrCode, QrCodeEcc};
use tauri::{AppHandle, Emitter, Manager, State};

pub struct EmbeddedServerState {
    child: Mutex<Option<Child>>,
    last_error: Mutex<Option<String>>,
    sharing_enabled: Mutex<bool>,
    discoverable: Mutex<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostPreferences {
    sharing_enabled: bool,
    discoverable: bool,
}

impl Default for EmbeddedServerState {
    fn default() -> Self {
        Self {
            child: Mutex::new(None),
            last_error: Mutex::new(None),
            sharing_enabled: Mutex::new(true),
            discoverable: Mutex::new(true),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPairingInfo {
    pub code: String,
    pub expires_in_seconds: u64,
    pub verification_code: String,
    pub host_address: String,
    pub fingerprint_sha256: String,
    pub qr_svg: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PairingQrPayload<'a> {
    kind: &'static str,
    protocol_version: &'static str,
    service_name: &'static str,
    host_address: &'a str,
    port: u16,
    scheme: &'static str,
    http_path: &'static str,
    events_path: &'static str,
    code: &'a str,
    expires_at_unix_ms: u128,
    fingerprint_sha256: &'a str,
}


fn served_host_certificate_der() -> Result<Vec<u8>, String> {
    let address = "127.0.0.1:4318".parse()
        .map_err(|_| "The local Airling server address is invalid.".to_string())?;
    let tcp = TcpStream::connect_timeout(&address, Duration::from_secs(5))
        .map_err(|_| "The local Airling HTTPS server is not ready.".to_string())?;
    tcp.set_read_timeout(Some(Duration::from_secs(5))).ok();
    tcp.set_write_timeout(Some(Duration::from_secs(5))).ok();
    let connector = TlsConnector::builder()
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|_| "Could not inspect the local Airling TLS certificate.".to_string())?;
    let tls = connector.connect("localhost", tcp)
        .map_err(|_| "Could not read the certificate served by Airling.".to_string())?;
    let certificate = tls.peer_certificate()
        .map_err(|_| "The local Airling server did not provide a TLS certificate.".to_string())?
        .ok_or_else(|| "The local Airling server did not provide a TLS certificate.".to_string())?;
    certificate.to_der()
        .map_err(|_| "The served Airling TLS certificate could not be encoded.".to_string())
}

fn local_lan_ipv4() -> Result<String, String> {
    // UDP connect selects the active outbound interface without sending a packet.
    let socket = UdpSocket::bind("0.0.0.0:0")
        .map_err(|_| "Could not inspect the local network address.".to_string())?;
    socket.connect("8.8.8.8:80")
        .map_err(|_| "Connect this PC to the same Wi-Fi or local network as your phone.".to_string())?;
    let address = socket.local_addr()
        .map_err(|_| "Could not determine this PC's local IP address.".to_string())?
        .ip();
    match address {
        std::net::IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Ok(ip.to_string()),
        _ => Err("Could not determine a usable local IPv4 address for this PC.".into()),
    }
}

fn pairing_qr_svg(payload: &str) -> Result<String, String> {
    let qr = QrCode::encode_text(payload, QrCodeEcc::Low)
        .map_err(|_| "The secure pairing QR payload is too large to encode.".to_string())?;
    let size = qr.size();
    let quiet_zone = 4;
    let mut path = String::new();

    for y in 0..size {
        for x in 0..size {
            if qr.get_module(x, y) {
                path.push_str(&format!("M{x},{y}h1v1h-1z"));
            }
        }
    }

    let dimension = size + quiet_zone * 2;
    Ok(format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 {dimension} {dimension}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><path transform="translate({quiet_zone} {quiet_zone})" fill="#101820" d="{path}"/></svg>"##
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairingStartResponse {
    code: String,
    expires_in_seconds: u64,
    expires_at_unix_ms: u64,
}

#[tauri::command]
pub async fn create_host_pairing() -> Result<HostPairingInfo, String> {
    // This intentionally bypasses certificate validation only for the fixed loopback
    // endpoint owned by this desktop process. Remote device connections still validate
    // the host certificate normally in the pairing and transfer commands.
    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|error| format!("Could not prepare the local pairing request: {error}"))?;
    let response = client
        .post("https://127.0.0.1:4318/api/pairing/start")
        .send()
        .await
        .map_err(|_| "The local Airling server is not ready. Wait a moment and try again.".to_string())?;
    if !response.status().is_success() {
        return Err(format!("The local Airling server could not create a pairing code (HTTP {}).", response.status()));
    }
    let pairing: PairingStartResponse = response
        .json()
        .await
        .map_err(|_| "The local Airling server returned an invalid pairing response.".to_string())?;
    if pairing.code.len() != 6
        || !pairing.code.bytes().all(|byte| byte.is_ascii_digit())
        || pairing.expires_in_seconds == 0
        || pairing.expires_in_seconds > 180
        || pairing.expires_at_unix_ms == 0
    {
        return Err("The local Airling server returned invalid pairing-code details.".into());
    }

    // Fingerprint the certificate actually presented by the running HTTPS server.
    // This avoids stale or mismatched PEM files producing an unusable QR code.
    let served_certificate_der = served_host_certificate_der()?;
    let fingerprint = Sha256::digest(&served_certificate_der);
    let fingerprint_sha256 = fingerprint.iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(":");
    let verification_number = u32::from_be_bytes([fingerprint[0], fingerprint[1], fingerprint[2], fingerprint[3]]) % 1_000_000;
    let verification_code = format!("{verification_number:06}");

    let expires_at_unix_ms = u128::from(pairing.expires_at_unix_ms);

    let host_address = local_lan_ipv4()?;
    let qr_payload = PairingQrPayload {
        kind: "airling.pairing",
        protocol_version: "1",
        service_name: "Airling Windows",
        host_address: &host_address,
        port: 4318,
        scheme: "https",
        http_path: "/api/transfers",
        events_path: "/api/events",
        code: &pairing.code,
        expires_at_unix_ms,
        fingerprint_sha256: &fingerprint_sha256,
    };
    let qr_json = serde_json::to_string(&qr_payload)
        .map_err(|_| "Could not prepare the secure pairing QR payload.".to_string())?;
    let qr_svg = pairing_qr_svg(&qr_json)?;

    Ok(HostPairingInfo {
        code: pairing.code,
        expires_in_seconds: pairing.expires_in_seconds,
        verification_code,
        host_address,
        fingerprint_sha256,
        qr_svg,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedServerStatus {
    pub status: String,
    pub message: Option<String>,
    pub enabled: bool,
    pub discoverable: bool,
}


fn preferences_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    Ok(directory.join("host-settings.json"))
}

fn persist_host_preferences(app: &AppHandle, sharing_enabled: bool, discoverable: bool) -> Result<(), String> {
    let path = preferences_path(app)?;
    let directory = path.parent().ok_or_else(|| "Could not locate the host settings directory.".to_string())?;
    fs::create_dir_all(directory).map_err(|error| format!("Could not create host settings directory: {error}"))?;
    let content = serde_json::to_vec_pretty(&HostPreferences { sharing_enabled, discoverable })
        .map_err(|error| format!("Could not serialize host settings: {error}"))?;
    let mut file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&path)
        .map_err(|error| format!("Could not open host settings: {error}"))?;
    file.write_all(&content).map_err(|error| format!("Could not write host settings: {error}"))?;
    file.sync_all().map_err(|error| format!("Could not save host settings: {error}"))
}

pub fn load_host_preferences(app: &AppHandle) -> Result<(), String> {
    let path = preferences_path(app)?;
    let preferences = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice::<HostPreferences>(&bytes).unwrap_or(HostPreferences {
            sharing_enabled: true,
            discoverable: true,
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => HostPreferences {
            sharing_enabled: true,
            discoverable: true,
        },
        Err(error) => return Err(format!("Could not read Airling host settings: {error}")),
    };
    let state = app.state::<EmbeddedServerState>();
    *state.sharing_enabled.lock().map_err(|_| "Could not access host settings.".to_string())? = preferences.sharing_enabled;
    *state.discoverable.lock().map_err(|_| "Could not access host settings.".to_string())? = preferences.discoverable;
    Ok(())
}

fn runtime_directory(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    {
        let _ = app;
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"))
    }

    #[cfg(not(debug_assertions))]
    {
        app.path()
            .resource_dir()
            .map_err(|error| format!("Could not locate Airling application resources: {error}"))
    }
}

fn emit_status(app: &AppHandle, status: &str, message: Option<String>) {
    let _ = app.emit(
        "airling-host-server-status",
        EmbeddedServerStatus {
            status: status.to_string(),
            message,
            enabled: app.state::<EmbeddedServerState>().sharing_enabled.lock().map(|value| *value).unwrap_or(false),
            discoverable: app.state::<EmbeddedServerState>().discoverable.lock().map(|value| *value).unwrap_or(false),
        },
    );
}

pub fn start_embedded_server(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<EmbeddedServerState>();
    if !state.sharing_enabled.lock().map(|value| *value).unwrap_or(false) {
        emit_status(app, "stopped", None);
        return Ok(());
    }
    let mut child_slot = state
        .child
        .lock()
        .map_err(|_| "Could not access the embedded server state.".to_string())?;

    if let Some(child) = child_slot.as_mut() {
        match child.try_wait() {
            Ok(None) => {
                let certificate_ready = app.path().app_data_dir()
                    .ok()
                    .map(|directory| directory.join("transfers").join("tls").join("server-cert.pem").is_file())
                    .unwrap_or(false);
                emit_status(app, if certificate_ready { "running" } else { "starting" }, None);
                return Ok(());
            }
            Ok(Some(_)) => *child_slot = None,
            Err(error) => {
                let message = format!("Could not inspect the embedded server process: {error}");
                emit_status(app, "error", Some(message.clone()));
                return Err(message);
            }
        }
    }

    let resources = runtime_directory(app)?;
    let node_executable = resources.join("node.exe");
    let server_directory = resources.join("airling-server");
    let server_entry = server_directory.join("src").join("server.mjs");

    if !node_executable.is_file() || !server_entry.is_file() {
        let message = "The embedded Airling server runtime is missing. Rebuild the desktop app after preparing its runtime resources.".to_string();
        if let Ok(mut last_error) = state.last_error.lock() {
            *last_error = Some(message.clone());
        }
        emit_status(app, "error", Some(message.clone()));
        return Err(message);
    }

    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    let storage_directory = app_data.join("transfers");
    fs::create_dir_all(&storage_directory)
        .map_err(|error| format!("Could not create Airling transfer storage: {error}"))?;

    let log_path = app_data.join("server.log");
    let stdout = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|error| format!("Could not open the Airling server log: {error}"))?;
    let stderr = stdout
        .try_clone()
        .map_err(|error| format!("Could not prepare the Airling server log: {error}"))?;

    let mut command = Command::new(&node_executable);
    command
        .arg(&server_entry)
        .current_dir(&server_directory)
        .env("AIRLING_HOST", "0.0.0.0")
        .env("AIRLING_PORT", "4318")
        .env("AIRLING_STORAGE_DIR", &storage_directory)
        .env(
            "AIRLING_MDNS",
            if state.discoverable.lock().map(|value| *value).unwrap_or(true) { "true" } else { "false" },
        )
        .env("AIRLING_DEVICE_NAME", "Airling Windows")
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr));

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }

    match command.spawn() {
        Ok(child) => {
            *child_slot = Some(child);
            if let Ok(mut last_error) = state.last_error.lock() {
                *last_error = None;
            }
            drop(child_slot);
            emit_status(app, "starting", None);

            let monitor_app = app.clone();
            thread::spawn(move || {
                for _ in 0..40 {
                    thread::sleep(Duration::from_millis(250));
                    let monitor_state = monitor_app.state::<EmbeddedServerState>();
                    let mut child_slot = match monitor_state.child.lock() {
                        Ok(value) => value,
                        Err(_) => return,
                    };
                    let Some(child) = child_slot.as_mut() else {
                        return;
                    };
                    match child.try_wait() {
                        Ok(Some(exit_status)) => {
                            *child_slot = None;
                            let message = format!("The embedded Airling server exited during startup ({exit_status}). Check the server.log file in Airling application data.");
                            if let Ok(mut last_error) = monitor_state.last_error.lock() {
                                *last_error = Some(message.clone());
                            }
                            emit_status(&monitor_app, "error", Some(message));
                            return;
                        }
                        Err(error) => {
                            let message = format!("Could not inspect the embedded Airling server: {error}");
                            emit_status(&monitor_app, "error", Some(message));
                            return;
                        }
                        Ok(None) => {}
                    }
                    drop(child_slot);

                    if TcpStream::connect_timeout(
                        &"127.0.0.1:4318".parse().expect("valid loopback socket address"),
                        Duration::from_millis(300),
                    ).is_ok() {
                        emit_status(&monitor_app, "running", None);
                        return;
                    }
                }

                let message = "The embedded Airling server did not become ready within 10 seconds. Check the server.log file in Airling application data.".to_string();
                if let Ok(mut last_error) = monitor_app.state::<EmbeddedServerState>().last_error.lock() {
                    *last_error = Some(message.clone());
                }
                emit_status(&monitor_app, "error", Some(message));
            });
            Ok(())
        }
        Err(error) => {
            let message = format!("Could not start the embedded Airling server: {error}");
            if let Ok(mut last_error) = state.last_error.lock() {
                *last_error = Some(message.clone());
            }
            emit_status(app, "error", Some(message.clone()));
            Err(message)
        }
    }
}

pub fn stop_embedded_server(app: &AppHandle) {
    let state = app.state::<EmbeddedServerState>();
    if let Ok(mut child_slot) = state.child.lock() {
        if let Some(mut child) = child_slot.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    emit_status(app, "stopped", None);
}

#[tauri::command]
pub fn read_host_server_log_tail(app: AppHandle, max_lines: Option<usize>) -> Result<String, String> {
    let app_data = app.path().app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    let log_path = app_data.join("server.log");
    let mut file = match fs::File::open(&log_path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok("No server log is available yet. Start file sharing and try again.".into());
        }
        Err(error) => return Err(format!("Could not open the Airling server log: {error}")),
    };

    const MAX_LOG_BYTES: u64 = 64 * 1024;
    let file_length = file.metadata()
        .map_err(|error| format!("Could not inspect the Airling server log: {error}"))?
        .len();
    let start = file_length.saturating_sub(MAX_LOG_BYTES);
    file.seek(SeekFrom::Start(start))
        .map_err(|error| format!("Could not read the Airling server log: {error}"))?;
    let mut bytes = Vec::with_capacity((file_length - start).min(MAX_LOG_BYTES) as usize);
    file.take(MAX_LOG_BYTES).read_to_end(&mut bytes)
        .map_err(|error| format!("Could not read the Airling server log: {error}"))?;
    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    if start > 0 {
        if let Some(first_newline) = text.find('\n') {
            text = text[first_newline + 1..].to_string();
        } else {
            text.clear();
        }
    }

    let line_limit = max_lines.unwrap_or(120).clamp(1, 200);
    let lines: Vec<&str> = text.lines().collect();
    let tail = lines.iter().rev().take(line_limit).rev().copied().collect::<Vec<_>>().join("\n");
    Ok(if tail.is_empty() { "The server log is currently empty.".into() } else { tail })
}

#[tauri::command]
pub fn get_host_server_status(
    app: AppHandle,
    state: State<'_, EmbeddedServerState>,
) -> EmbeddedServerStatus {
    let mut status = "stopped";
    if let Ok(mut child_slot) = state.child.lock() {
        if let Some(child) = child_slot.as_mut() {
            match child.try_wait() {
                Ok(None) => {
                    // The child process can exist before Node has finished provisioning
                    // its persistent TLS certificate and opened the HTTPS listener.
                    // Do not announce readiness until the certificate is on disk.
                    let certificate_ready = app.path().app_data_dir()
                        .ok()
                        .map(|directory| directory.join("transfers").join("tls").join("server-cert.pem").is_file())
                        .unwrap_or(false);
                    status = if certificate_ready { "running" } else { "starting" };
                }
                Ok(Some(_)) => {
                    *child_slot = None;
                }
                Err(_) => status = "error",
            }
        }
    }

    let message = state.last_error.lock().ok().and_then(|value| value.clone());
    if message.is_some() && status == "stopped" {
        status = "error";
    }
    EmbeddedServerStatus {
        status: status.to_string(),
        message,
        enabled: state.sharing_enabled.lock().map(|value| *value).unwrap_or(false),
        discoverable: state.discoverable.lock().map(|value| *value).unwrap_or(false),
    }
}


async fn local_host_control_request(path: &str, body: Option<serde_json::Value>) -> Result<reqwest::Response, String> {
    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|error| format!("Could not prepare the local host-control request: {error}"))?;
    let mut request = client.post(format!("https://127.0.0.1:4318{path}"));
    if let Some(value) = body {
        request = request.json(&value);
    }
    request.send().await.map_err(|_| "The local Airling service is not responding.".to_string())
}

async fn stop_embedded_server_gracefully(app: &AppHandle) -> Result<(), String> {
    let _ = local_host_control_request("/api/host/shutdown", None).await?;
    let state = app.state::<EmbeddedServerState>();
    for _ in 0..200 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let mut child_slot = state.child.lock().map_err(|_| "Could not access the embedded server state.".to_string())?;
        if let Some(child) = child_slot.as_mut() {
            match child.try_wait() {
                Ok(Some(_)) => {
                    *child_slot = None;
                    emit_status(app, "stopped", None);
                    return Ok(());
                }
                Ok(None) => {}
                Err(error) => return Err(format!("Could not inspect the embedded server process: {error}")),
            }
        } else {
            emit_status(app, "stopped", None);
            return Ok(());
        }
    }
    let mut child_slot = state.child.lock().map_err(|_| "Could not access the embedded server state.".to_string())?;
    if let Some(mut child) = child_slot.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    emit_status(app, "stopped", None);
    Ok(())
}

#[tauri::command]
pub async fn set_host_server_enabled(app: AppHandle, enabled: bool) -> Result<EmbeddedServerStatus, String> {
    let state = app.state::<EmbeddedServerState>();
    let discoverable = state.discoverable.lock().map_err(|_| "Could not access host settings.".to_string()).map(|value| *value)?;
    persist_host_preferences(&app, enabled, discoverable)?;
    *state.sharing_enabled.lock().map_err(|_| "Could not access host settings.".to_string())? = enabled;

    if enabled {
        start_embedded_server(&app)?;
    } else {
        let is_running = state.child.lock().map_err(|_| "Could not access the embedded server state.".to_string())?
            .as_mut().map(|child| child.try_wait().map(|status| status.is_none()).unwrap_or(false))
            .unwrap_or(false);
        if is_running {
            stop_embedded_server_gracefully(&app).await?;
        } else {
            emit_status(&app, "stopped", None);
        }
    }
    Ok(get_host_server_status(app.clone(), app.state::<EmbeddedServerState>()))
}

#[tauri::command]
pub async fn set_host_discoverable(app: AppHandle, enabled: bool) -> Result<EmbeddedServerStatus, String> {
    let state = app.state::<EmbeddedServerState>();
    let is_running = state.child.lock().map_err(|_| "Could not access the embedded server state.".to_string())?
        .as_mut().map(|child| child.try_wait().map(|status| status.is_none()).unwrap_or(false))
        .unwrap_or(false);

    if is_running {
        let response = local_host_control_request(
            "/api/host/discovery",
            Some(serde_json::json!({ "enabled": enabled })),
        ).await?;
        if !response.status().is_success() {
            return Err(format!("Could not update local network visibility (HTTP {}).", response.status()));
        }
    }
    let sharing_enabled = state.sharing_enabled.lock().map_err(|_| "Could not access the host settings.".to_string()).map(|value| *value)?;
    persist_host_preferences(&app, sharing_enabled, enabled)?;
    *state.discoverable.lock().map_err(|_| "Could not access the host settings.".to_string())? = enabled;
    let status = get_host_server_status(app.clone(), state);
    emit_status(&app, &status.status, status.message.clone());
    Ok(status)
}


#[cfg(test)]
mod pairing_qr_tests {
    use super::*;

    #[test]
    fn pairing_qr_svg_is_a_standalone_scannable_image() {
        let svg = pairing_qr_svg(
            r#"{"kind":"airling.pairing","protocolVersion":"1","serviceName":"Airling Windows","code":"012345"}"#,
        )
        .expect("valid pairing payload should encode");

        assert!(svg.starts_with("<svg "));
        assert!(svg.contains("viewBox="));
        assert!(svg.contains("<rect"));
        assert!(svg.contains("<path"));
        assert!(svg.ends_with("</svg>"));
    }

    #[test]
    fn pairing_qr_payload_contains_only_public_pairing_material() {
        let payload = PairingQrPayload {
            kind: "airling.pairing",
            protocol_version: "1",
            service_name: "Airling Windows",
            port: 4318,
            scheme: "https",
            http_path: "/api/transfers",
            events_path: "/api/events",
            code: "012345",
            expires_at_unix_ms: 1_800_000_000_000,
            fingerprint_sha256: "AA:BB:CC",
        };
        let value = serde_json::to_value(payload).expect("payload should serialize");

        assert_eq!(value["kind"], "airling.pairing");
        assert_eq!(value["protocolVersion"], "1");
        assert_eq!(value["serviceName"], "Airling Windows");
        assert_eq!(value["port"], 4318);
        assert_eq!(value["scheme"], "https");
        assert_eq!(value["code"], "012345");
        assert_eq!(value["fingerprintSha256"], "AA:BB:CC");
        assert!(value.get("privateKey").is_none());
    }
}
