mod host_server;
use futures_util::{SinkExt, StreamExt};
use mdns_sd::{ServiceDaemon, ServiceEvent};
use native_tls::{Certificate as TlsCertificate, TlsConnector as NativeTlsConnector};
use reqwest::Client;
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

static LAST_REMOTE_CLIPBOARD: OnceLock<Mutex<Option<String>>> = OnceLock::new();

static EDGE_AURA_GENERATION: AtomicU64 = AtomicU64::new(0);
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tokio_tungstenite::{connect_async_tls_with_config, tungstenite::{client::IntoClientRequest, http::header::{HeaderValue, SEC_WEBSOCKET_PROTOCOL}, Message}, Connector};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use tokio_util::{io::ReaderStream, sync::CancellationToken};
use std::net::{IpAddr, TcpStream};
use std::path::PathBuf;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

const SERVICE_TYPE: &str = "_airling._tcp.local.";
const PROTOCOL_VERSION: &str = "1";
const HTTP_PATH: &str = "/api/transfers";
const EVENTS_PATH: &str = "/api/events";
const MAX_DISCOVERY_TIMEOUT_MS: u64 = 12_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveredServer {
    service_name: String,
    device_type: String,
    host: String,
    addresses: Vec<String>,
    port: u16,
    protocol_version: String,
    http_path: String,
    pairing_path: String,
    events_path: String,
    scheme: String,
    tls_fingerprint: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairingClaimResponse {
    token: String,
    token_type: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairingRequestCreated {
    request_id: String,
    poll_secret: String,
}

#[derive(Debug, Deserialize)]
struct PairingRequestStatus {
    status: String,
    token: Option<String>,
    #[serde(rename = "tokenType")]
    token_type: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PairingResult {
    token: String,
    certificate_pem: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransferMetadata {
    id: String,
    file_name: String,
    size: u64,
    sha256: String,
    created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActivityEntry {
    id: String,
    action: String,
    file_name: String,
    size: u64,
    occurred_at_ms: u128,
    transfer_id: Option<String>,
}

#[derive(Default)]
struct ActivityStore(Mutex<()>);

fn read_activity_entries(path: &PathBuf) -> Result<Vec<ActivityEntry>, String> {
    match fs::read_to_string(path) {
        Ok(content) => match serde_json::from_str(&content) {
            Ok(entries) => Ok(entries),
            Err(_) => {
                let timestamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(|_| "The system clock is invalid.".to_string())?
                    .as_millis();
                let backup = path.with_file_name(format!("activity.corrupt-{timestamp}.json"));
                fs::rename(path, backup)
                    .map_err(|_| "The damaged activity history could not be preserved.".to_string())?;
                Ok(Vec::new())
            }
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err("Could not read the Airling activity history.".into()),
    }
}

#[tauri::command]
fn list_activity(app: AppHandle, state: State<'_, ActivityStore>) -> Result<Vec<ActivityEntry>, String> {
    let _guard = state.0.lock()
        .map_err(|_| "Could not access the Airling activity history.".to_string())?;
    let app_data = app.path().app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    let path = app_data.join("activity.json");
    read_activity_entries(&path)
}

#[tauri::command]
fn record_activity(
    app: AppHandle,
    state: State<'_, ActivityStore>,
    action: String,
    file_name: String,
    size: u64,
    transfer_id: Option<String>,
) -> Result<(), String> {
    const ALLOWED_ACTIONS: &[&str] = &[
        "received_on_pc", "downloaded_to_pc", "saved_to_pc", "sent_to_device",
    ];
    if !ALLOWED_ACTIONS.contains(&action.as_str())
        || file_name.is_empty()
        || file_name.len() > 255
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name.chars().any(char::is_control)
        || size > 2 * 1024 * 1024 * 1024
        || transfer_id.as_ref().is_some_and(|id| id.len() > 64 || id.chars().any(char::is_control))
    {
        return Err("The activity record contains invalid metadata.".into());
    }
    let _guard = state.0.lock()
        .map_err(|_| "Could not access the Airling activity history.".to_string())?;
    let app_data = app.path().app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    fs::create_dir_all(&app_data)
        .map_err(|_| "Could not prepare the Airling activity history.".to_string())?;
    let path = app_data.join("activity.json");
    let mut entries = read_activity_entries(&path)?;
    if action == "received_on_pc" && transfer_id.as_ref().is_some_and(|id| {
        entries.iter().any(|entry| entry.action == action && entry.transfer_id.as_ref() == Some(id))
    }) {
        return Ok(());
    }
    let occurred_at_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "The system clock is invalid.".to_string())?
        .as_millis();
    let id = format!("{}-{}", occurred_at_ms, entries.len());
    entries.insert(0, ActivityEntry {
        id, action, file_name, size, occurred_at_ms, transfer_id,
    });
    entries.truncate(500);
    let serialized = serde_json::to_vec(&entries)
        .map_err(|_| "Could not encode the Airling activity history.".to_string())?;
    fs::write(&path, serialized)
        .map_err(|_| "Could not save the Airling activity history.".to_string())?;
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransferListResponse {
    protocol_version: String,
    transfers: Vec<TransferMetadata>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadResponse {
    protocol_version: String,
    transfer: TransferMetadata,
}
fn is_local_address(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        IpAddr::V6(ip) => {
            ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()
        }
    }
}

fn local_host_certificate_pem(app: &AppHandle) -> Result<String, String> {
    let app_data = app.path().app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    let path = app_data.join("transfers").join("tls").join("server-cert.pem");
    let certificate_pem = fs::read_to_string(path)
        .map_err(|_| "The local Airling TLS certificate is not available.".to_string())?;
    if certificate_pem.len() > 32_768 {
        return Err("The local Airling TLS certificate is too large.".into());
    }
    TlsCertificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The local Airling TLS certificate is invalid.".to_string())?;
    Ok(certificate_pem)
}

fn pairing_base_url(server: &DiscoveredServer) -> Result<String, String> {
    if server.protocol_version != PROTOCOL_VERSION
        || server.http_path != HTTP_PATH
        || server.port == 0
    {
        return Err("The selected device advertises an incompatible Airling service.".into());
    }

    let address = server
        .addresses
        .iter()
        .filter_map(|value| value.parse::<IpAddr>().ok())
        .find(|address| is_local_address(*address))
        .ok_or_else(|| "The selected device has no valid private network address.".to_string())?;

    let authority = match address {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => format!("[{ip}]"),
    };

    let scheme = match server.scheme.as_str() {
        "https" => "https",
        "http" => "http",
        _ => return Err("The selected device advertises an unsupported transport.".into()),
    };

    Ok(format!("{scheme}://{authority}:{}", server.port))
}

#[tauri::command]
async fn discover_airling_servers(timeout_ms: Option<u64>) -> Result<Vec<DiscoveredServer>, String> {
    tokio::task::spawn_blocking(move || discover_airling_servers_blocking(timeout_ms))
        .await
        .map_err(|_| "The nearby-device search could not be completed.".to_string())?
}

fn discover_airling_servers_blocking(timeout_ms: Option<u64>) -> Result<Vec<DiscoveredServer>, String> {
    let timeout = timeout_ms
        .unwrap_or(9_000)
        .clamp(500, MAX_DISCOVERY_TIMEOUT_MS);

    let daemon = ServiceDaemon::new()
        .map_err(|error| format!("Could not start mDNS discovery: {error}"))?;

    let receiver = daemon
        .browse(SERVICE_TYPE)
        .map_err(|error| format!("Could not browse for Airling devices: {error}"))?;

    let deadline = Instant::now() + Duration::from_millis(timeout);
    let mut discovered = Vec::new();

    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match receiver.recv_timeout(remaining) {
            Ok(ServiceEvent::ServiceResolved(info)) => {
                // Android's NSD API follows the DNS-SD nine-character TXT
                // key limit. Accept compact keys and legacy long keys while
                // keeping discovery metadata untrusted until TLS pairing.
                let device_type = info.get_property_val_str("device")
                    .or_else(|| info.get_property_val_str("deviceType"));
                let app_state = info.get_property_val_str("state")
                    .or_else(|| info.get_property_val_str("appState"));
                if device_type != Some("android") || app_state != Some("running") {
                    continue;
                }
                let version = info.get_property_val_str("proto")
                    .or_else(|| info.get_property_val_str("protocolVersion"));
                if version != Some(PROTOCOL_VERSION) {
                    continue;
                }

                // Keep only addresses that can be reached on a local network.
                // Loopback addresses belong to this machine and are never useful
                // for connecting to a separately discovered device.
                let mut addresses: Vec<String> = info
                    .get_addresses()
                    .iter()
                    .filter(|address| match address.to_ip_addr() {
                        IpAddr::V4(ip) => ip.is_private(),
                        IpAddr::V6(ip) => ip.is_unique_local(),
                    })
                    .map(ToString::to_string)
                    .collect();
                addresses.sort_by_key(|address| {
                    address.parse::<IpAddr>().map(|ip| if ip.is_ipv4() { 0 } else { 1 }).unwrap_or(2)
                });
                addresses.dedup();

                if addresses.is_empty() || info.get_port() == 0 {
                    continue;
                }

                let service_name = info
                    .get_fullname()
                    .strip_suffix(SERVICE_TYPE)
                    .unwrap_or(info.get_fullname())
                    .to_string();

                let server = DiscoveredServer {
                    service_name,
                    device_type: "android".to_string(),
                    host: info.get_hostname().trim_end_matches('.').to_string(),
                    addresses,
                    port: info.get_port(),
                    protocol_version: version.unwrap_or_default().to_string(),
                    http_path: info.get_property_val_str("path").unwrap_or(HTTP_PATH).to_string(),
                    pairing_path: info.get_property_val_str("pair").unwrap_or("").to_string(),
                    events_path: info.get_property_val_str("events").unwrap_or("").to_string(),
                    scheme: info.get_property_val_str("scheme").unwrap_or("local").to_string(),
                    tls_fingerprint: info.get_property_val_str("fp").unwrap_or("").to_string(),
                };

                if let Some(index) = discovered
                    .iter()
                    .position(|existing: &DiscoveredServer| existing.service_name == server.service_name)
                {
                    for address in server.addresses {
                        if !discovered[index].addresses.contains(&address) {
                            discovered[index].addresses.push(address);
                        }
                    }
                    discovered[index].addresses.sort_by_key(|address| {
                        address.parse::<IpAddr>().map(|ip| if ip.is_ipv4() { 0 } else { 1 }).unwrap_or(2)
                    });
                } else {
                    discovered.push(server);
                }
            }
            Ok(_) => {}
            Err(mdns_sd::RecvTimeoutError::Timeout) => break,
            Err(error) => {
                let _ = daemon.shutdown();
                return Err(format!("mDNS discovery stopped unexpectedly: {error}"));
            }
        }
    }

    let _ = daemon.stop_browse(SERVICE_TYPE);
    let _ = daemon.shutdown();
    Ok(discovered)
}

#[tauri::command]
async fn claim_pairing(
    app: AppHandle,
    server: DiscoveredServer,
    code: String,
    verification_code: String,
) -> Result<PairingResult, String> {
    if code.len() != 6 || !code.chars().all(|character| character.is_ascii_digit()) {
        return Err("Enter the six-digit pairing code shown on the host device.".into());
    }
    if verification_code.len() != 6 || !verification_code.chars().all(|character| character.is_ascii_digit()) {
        return Err("Enter the six-digit security number shown on the host device.".into());
    }
    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") {
        return Err("This Airling host does not offer encrypted transport. Pairing is blocked.".into());
    }
    let address = server.addresses.iter().filter_map(|value| value.parse::<IpAddr>().ok())
        .find(|address| is_local_address(*address))
        .ok_or_else(|| "The selected device has no valid private network address.".to_string())?;
    let socket = std::net::SocketAddr::new(address, server.port);
    let tcp = TcpStream::connect_timeout(&socket, Duration::from_secs(5))
        .map_err(|_| "Could not reach the selected device on the local network.".to_string())?;
    tcp.set_read_timeout(Some(Duration::from_secs(5))).ok();
    tcp.set_write_timeout(Some(Duration::from_secs(5))).ok();
    let connector = NativeTlsConnector::builder().danger_accept_invalid_certs(true).build()
        .map_err(|error| format!("Could not inspect the host security certificate: {error}"))?;
    let tls = connector.connect(&address.to_string(), tcp)
        .map_err(|_| "Could not retrieve the host security identity.".to_string())?;
    let certificate = tls.peer_certificate()
        .map_err(|_| "The host did not provide a TLS certificate.".to_string())?
        .ok_or_else(|| "The host did not provide a TLS certificate.".to_string())?;
    let der = certificate.to_der().map_err(|_| "The host certificate could not be encoded.".to_string())?;
    let digest = Sha256::digest(&der);
    let number = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) % 1_000_000;
    if format!("{number:06}") != verification_code {
        return Err("The security numbers do not match. Cancel pairing and check both devices.".into());
    }
    let certificate_pem = local_host_certificate_pem(&app)?;
    let local_certificate = TlsCertificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The local host certificate is invalid.".to_string())?;
    if local_certificate.to_der().map_err(|_| "The local host certificate could not be encoded.".to_string())? != der {
        return Err("The discovered host certificate does not match this Airling installation.".into());
    }
    let trusted_certificate = reqwest::Certificate::from_der(&der)
        .map_err(|_| "The host certificate could not be used as a trust anchor.".to_string())?;
    let client = Client::builder().add_root_certificate(trusted_certificate)
        .timeout(Duration::from_secs(8)).build()
        .map_err(|error| format!("Could not create the pairing client: {error}"))?;
    let response = client.post(format!("{base_url}/api/pairing/claim"))
        .json(&serde_json::json!({ "code": code })).send().await
        .map_err(|_| "Could not reach the selected device. Check the local network.".to_string())?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 => "The pairing code is invalid or has expired.".into(),
            429 => "Too many attempts. Wait one minute before trying again.".into(),
            _ => format!("The host rejected pairing (HTTP {}).", response.status()),
        });
    }
    let pairing: PairingClaimResponse = response.json().await
        .map_err(|_| "The host returned an invalid pairing response.".to_string())?;
    if pairing.token.is_empty() || pairing.token_type != "Bearer" {
        return Err("The host returned an unsupported authentication response.".into());
    }
    Ok(PairingResult { token: pairing.token, certificate_pem })
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as usize;
        let second = chunk.get(1).copied().unwrap_or(0) as usize;
        let third = chunk.get(2).copied().unwrap_or(0) as usize;
        output.push(TABLE[first >> 2] as char);
        output.push(TABLE[((first & 0x03) << 4) | (second >> 4)] as char);
        if chunk.len() > 1 {
            output.push(TABLE[((second & 0x0f) << 2) | (third >> 6)] as char);
        } else {
            output.push('=');
        }
        if chunk.len() > 2 {
            output.push(TABLE[third & 0x3f] as char);
        } else {
            output.push('=');
        }
    }
    output
}

fn send_pinned_android_request(
    server: &DiscoveredServer,
    address: IpAddr,
    expected_fingerprint: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
    poll_secret: Option<&str>,
) -> Result<(u16, String, String), String> {
    let socket = std::net::SocketAddr::new(address, server.port);
    let tcp = TcpStream::connect_timeout(&socket, Duration::from_secs(5))
        .map_err(|_| "Could not reach the selected Android device on the local network.".to_string())?;
    tcp.set_read_timeout(Some(Duration::from_secs(8))).ok();
    tcp.set_write_timeout(Some(Duration::from_secs(8))).ok();
    let connector = NativeTlsConnector::builder()
        .danger_accept_invalid_certs(true)
        .danger_accept_invalid_hostnames(true)
        .build()
        .map_err(|error| format!("Could not create the pinned Android TLS connection: {error}"))?;
    let mut tls = connector.connect(&address.to_string(), tcp)
        .map_err(|_| "Could not establish a TLS connection to Android.".to_string())?;
    let certificate = tls.peer_certificate()
        .map_err(|_| "Android did not provide a TLS certificate.".to_string())?
        .ok_or_else(|| "Android did not provide a TLS certificate.".to_string())?;
    let der = certificate.to_der()
        .map_err(|_| "The Android TLS certificate could not be encoded.".to_string())?;
    let actual_fingerprint = Sha256::digest(&der).iter()
        .map(|byte| format!("{byte:02x}")).collect::<String>();
    if actual_fingerprint != expected_fingerprint {
        return Err("The Android TLS certificate does not match its mDNS identity. Pairing was blocked.".into());
    }
    let encoded_certificate = encode_base64(&der);
    let certificate_pem = format!(
        "-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n",
        encoded_certificate.as_bytes().chunks(64)
            .map(|line| std::str::from_utf8(line).unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\n")
    );

    let request_body = body.unwrap_or("");
    let host = match address {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => format!("[{ip}]"),
    };
    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}:{}\r\nAccept: application/json\r\nConnection: close\r\n",
        server.port
    );
    if !request_body.is_empty() {
        request.push_str("Content-Type: application/json\r\n");
        request.push_str(&format!("Content-Length: {}\r\n", request_body.as_bytes().len()));
    }
    if let Some(secret) = poll_secret {
        request.push_str(&format!("X-Airling-Pairing-Secret: {secret}\r\n"));
    }
    request.push_str("\r\n");
    request.push_str(request_body);
    tls.write_all(request.as_bytes())
        .map_err(|_| "Could not send the pairing request to Android.".to_string())?;
    tls.flush().map_err(|_| "Could not finish sending the pairing request.".to_string())?;
    let mut response_bytes = Vec::new();
    tls.read_to_end(&mut response_bytes)
        .map_err(|_| "Could not read Android's pairing response.".to_string())?;
    let response_text = String::from_utf8(response_bytes)
        .map_err(|_| "Android returned a non-text pairing response.".to_string())?;
    let (headers, response_body) = response_text.split_once("\r\n\r\n")
        .ok_or_else(|| "Android returned a malformed HTTP response.".to_string())?;
    let status = headers.lines().next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or_else(|| "Android returned an invalid HTTP status.".to_string())?;
    Ok((status, response_body.to_string(), certificate_pem))
}

fn request_android_pairing_blocking(
    server: DiscoveredServer,
    device_name: String,
    host_pairing: host_server::HostPairingInfo,
) -> Result<PairingResult, String> {
    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") {
        return Err("Nearby pairing requires encrypted HTTPS transport.".into());
    }
    let expected_fingerprint = server.tls_fingerprint.chars()
        .filter(|character| character.is_ascii_hexdigit())
        .collect::<String>()
        .to_ascii_lowercase();
    if expected_fingerprint.len() != 64 || server.pairing_path != "/api/pairing/request" {
        return Err("The Android device did not advertise a compatible secure pairing endpoint. Refresh Nearby Devices.".into());
    }
    let address = server.addresses.iter().filter_map(|value| value.parse::<IpAddr>().ok())
        .find(|address| is_local_address(*address))
        .ok_or_else(|| "The selected device has no valid private network address.".to_string())?;
    let discovered_device_name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or(device_name);
    let safe_device_name = discovered_device_name.chars()
        .filter(|character| !character.is_control())
        .take(48).collect::<String>();
    let display_device_name = if safe_device_name.is_empty() {
        "Windows device".to_string()
    } else {
        safe_device_name
    };
    let request_body = serde_json::json!({
        "deviceName": display_device_name,
        "hostAddress": host_pairing.host_address,
        "hostPort": 4318,
        "hostPairingCode": host_pairing.code,
        "hostFingerprint": host_pairing.fingerprint_sha256,
    }).to_string();
    let (status_code, response_body, certificate_pem) = send_pinned_android_request(
        &server, address, &expected_fingerprint, "POST", &server.pairing_path,
        Some(&request_body), None
    )?;
    if !(200..300).contains(&status_code) {
        return Err(match status_code {
            429 => "Too many pairing requests. Wait a minute and try again.".into(),
            503 => "Android already has pending connection requests. Approve or reject one first.".into(),
            _ => format!("Android rejected the connection request (HTTP {status_code})."),
        });
    }
    let created: PairingRequestCreated = serde_json::from_str(&response_body)
        .map_err(|_| "Android returned an invalid pairing request response.".to_string())?;
    if created.request_id.is_empty() || created.poll_secret.len() < 40 {
        return Err("Android returned an invalid pairing request credential.".into());
    }

    for _ in 0..135 {
        std::thread::sleep(Duration::from_millis(900));
        let status_path = format!("/api/pairing/request/{}", created.request_id);
        let (status_code, response_body, _) = send_pinned_android_request(
            &server, address, &expected_fingerprint, "GET", &status_path,
            None, Some(&created.poll_secret)
        )?;
        if !(200..300).contains(&status_code) {
            return Err("The Android pairing request is no longer available. Try again.".into());
        }
        let status: PairingRequestStatus = serde_json::from_str(&response_body)
            .map_err(|_| "Android returned an invalid pairing status.".to_string())?;
        match status.status.as_str() {
            "pending" => continue,
            "approved" => {
                let token = status.token.filter(|value| !value.is_empty())
                    .ok_or_else(|| "Android approved the request but did not issue a session token.".to_string())?;
                if status.token_type.as_deref() != Some("Bearer") {
                    return Err("Android returned an unsupported session authentication type.".into());
                }
                return Ok(PairingResult { token, certificate_pem });
            }
            "rejected" => return Err("The connection request was rejected on Android.".into()),
            "expired" => return Err("The connection request expired. Select the device and try again.".into()),
            _ => return Err("Android returned an unknown pairing status.".into()),
        }
    }
    Err("No response was received from Android. Select the device and try again.".into())
}

#[tauri::command]
async fn request_android_pairing(
    server: DiscoveredServer,
    device_name: String,
) -> Result<PairingResult, String> {
    // Prepare a short-lived host credential before asking Android for approval.
    // Android claims it only after the user explicitly approves the Nearby prompt.
    let host_pairing = host_server::create_host_pairing().await?;
    tokio::task::spawn_blocking(move || {
        request_android_pairing_blocking(server, device_name, host_pairing)
    })
    .await
    .map_err(|_| "The Android pairing request could not be completed.".to_string())?
}

#[tauri::command]
async fn list_transfers(
    server: DiscoveredServer,
    token: String,
    certificate_pem: String,
) -> Result<Vec<TransferMetadata>, String> {
    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") {
        return Err("Airling transfers require encrypted HTTPS transport.".into());
    }
    if token.is_empty() || token.len() > 128 {
        return Err("The paired session is not valid. Pair this device again.".into());
    }
    let certificate = reqwest::Certificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The host certificate is not valid PEM.".to_string())?;
    // The certificate was SHA-256 pinned during pairing; trust only that root and skip IP hostname matching.
    let client = Client::builder()
        .tls_built_in_root_certs(false)
        .danger_accept_invalid_hostnames(true)
        .add_root_certificate(certificate)
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| format!("Could not create the transfer client: {error}"))?;
    let response = client
        .get(format!("{base_url}/api/transfers"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "Could not reach the Airling host. Check the local network connection.".to_string())?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 => "The session expired. Pair this device again.".into(),
            _ => format!("The host could not list transfers (HTTP {}).", response.status()),
        });
    }
    let listing: TransferListResponse = response
        .json()
        .await
        .map_err(|_| "The host returned an invalid transfer listing.".to_string())?;
    if listing.protocol_version != PROTOCOL_VERSION {
        return Err("The host returned an incompatible transfer protocol version.".into());
    }
    Ok(listing.transfers)
}

#[cfg(windows)]
fn read_system_clipboard_text() -> Result<String, String> {
    use std::{ffi::c_void, slice};

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(window: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn GetClipboardData(format: u32) -> *mut c_void;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalLock(memory: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(memory: *mut c_void) -> i32;
        fn GlobalSize(memory: *mut c_void) -> usize;
    }

    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return Err("Windows could not open the clipboard. Try again.".into());
        }
        let memory = GetClipboardData(13); // CF_UNICODETEXT
        if memory.is_null() {
            CloseClipboard();
            return Err("The Windows clipboard does not contain text.".into());
        }
        let byte_length = GlobalSize(memory);
        if byte_length < 2 || byte_length > 64 * 1024 + 2 {
            CloseClipboard();
            return Err("Clipboard text must be no larger than 32 KB.".into());
        }
        let pointer = GlobalLock(memory) as *const u16;
        if pointer.is_null() {
            CloseClipboard();
            return Err("Windows could not read the clipboard text.".into());
        }
        let units = slice::from_raw_parts(pointer, byte_length / 2);
        let length = units.iter().position(|unit| *unit == 0).unwrap_or(units.len());
        let decoded = String::from_utf16(&units[..length])
            .map_err(|_| "The Windows clipboard contains invalid text.".to_string());
        GlobalUnlock(memory);
        CloseClipboard();
        decoded
    }
}

#[cfg(not(windows))]
fn read_system_clipboard_text() -> Result<String, String> {
    Err("Clipboard sharing is only available in the Windows desktop app.".into())
}

#[tauri::command]
fn get_clipboard_text() -> Result<Option<String>, String> {
    let text = match read_system_clipboard_text() {
        Ok(value) => value,
        Err(_) => return Ok(None),
    };
    let marker = LAST_REMOTE_CLIPBOARD.get_or_init(|| Mutex::new(None));
    if let Ok(mut remote) = marker.lock() {
        if remote.as_deref() == Some(text.as_str()) {
            *remote = None;
            return Ok(None);
        }
    }
    if text.trim().is_empty() || text.len() > 32 * 1024 ||
        text.chars().any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
    {
        return Ok(None);
    }
    Ok(Some(text))
}

#[tauri::command]
async fn send_clipboard_to_android(
    server: DiscoveredServer,
    token: String,
    certificate_pem: String,
    text: String,
) -> Result<String, String> {
    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") {
        return Err("Clipboard sharing requires encrypted HTTPS transport.".into());
    }
    if token.is_empty() || token.len() > 128 {
        return Err("The paired session is not valid. Pair this device again.".into());
    }
    if text.trim().is_empty() || text.len() > 32 * 1024 ||
        text.chars().any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
    {
        return Err("Clipboard text is empty, too large, or contains unsupported control characters.".into());
    }
    let certificate = reqwest::Certificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The Android host certificate is not valid PEM.".to_string())?;
    let client = Client::builder()
        .tls_built_in_root_certs(false)
        .danger_accept_invalid_hostnames(true)
        .add_root_certificate(certificate)
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| "Could not prepare the secure clipboard connection.".to_string())?;
    let response = client
        .post(format!("{base_url}/api/clipboard"))
        .bearer_auth(token)
        .json(&serde_json::json!({ "text": text }))
        .send()
        .await
        .map_err(|_| "Could not reach the paired Android device. Check the local network connection.".to_string())?;
    if response.status().as_u16() != 202 {
        return Err(match response.status().as_u16() {
            401 => "The paired session expired. Pair the devices again.".into(),
            413 => "Clipboard text exceeds the Android sharing limit.".into(),
            503 => "Open Airling on Android before sharing clipboard text.".into(),
            status => format!("Android could not accept the clipboard request (HTTP {status})."),
        });
    }
    Ok("Clipboard text synced to Android.".into())
}

#[tauri::command]
async fn request_android_files(server: DiscoveredServer, token: String, certificate_pem: String) -> Result<(), String> {
    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") { return Err("File requests require encrypted HTTPS transport.".into()); }
    if token.is_empty() || token.len() > 128 { return Err("The paired session is not valid. Pair this device again.".into()); }
    let certificate = reqwest::Certificate::from_pem(certificate_pem.as_bytes()).map_err(|_| "The Android host certificate is not valid PEM.".to_string())?;
    let client = Client::builder().tls_built_in_root_certs(false).danger_accept_invalid_hostnames(true)
        .add_root_certificate(certificate).timeout(Duration::from_secs(12)).build()
        .map_err(|_| "Could not prepare the secure file request.".to_string())?;
    let requested_by = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_else(|_| "Windows PC".to_string());
    let response = client.post(format!("{base_url}/api/file-requests")).bearer_auth(token)
        .json(&serde_json::json!({ "requestedBy": requested_by })).send().await
        .map_err(|_| "Could not reach the paired Android device. Check that Airling is running on the phone.".to_string())?;
    match response.status().as_u16() {
        202 => Ok(()), 401 => Err("The paired session expired. Pair the devices again.".into()),
        404 => Err("This Android version does not support file requests yet. Update Airling on the phone.".into()),
        503 => Err("Android already has pending file requests. Approve or decline the request on the phone first.".into()),
        status => Err(format!("Android could not accept the file request (HTTP {status}).")),
    }
}

#[tauri::command]
async fn check_android_presence(
    server: DiscoveredServer,
    token: String,
    certificate_pem: String,
) -> Result<String, String> {
    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") || token.is_empty() || token.len() > 128 {
        return Ok("unpaired".into());
    }
    let certificate = reqwest::Certificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The paired Android certificate is invalid.".to_string())?;
    let client = Client::builder()
        .tls_built_in_root_certs(false)
        .danger_accept_invalid_hostnames(true)
        .add_root_certificate(certificate)
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|_| "Could not prepare the secure presence check.".to_string())?;
    let response = match client.get(format!("{base_url}/api/presence"))
        .bearer_auth(token).send().await {
        Ok(response) => response,
        Err(_) => return Ok("offline".into()),
    };
    match response.status().as_u16() {
        401 => return Ok("unpaired".into()),
        200 => {},
        _ => return Ok("offline".into()),
    }
    let body = response.text().await.unwrap_or_default();
    let value = match serde_json::from_str::<Value>(&body) {
        Ok(value) => value,
        Err(_) => return Ok("offline".into()),
    };
    let expected_fingerprint = server.tls_fingerprint.chars()
        .filter(|character| character.is_ascii_hexdigit()).collect::<String>().to_ascii_lowercase();
    let reported_fingerprint = value.get("tlsFingerprint").and_then(Value::as_str).unwrap_or("")
        .chars().filter(|character| character.is_ascii_hexdigit()).collect::<String>().to_ascii_lowercase();
    let is_current_device = value.get("status").and_then(Value::as_str) == Some("online")
        && value.get("deviceType").and_then(Value::as_str) == Some("android")
        && value.get("protocolVersion").and_then(Value::as_str) == Some(PROTOCOL_VERSION)
        && expected_fingerprint.len() == 64
        && reported_fingerprint == expected_fingerprint;
    Ok(if is_current_device { "online" } else { "offline" }.into())
}

#[tauri::command]
async fn set_clipboard_sync_enabled(
    server: DiscoveredServer,
    token: String,
    certificate_pem: String,
    enabled: bool,
) -> Result<(), String> {
    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") {
        return Err("Clipboard sharing requires encrypted HTTPS transport.".into());
    }
    let certificate = reqwest::Certificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The Android host certificate is not valid PEM.".to_string())?;
    let client = Client::builder()
        .tls_built_in_root_certs(false)
        .danger_accept_invalid_hostnames(true)
        .add_root_certificate(certificate)
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "Could not prepare the secure clipboard settings connection.".to_string())?;
    let response = client.post(format!("{base_url}/api/clipboard/settings"))
        .bearer_auth(token)
        .json(&serde_json::json!({ "enabled": enabled }))
        .send().await
        .map_err(|_| "Could not update clipboard sync on Android. Check that Airling is open.".to_string())?;
    if response.status().as_u16() == 401 {
        return Err("The paired session expired. Pair the devices again.".into());
    }
    if !response.status().is_success() {
        return Err(format!("Android could not update clipboard sync (HTTP {}).", response.status()));
    }
    Ok(())
}

#[tauri::command]
async fn download_transfer(
    app: AppHandle,
    cancellation_state: State<'_, TransferCancellationState>,
    server: DiscoveredServer,
    transfer: TransferMetadata,
    token: String,
    certificate_pem: String,
) -> Result<String, String> {
    let cancellation = begin_transfer(&cancellation_state)?;
    if !transfer.id.chars().all(|character| character.is_ascii_hexdigit() || character == '-')
        || transfer.id.len() != 36
        || transfer.file_name.is_empty()
        || transfer.file_name.len() > 255
        || transfer.file_name.contains('/')
        || transfer.file_name.contains('\\')
        || transfer.file_name.chars().any(char::is_control)
    {
        return Err("The selected transfer contains invalid file metadata.".into());
    }
    if token.is_empty() || token.len() > 128 {
        return Err("The paired session is not valid. Pair this device again.".into());
    }
    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") {
        return Err("Airling transfers require encrypted HTTPS transport.".into());
    }
    let certificate = reqwest::Certificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The host certificate is not valid PEM.".to_string())?;
    // The certificate was SHA-256 pinned during pairing; trust only that root and skip IP hostname matching.
    let client = Client::builder()
        .tls_built_in_root_certs(false)
        .danger_accept_invalid_hostnames(true)
        .add_root_certificate(certificate)
        .timeout(Duration::from_secs(60 * 60))
        .build()
        .map_err(|error| format!("Could not create the download client: {error}"))?;
    let response = client
        .get(format!("{base_url}/api/transfers/{}", transfer.id))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "Could not reach the Airling host. Check the local network connection.".to_string())?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 => "The session expired. Pair this device again.".into(),
            404 => "This transfer is no longer available on the host.".into(),
            _ => format!("The host could not provide this file (HTTP {}).", response.status()),
        });
    }

    let response_size = response.content_length()
        .ok_or_else(|| "The host did not provide a file size.".to_string())?;
    let response_hash = response.headers()
        .get("x-airling-sha256")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| "The host did not provide a SHA-256 checksum.".to_string())?;
    if response_size != transfer.size || !response_hash.eq_ignore_ascii_case(&transfer.sha256) {
        return Err("The host file metadata does not match the selected transfer.".into());
    }

    let destination = rfd::FileDialog::new()
        .set_file_name(&transfer.file_name)
        .save_file();
    let Some(destination) = destination else {
        return Ok("Download cancelled.".into());
    };
    let mut temporary_path = PathBuf::from(&destination);
    let mut temporary_name = temporary_path.file_name()
        .ok_or_else(|| "The selected destination is invalid.".to_string())?
        .to_os_string();
    temporary_name.push(".airling-part");
    temporary_path.set_file_name(temporary_name);

    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary_path)
        .map_err(|_| "Could not create a temporary file beside the selected destination.".to_string())?;
    let mut response = response;
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let mut last_progress_at = Instant::now();
    emit_transfer_progress(&app, "download", &transfer.file_name, 0, transfer.size);

    let result: Result<(), String> = async {
        while let Some(chunk) = tokio::select! {
            _ = cancellation.cancelled() => return Err("Transfer cancelled.".into()),
            result = response.chunk() => result.map_err(|_| "The download was interrupted while receiving data.".to_string())?,
        } {
            received = received.saturating_add(chunk.len() as u64);
            if received > transfer.size {
                return Err("The downloaded file exceeded its declared size.".into());
            }
            hasher.update(&chunk);
            if last_progress_at.elapsed() >= Duration::from_millis(100) || received == transfer.size {
                emit_transfer_progress(&app, "download", &transfer.file_name, received, transfer.size);
                last_progress_at = Instant::now();
            }
            output.write_all(&chunk)
                .map_err(|_| "Could not write the downloaded file to disk.".to_string())?;
        }
        output.flush()
            .map_err(|_| "Could not flush the downloaded file to disk.".to_string())?;
        Ok(())
    }.await;

    drop(output);
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary_path);
        return Err(error);
    }
    let actual_hash = format!("{:x}", hasher.finalize());
    if received != transfer.size || !actual_hash.eq_ignore_ascii_case(&transfer.sha256) {
        let _ = fs::remove_file(&temporary_path);
        return Err("The downloaded file failed size or SHA-256 verification.".into());
    }
    if let Err(error) = fs::rename(&temporary_path, &destination) {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("The verified file could not be saved to the selected destination: {error}"));
    }

    Ok(format!("Downloaded and verified {}.", transfer.file_name))
}


#[tauri::command]
async fn upload_transfer(
    app: AppHandle,
    cancellation_state: State<'_, TransferCancellationState>,
    server: DiscoveredServer,
    token: String,
    certificate_pem: String,
) -> Result<Option<TransferMetadata>, String> {
    let cancellation = begin_transfer(&cancellation_state)?;
    if token.is_empty() || token.len() > 128 {
        return Err("The paired session is not valid. Pair this device again.".into());
    }
    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") {
        return Err("Airling transfers require encrypted HTTPS transport.".into());
    }
    if certificate_pem.len() > 32_768 {
        return Err("The host certificate is too large.".into());
    }
    let Some(path) = rfd::FileDialog::new().pick_file() else {
        return Ok(None);
    };
    let file_name = path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty() && name.len() <= 255 && !name.chars().any(char::is_control))
        .ok_or_else(|| "The selected file has an unsupported name.".to_string())?
        .to_string();
    let metadata = tokio::fs::metadata(&path).await
        .map_err(|_| "Could not read the selected file.".to_string())?;
    if !metadata.is_file() || metadata.len() > 2 * 1024 * 1024 * 1024 {
        return Err("Select a regular file no larger than 2 GiB.".into());
    }
    let expected_size = metadata.len();
    let hash_path = path.clone();
    let hash_cancellation = cancellation.clone();
    let expected_hash = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let mut file = std::fs::File::open(hash_path)
            .map_err(|_| "Could not open the selected file.".to_string())?;
        let mut hasher = Sha256::new();
        let mut buffer = [0u8; 1024 * 1024];
        loop {
            if hash_cancellation.is_cancelled() {
                return Err("Transfer cancelled.".into());
            }
            let count = file.read(&mut buffer)
                .map_err(|_| "Could not read the selected file for checksum calculation.".to_string())?;
            if count == 0 { break; }
            hasher.update(&buffer[..count]);
        }
        Ok(format!("{:x}", hasher.finalize()))
    }).await.map_err(|_| "Checksum calculation failed.".to_string())??;

    let certificate = reqwest::Certificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The host certificate is not valid PEM.".to_string())?;
    // The certificate was SHA-256 pinned during pairing; trust only that root and skip IP hostname matching.
    let client = Client::builder()
        .tls_built_in_root_certs(false)
        .danger_accept_invalid_hostnames(true)
        .add_root_certificate(certificate)
        .timeout(Duration::from_secs(60 * 60))
        .build()
        .map_err(|error| format!("Could not create the upload client: {error}"))?;
    let file = tokio::fs::File::open(&path).await
        .map_err(|_| "Could not reopen the selected file for upload.".to_string())?;
    let progress_app = app.clone();
    let progress_file_name = file_name.clone();
    let mut uploaded: u64 = 0;
    let mut last_progress_at = Instant::now();
    emit_transfer_progress(&app, "upload", &file_name, 0, expected_size);
    let stream_cancellation = cancellation.clone();
    let stream = ReaderStream::new(file).map(move |chunk| {
        if stream_cancellation.is_cancelled() {
            return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "Transfer cancelled."));
        }
        if let Ok(bytes) = &chunk {
            uploaded = uploaded.saturating_add(bytes.len() as u64);
            if last_progress_at.elapsed() >= Duration::from_millis(100) || uploaded == expected_size {
                emit_transfer_progress(&progress_app, "upload", &progress_file_name, uploaded, expected_size);
                last_progress_at = Instant::now();
            }
        }
        chunk
    });
    let request = client
        .post(format!("{base_url}/api/transfers"))
        .bearer_auth(token)
        .header("content-type", "application/octet-stream")
        .header("content-length", expected_size)
        .header("x-airling-file-name-utf8", file_name.as_bytes().iter().map(|byte| format!("{byte:02x}")).collect::<String>())
        .header("x-airling-file-size", expected_size)
        .header("x-airling-sha256", &expected_hash)
        .body(reqwest::Body::wrap_stream(stream))
        .send();
    let response = tokio::select! {
        _ = cancellation.cancelled() => return Err("Transfer cancelled.".into()),
        result = request => result.map_err(|error| if cancellation.is_cancelled() { "Transfer cancelled.".to_string() } else { format!("The upload was interrupted or the Airling host is unreachable: {error}") })?,
    };
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 => "The session expired. Pair this device again.".into(),
            413 => "The host rejected the file because it exceeds its transfer limit.".into(),
            400 => "The host rejected the file metadata or checksum.".into(),
            _ => format!("The host could not store the file (HTTP {}).", response.status()),
        });
    }
    let result: UploadResponse = response.json().await
        .map_err(|_| "The host returned an invalid upload response.".to_string())?;
    if result.protocol_version != PROTOCOL_VERSION {
        return Err("The host returned an incompatible transfer protocol version.".into());
    }
    if result.transfer.file_name != file_name
        || result.transfer.size != expected_size
        || result.transfer.sha256 != expected_hash
    {
        return Err("The host accepted the request but its response did not confirm the uploaded file.".into());
    }
    Ok(Some(result.transfer))
}


#[tauri::command]
fn list_host_transfers(app: AppHandle) -> Result<Vec<TransferMetadata>, String> {
    let app_data = app.path().app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    let index_path = app_data.join("transfers").join("transfers.json");
    let content = match fs::read_to_string(index_path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("Could not read the files received by this PC.".into()),
    };
    let mut transfers: Vec<TransferMetadata> = serde_json::from_str(&content)
        .map_err(|_| "The local received-file index is invalid.".to_string())?;
    transfers.retain(|transfer| {
        transfer.id.len() == 36
            && transfer.id.chars().all(|character| character.is_ascii_hexdigit() || character == '-')
            && !transfer.file_name.is_empty()
            && transfer.file_name.len() <= 255
            && !transfer.file_name.contains('/')
            && !transfer.file_name.contains('\\')
            && !transfer.file_name.chars().any(char::is_control)
            && app_data.join("transfers").join(&transfer.id).is_file()
    });
    transfers.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    Ok(transfers)
}

#[tauri::command]
fn open_host_transfer(app: AppHandle, transfer_id: String) -> Result<String, String> {
    if transfer_id.len() != 36
        || !transfer_id.chars().all(|character| character.is_ascii_hexdigit() || character == '-')
    {
        return Err("The received file identifier is invalid.".into());
    }
    let app_data = app.path().app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    let transfers_dir = app_data.join("transfers");
    let index_path = transfers_dir.join("transfers.json");
    let index_content = fs::read_to_string(index_path)
        .map_err(|_| "Could not read the received-file index.".to_string())?;
    let transfers: Vec<TransferMetadata> = serde_json::from_str(&index_content)
        .map_err(|_| "The local received-file index is invalid.".to_string())?;
    let transfer = transfers.into_iter()
        .find(|transfer| transfer.id == transfer_id)
        .ok_or_else(|| "This received file is no longer available in Airling.".to_string())?;

    if transfer.file_name.is_empty()
        || transfer.file_name.len() > 255
        || transfer.file_name.contains('/')
        || transfer.file_name.contains('\\')
        || transfer.file_name.chars().any(char::is_control)
    {
        return Err("The received file name is invalid.".into());
    }

    let source = transfers_dir.join(&transfer_id);
    let metadata = fs::metadata(&source)
        .map_err(|_| "The received file is no longer available in Airling.".to_string())?;
    if !metadata.is_file() || metadata.len() != transfer.size {
        return Err("The received file failed its size check.".into());
    }

    // Files are stored under opaque IDs without extensions. Give the OS a
    // named copy so Windows can resolve the file's registered default app.
    let open_dir = app_data.join("opened").join(&transfer_id);
    fs::create_dir_all(&open_dir)
        .map_err(|_| "Could not prepare the file for opening.".to_string())?;
    let open_path = open_dir.join(&transfer.file_name);
    fs::copy(&source, &open_path)
        .map_err(|_| "Could not prepare the received file for its default application.".to_string())?;

    // Ask Explorer to open the named file through its registered association.
    // This avoids spawning a visible console window just to invoke "start".
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer.exe")
        .arg(&open_path)
        .spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&open_path).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&open_path).spawn();

    result.map_err(|_| "Could not open the received file with its default application.".to_string())?;
    Ok(format!("Opened {} with its default application.", transfer.file_name))
}

#[tauri::command]
fn save_host_transfer(app: AppHandle, transfer_id: String) -> Result<String, String> {
    if transfer_id.len() != 36
        || !transfer_id.chars().all(|character| character.is_ascii_hexdigit() || character == '-')
    {
        return Err("The received file identifier is invalid.".into());
    }
    let app_data = app.path().app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    let directory = app_data.join("transfers");
    let index_path = directory.join("transfers.json");
    let content = fs::read_to_string(index_path)
        .map_err(|_| "Could not read the received-file index.".to_string())?;
    let transfers: Vec<TransferMetadata> = serde_json::from_str(&content)
        .map_err(|_| "The local received-file index is invalid.".to_string())?;
    let transfer = transfers.into_iter().find(|item| item.id == transfer_id)
        .ok_or_else(|| "This received file is no longer available.".to_string())?;
    let source = directory.join(&transfer.id);
    let metadata = fs::metadata(&source)
        .map_err(|_| "The received file is missing from Airling storage.".to_string())?;
    if !metadata.is_file() || metadata.len() != transfer.size {
        return Err("The received file failed its size check.".into());
    }
    let Some(destination) = rfd::FileDialog::new().set_file_name(&transfer.file_name).save_file() else {
        return Ok("Save cancelled.".into());
    };
    fs::copy(&source, &destination)
        .map_err(|_| "Airling could not save the received file to that location.".to_string())?;
    Ok(format!("Saved {} to your PC.", transfer.file_name))
}

#[derive(Default)]
struct PendingHostFileState(Mutex<Option<PathBuf>>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HostFileSelection {
    file_name: String,
    size: u64,
}

#[tauri::command]
fn queue_host_file(path: String, state: State<'_, PendingHostFileState>) -> Result<HostFileSelection, String> {
    let path = PathBuf::from(path);
    let metadata = std::fs::metadata(&path)
        .map_err(|_| "Airling could not read the dropped file.".to_string())?;
    if !metadata.is_file() || metadata.len() > 2 * 1024 * 1024 * 1024 {
        return Err("Drop a regular file no larger than 2 GiB.".into());
    }
    let file_name = path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty() && name.len() <= 255 && !name.chars().any(char::is_control))
        .ok_or_else(|| "The dropped file name is not supported. Use an ASCII file name.".to_string())?
        .to_string();
    let selection = HostFileSelection { file_name, size: metadata.len() };
    *state.0.lock().map_err(|_| "Could not access the pending transfer.".to_string())? = Some(path);
    Ok(selection)
}

#[tauri::command]
fn clear_pending_host_file(state: State<'_, PendingHostFileState>) -> Result<(), String> {
    *state.0.lock()
        .map_err(|_| "Could not access the pending transfer.".to_string())? = None;
    Ok(())
}

#[tauri::command]
fn select_host_file(state: State<'_, PendingHostFileState>) -> Result<Option<HostFileSelection>, String> {
    let Some(path) = rfd::FileDialog::new().pick_file() else {
        return Ok(None);
    };
    let file_name = path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty() && name.len() <= 255 && !name.chars().any(char::is_control))
        .ok_or_else(|| "The selected file has an unsupported name.".to_string())?
        .to_string();
    let metadata = std::fs::metadata(&path)
        .map_err(|_| "Could not read the selected file.".to_string())?;
    if !metadata.is_file() || metadata.len() > 2 * 1024 * 1024 * 1024 {
        return Err("Select a regular file no larger than 2 GiB.".into());
    }
    let selection = HostFileSelection { file_name, size: metadata.len() };
    *state.0.lock().map_err(|_| "Could not access the pending transfer.".to_string())? = Some(path);
    Ok(Some(selection))
}

async fn upload_selected_file_to_host(
    app: AppHandle,
    path: PathBuf,
    token: String,
    cancellation: CancellationToken,
) -> Result<String, String> {
    let file_name = path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty() && name.len() <= 255 && !name.chars().any(char::is_control))
        .ok_or_else(|| "The selected file has an unsupported name.".to_string())?
        .to_string();
    let metadata = tokio::fs::metadata(&path).await
        .map_err(|_| "Could not read the selected file.".to_string())?;
    if !metadata.is_file() || metadata.len() > 2 * 1024 * 1024 * 1024 {
        return Err("Select a regular file no larger than 2 GiB.".into());
    }
    let expected_size = metadata.len();
    let hash_path = path.clone();
    let expected_hash = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let mut file = std::fs::File::open(hash_path)
            .map_err(|_| "Could not open the selected file.".to_string())?;
        let mut hasher = Sha256::new();
        let mut buffer = [0u8; 1024 * 1024];
        loop {
            let count = file.read(&mut buffer)
                .map_err(|_| "Could not read the selected file for checksum calculation.".to_string())?;
            if count == 0 { break; }
            hasher.update(&buffer[..count]);
        }
        Ok(format!("{:x}", hasher.finalize()))
    }).await.map_err(|_| "Checksum calculation failed.".to_string())??;

    // This request targets the app-owned server over loopback only. Its
    // self-signed LAN certificate is pinned by Android; for this internal
    // host-to-itself upload, do not make delivery depend on Windows hostname
    // validation or a locally trusted CA store.
    let client = Client::builder()
        .danger_accept_invalid_certs(true)
        .https_only(true)
        .timeout(Duration::from_secs(60 * 60))
        .build()
        .map_err(|error| format!("Could not create the local upload client: {error}"))?;
    let file = tokio::fs::File::open(&path).await
        .map_err(|_| "Could not reopen the selected file for upload.".to_string())?;
    let progress_app = app.clone();
    let progress_file_name = file_name.clone();
    let mut uploaded: u64 = 0;
    let mut last_progress_at = Instant::now();
    emit_transfer_progress(&app, "upload", &file_name, 0, expected_size);
    let stream_cancellation = cancellation.clone();
    let stream = ReaderStream::new(file).map(move |chunk| {
        if stream_cancellation.is_cancelled() {
            return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "Transfer cancelled."));
        }
        if let Ok(bytes) = &chunk {
            uploaded = uploaded.saturating_add(bytes.len() as u64);
            if last_progress_at.elapsed() >= Duration::from_millis(100) || uploaded == expected_size {
                emit_transfer_progress(&progress_app, "upload", &progress_file_name, uploaded, expected_size);
                last_progress_at = Instant::now();
            }
        }
        chunk
    });
    let request = client
        .post("https://127.0.0.1:4318/api/transfers")
        .bearer_auth(token)
        .header("content-type", "application/octet-stream")
        .header("content-length", expected_size)
        .header("x-airling-file-name-utf8", file_name.as_bytes().iter().map(|byte| format!("{byte:02x}")).collect::<String>())
        .header("x-airling-file-size", expected_size)
        .header("x-airling-sha256", &expected_hash)
        .body(reqwest::Body::wrap_stream(stream))
        .send();
    let response = tokio::select! {
        _ = cancellation.cancelled() => return Err("Transfer cancelled.".into()),
        result = request => result.map_err(|error| if cancellation.is_cancelled() { "Transfer cancelled.".to_string() } else { format!("The local Airling host could not store the selected file: {error}") })?,
    };
    if !response.status().is_success() {
        let status = response.status();
        let response_body = response.text().await.unwrap_or_default();
        let host_message = serde_json::from_str::<Value>(&response_body)
            .ok()
            .and_then(|body| body.get("error")?.get("message")?.as_str().map(str::to_owned));

        return Err(match status.as_u16() {
            401 => "The local upload session expired. Try again.".into(),
            413 => "The selected file exceeds the host transfer limit.".into(),
            400 => host_message
                .map(|message| format!("The local host rejected the upload: {message}"))
                .unwrap_or_else(|| "The local host rejected the file metadata or checksum (HTTP 400).".into()),
            _ => host_message
                .map(|message| format!("The local host could not store the file: {message}"))
                .unwrap_or_else(|| format!("The local host could not store the file (HTTP {}).", status)),
        });
    }
    let result: UploadResponse = response.json().await
        .map_err(|_| "The local host returned an invalid upload response.".to_string())?;
    if result.protocol_version != PROTOCOL_VERSION
        || result.transfer.file_name != file_name
        || result.transfer.size != expected_size
        || result.transfer.sha256 != expected_hash
    {
        return Err("The local host did not confirm the uploaded file integrity.".into());
    }
    Ok(format!("Sent and verified {} for your paired Android device.", file_name))
}

#[tauri::command]
async fn launch_host_transfer(
    app: AppHandle,
    state: State<'_, PendingHostFileState>,
    cancellation_state: State<'_, TransferCancellationState>,
) -> Result<String, String> {
    let cancellation = begin_transfer(&cancellation_state)?;
    let path = state.0.lock()
        .map_err(|_| "Could not access the pending transfer.".to_string())?
        .as_ref()
        .cloned()
        .ok_or_else(|| "Choose a file before launching the transfer.".to_string())?;

    // Pair locally through the host-only loopback endpoint. Certificate validation is
    // bypassed only for this fixed local claim request; the subsequent upload trusts
    // the app-owned certificate explicitly.
    let pairing = host_server::create_host_pairing().await?;
    let local_client = Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|error| format!("Could not prepare the local pairing request: {error}"))?;
    let claim = local_client
        .post("https://127.0.0.1:4318/api/pairing/claim")
        .json(&serde_json::json!({ "code": pairing.code }))
        .send()
        .await
        .map_err(|_| "The local Airling service could not create an upload session.".to_string())?;
    if !claim.status().is_success() {
        return Err(format!("The local Airling service rejected its upload session (HTTP {}).", claim.status()));
    }
    let session: PairingClaimResponse = claim.json().await
        .map_err(|_| "The local Airling service returned an invalid upload session.".to_string())?;
    if session.token.is_empty() || session.token_type != "Bearer" {
        return Err("The local Airling service returned an invalid upload token.".into());
    }
    let upload_result = upload_selected_file_to_host(
        app,
        path,
        session.token.clone(),
        cancellation.clone(),
    ).await;

    // This one-use host-local token is not a paired device credential. Revoke it
    // immediately after the upload attempt so the durable session registry stays clean.
    let revoke = local_client
        .post("https://127.0.0.1:4318/api/pairing/revoke")
        .bearer_auth(&session.token)
        .send()
        .await
        .map_err(|_| "The local transfer finished, but its temporary authorization could not be revoked.".to_string())?;
    if !revoke.status().is_success() {
        return Err("The local transfer finished, but its temporary authorization could not be revoked.".into());
    }

    let result = upload_result?;
    *state.0.lock().map_err(|_| "Could not access the pending transfer.".to_string())? = None;
    Ok(result)
}

#[derive(Default)]
struct HostWebSocketTaskState {
    task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    connection_id: Mutex<Option<String>>,
}

fn update_edge_aura(app: &AppHandle, y: f32, progress: f32, side: &str) {
    let Some(window) = app.get_webview_window("edge-flash") else { return; };
    let y = y.clamp(0.0, 1.0);
    let progress = progress.clamp(0.0, 1.0);
    EDGE_AURA_GENERATION.fetch_add(1, Ordering::Relaxed);
    let _ = window.show();
    // Android reports the edge the file was dragged toward. The Windows
    // overlay must appear on the opposite side of the receiving display.
    let side = if side == "left" { "right" } else { "left" };
    let _ = window.eval(&format!("window.updateEdgeAura && window.updateEdgeAura({y:.4}, {progress:.4}, '{side}')"));
    // Keep the aura window alive for the entire drag. It is hidden only
    // after an explicit cancel or after the drop animation completes.
}

fn cancel_edge_aura(app: &AppHandle) {
    let Some(window) = app.get_webview_window("edge-flash") else { return; };
    let generation = EDGE_AURA_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    let _ = window.eval("window.cancelEdgeAura && window.cancelEdgeAura()");
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(220)).await;
        if EDGE_AURA_GENERATION.load(Ordering::Relaxed) == generation {
            let _ = window.hide();
        }
    });
}

fn trigger_edge_flash(app: &AppHandle, y: f32, side: &str) {
    let Some(window) = app.get_webview_window("edge-flash") else { return; };
    let y = y.clamp(0.0, 1.0);
    let generation = EDGE_AURA_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    let _ = window.show();
    // Mirror the mobile drag direction so the file enters Windows from
    // the edge opposite to the one used on the phone.
    let side = if side == "left" { "right" } else { "left" };
    let _ = window.eval(&format!("window.dropEdgeAura && window.dropEdgeAura({y:.4}, '{side}')"));
    let _ = window.eval("window.restartEdgeFlash && window.restartEdgeFlash()");
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(2300)).await;
        if EDGE_AURA_GENERATION.load(Ordering::Relaxed) == generation {
            let _ = window.hide();
        }
    });
}

#[cfg(windows)]
fn write_system_clipboard_text(text: &str) -> Result<(), String> {
    use std::{ffi::c_void, ptr, thread};
    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(window: *mut c_void) -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, memory: *mut c_void) -> *mut c_void;
        fn CloseClipboard() -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(memory: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(memory: *mut c_void) -> i32;
        fn GlobalFree(memory: *mut c_void) -> *mut c_void;
    }
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    wide.push(0);
    let mut last_error = "Windows could not open the clipboard.".to_string();
    for attempt in 0..10 {
        unsafe {
            if OpenClipboard(ptr::null_mut()) == 0 {
                last_error = "Windows could not open the clipboard.".into();
            } else {
                if EmptyClipboard() == 0 {
                    last_error = "Windows could not clear the clipboard.".into();
                    CloseClipboard();
                } else {
                    let memory = GlobalAlloc(0x0002, wide.len() * 2);
                    if memory.is_null() {
                        last_error = "Windows could not allocate clipboard memory.".into();
                        CloseClipboard();
                    } else {
                        let target = GlobalLock(memory) as *mut u16;
                        if target.is_null() {
                            GlobalFree(memory);
                            last_error = "Windows could not lock clipboard memory.".into();
                            CloseClipboard();
                        } else {
                            ptr::copy_nonoverlapping(wide.as_ptr(), target, wide.len());
                            GlobalUnlock(memory);
                            if SetClipboardData(13, memory).is_null() {
                                GlobalFree(memory);
                                last_error = "Windows could not publish clipboard text.".into();
                                CloseClipboard();
                            } else {
                                CloseClipboard();
                                if let Ok(mut remote) = LAST_REMOTE_CLIPBOARD.get_or_init(|| Mutex::new(None)).lock() {
                                    *remote = Some(text.to_string());
                                }
                                return Ok(());
                            }
                        }
                    }
                }
            }
        }
        if attempt < 9 {
            thread::sleep(Duration::from_millis(40));
        }
    }
    Err(last_error)
}

#[cfg(not(windows))]
fn write_system_clipboard_text(_text: &str) -> Result<(), String> {
    Err("Clipboard sync is only available in the Windows desktop app.".into())
}

async fn run_host_event_listener(app: AppHandle, certificate_pem: String) {
    let mut retry_delay = Duration::from_secs(1);
    loop {
        let result = async {
            let certificate = TlsCertificate::from_pem(certificate_pem.as_bytes())
                .map_err(|_| "The local host certificate is invalid.".to_string())?;
            let tls_connector = NativeTlsConnector::builder()
                .add_root_certificate(certificate)
                .build()
                .map_err(|_| "Could not configure local host event certificate trust.".to_string())?;
            let request = "wss://127.0.0.1:4318/api/host/events".into_client_request()
                .map_err(|_| "Could not create the local host events request.".to_string())?;
            let (socket, _) = connect_async_tls_with_config(
                request, None, false, Some(Connector::NativeTls(tls_connector))
            ).await.map_err(|error| format!("Local host events connection failed: {error}"))?;
            Ok::<_, String>(socket)
        }.await;

        match result {
            Ok(socket) => {
                retry_delay = Duration::from_secs(1);
                let _ = app.emit("airling-host-events-status", "connected");
                let (mut writer, mut reader) = socket.split();
                loop {
                    match tokio::time::timeout(Duration::from_secs(25), reader.next()).await {
                        Ok(Some(Ok(Message::Text(text)))) => {
                            if let Ok(payload) = serde_json::from_str::<Value>(text.as_ref()) {
                                if payload.get("protocolVersion").and_then(Value::as_str) == Some(PROTOCOL_VERSION)
                                    && matches!(
                                        payload.get("type").and_then(Value::as_str),
                                        Some("transfer.receiving" | "transfer.progress" | "transfer.created" | "transfer.failed" | "pairing.completed" | "edge.transfer.started" | "edge.transfer.update" | "clipboard.updated" | "notification.received")
                                    )
                                {
                                    match payload.get("type").and_then(Value::as_str) {
                                        Some("clipboard.updated") => {
                                            if let Some(text) = payload.get("text").and_then(Value::as_str) {
                                                if text.len() <= 32 * 1024 && !text.trim().is_empty() {
                                                    match write_system_clipboard_text(text) {
                                                        Ok(()) => {
                                                            let acknowledgement = serde_json::json!({
                                                                "type": "clipboard.applied",
                                                                "protocolVersion": PROTOCOL_VERSION,
                                                                "deliveryId": payload.get("deliveryId").and_then(Value::as_str).unwrap_or("")
                                                            });
                                                            if let Err(error) = writer.send(Message::Text(acknowledgement.to_string().into())).await {
                                                                eprintln!("Airling clipboard acknowledgement failed: {error}; reconnecting to retry delivery");
                                                                break;
                                                            }
                                                        }
                                                        Err(error) => {
                                                            eprintln!("Airling could not apply Android clipboard update; reconnecting to retry the pending delivery: {error}");
                                                            // The server retains this delivery until it receives clipboard.applied.
                                                            // Closing the socket makes it resend the pending clipboard event.
                                                            break;
                                                        },
                                                    }
                                                }
                                            }
                                        }
                                        Some("edge.transfer.started") => trigger_edge_flash(&app, 0.5, "right"),
                                        Some("edge.transfer.update") => {
                                            let y = payload.get("y").and_then(Value::as_f64).unwrap_or(0.5) as f32;
                                            let progress = payload.get("progress").and_then(Value::as_f64).unwrap_or(0.0) as f32;
                                            let side = payload.get("side").and_then(Value::as_str).unwrap_or("right");
                                            match payload.get("phase").and_then(Value::as_str) {
                                                Some("drag") => update_edge_aura(&app, y, progress, side),
                                                Some("drop") => trigger_edge_flash(&app, y, side),
                                                Some("cancel") => cancel_edge_aura(&app),
                                                _ => {}
                                            }
                                        }
                                        _ => {}
                                    }
                                    let _ = app.emit("airling-host-transfer", payload);
                                }
                            }
                        }
                        Ok(Some(Ok(Message::Ping(payload)))) => {
                            if writer.send(Message::Pong(payload)).await.is_err() { break; }
                        }
                        Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => break,
                        Ok(Some(Ok(_))) => {}
                        Err(_) => {
                            if writer.send(Message::Ping(Vec::new().into())).await.is_err() { break; }
                        }
                    }
                }
            }
            Err(_) => {}
        }
        let _ = app.emit("airling-host-events-status", "reconnecting");
        tokio::time::sleep(retry_delay).await;
        retry_delay = (retry_delay * 2).min(Duration::from_secs(30));
    }
}

#[tauri::command]
async fn start_host_event_listener(
    app: AppHandle,
    state: State<'_, HostWebSocketTaskState>,
    connection_id: String,
) -> Result<(), String> {
    if connection_id.is_empty() || connection_id.len() > 64
        || !connection_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("The host events connection identifier is invalid.".into());
    }
    let app_data = app.path().app_data_dir()
        .map_err(|error| format!("Could not locate Airling application data: {error}"))?;
    let certificate_pem = std::fs::read_to_string(app_data.join("transfers").join("tls").join("server-cert.pem"))
        .map_err(|_| "The local host certificate is not available yet.".to_string())?;
    if certificate_pem.len() > 32_768 || !certificate_pem.contains("-----BEGIN CERTIFICATE-----") {
        return Err("The local host certificate is invalid.".into());
    }
    TlsCertificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The local host certificate is invalid.".to_string())?;
    let mut task = state.task.lock().map_err(|_| "Could not access host events state.".to_string())?;
    let mut active_id = state.connection_id.lock().map_err(|_| "Could not access host events state.".to_string())?;
    if let Some(previous) = task.take() { previous.abort(); }
    *active_id = Some(connection_id);
    *task = Some(tauri::async_runtime::spawn(run_host_event_listener(app, certificate_pem)));
    Ok(())
}

#[tauri::command]
fn stop_host_event_listener(
    state: State<'_, HostWebSocketTaskState>,
    connection_id: String,
) -> Result<(), String> {
    let mut task = state.task.lock().map_err(|_| "Could not access host events state.".to_string())?;
    let mut active_id = state.connection_id.lock().map_err(|_| "Could not access host events state.".to_string())?;
    if active_id.as_deref() != Some(connection_id.as_str()) { return Ok(()); }
    *active_id = None;
    if let Some(previous) = task.take() { previous.abort(); }
    Ok(())
}

#[derive(Default)]
struct WebSocketTaskState {
    task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    connection_id: Mutex<Option<String>>,
}

#[derive(Default)]
struct TransferCancellationState(Mutex<Option<CancellationToken>>);

fn begin_transfer(state: &State<'_, TransferCancellationState>) -> Result<CancellationToken, String> {
    let token = CancellationToken::new();
    *state.0.lock().map_err(|_| "Could not access transfer cancellation state.".to_string())? = Some(token.clone());
    Ok(token)
}

#[tauri::command]
fn cancel_active_transfer(state: State<'_, TransferCancellationState>) -> Result<bool, String> {
    let active = state.0.lock().map_err(|_| "Could not access transfer cancellation state.".to_string())?;
    if let Some(token) = active.as_ref() {
        token.cancel();
        Ok(true)
    } else {
        Ok(false)
    }
}

fn emit_transfer_progress(app: &AppHandle, direction: &str, file_name: &str, transferred: u64, total: u64) {
    let _ = app.emit("airling-transfer-progress", serde_json::json!({
        "direction": direction,
        "fileName": file_name,
        "transferredBytes": transferred,
        "totalBytes": total
    }));
}

fn emit_connection_status(app: &AppHandle, status: &str) {
    let _ = app.emit("airling-connection-status", status.to_string());
}

async fn connect_event_socket(
    server: &DiscoveredServer,
    token: &str,
    certificate_pem: &str,
) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, String> {
    let base_url = pairing_base_url(server)?;
    if !base_url.starts_with("https://") || server.events_path != EVENTS_PATH {
        return Err("The selected host does not offer the supported secure events endpoint.".into());
    }
    if token.is_empty() || token.len() > 128 || !token.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-') {
        return Err("The paired session token is invalid.".into());
    }
    let certificate = TlsCertificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The host certificate is not valid PEM.".to_string())?;
    let tls_connector = NativeTlsConnector::builder()
        .add_root_certificate(certificate)
        .build()
        .map_err(|_| "Could not configure certificate trust for the events connection.".to_string())?;
    let authority = base_url.strip_prefix("https://")
        .ok_or_else(|| "The host URL is invalid.".to_string())?;
    let url = format!("wss://{authority}{EVENTS_PATH}");
    let mut request = url.into_client_request()
        .map_err(|_| "Could not create the secure events request.".to_string())?;
    let protocols = format!("airling, bearer.{token}");
    let protocol_header = HeaderValue::from_bytes(protocols.as_bytes())
        .map_err(|_| "The session token cannot be used for WebSocket authentication.".to_string())?;
    request.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, protocol_header);
    let (socket, _) = connect_async_tls_with_config(
        request,
        None,
        false,
        Some(Connector::NativeTls(tls_connector)),
    )
    .await
    .map_err(|error| format!("Secure events connection failed: {error}"))?;
    Ok(socket)
}

async fn run_event_listener(
    app: AppHandle,
    server: DiscoveredServer,
    token: String,
    certificate_pem: String,
) {
    let mut retry_delay = Duration::from_secs(1);
    let mut has_attempted = false;
    loop {
        emit_connection_status(&app, if has_attempted { "reconnecting" } else { "connecting" });
        has_attempted = true;
        match connect_event_socket(&server, &token, &certificate_pem).await {
            Ok(socket) => {
                let connected_at = Instant::now();
                emit_connection_status(&app, "connected");
                let (mut writer, mut reader) = socket.split();
                let mut last_activity = Instant::now();
                loop {
                    match tokio::time::timeout(Duration::from_secs(25), reader.next()).await {
                        Ok(Some(Ok(Message::Text(text)))) => {
                            last_activity = Instant::now();
                            if let Ok(payload) = serde_json::from_str::<Value>(text.as_ref()) {
                                let event_type = payload.get("type").and_then(Value::as_str);
                                let version = payload.get("protocolVersion").and_then(Value::as_str);
                                if version == Some(PROTOCOL_VERSION)
                                    && matches!(event_type, Some("connection.ready") | Some("transfer.created"))
                                {
                                    let _ = app.emit("airling-event", payload);
                                }
                            }
                        }
                        Ok(Some(Ok(Message::Ping(payload)))) => {
                            last_activity = Instant::now();
                            if writer.send(Message::Pong(payload)).await.is_err() {
                                break;
                            }
                        }
                        Ok(Some(Ok(Message::Pong(_)))) => {
                            last_activity = Instant::now();
                        }
                        Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => break,
                        Ok(Some(Ok(_))) => {
                            last_activity = Instant::now();
                        }
                        Err(_) => {
                            if last_activity.elapsed() >= Duration::from_secs(60)
                                || writer.send(Message::Ping(Vec::new().into())).await.is_err()
                            {
                                break;
                            }
                        }
                    }
                }
                if connected_at.elapsed() >= Duration::from_secs(30) {
                    retry_delay = Duration::from_secs(1);
                }
            }
            Err(_) => {}
        }
        emit_connection_status(&app, "reconnecting");
        tokio::time::sleep(retry_delay).await;
        retry_delay = (retry_delay * 2).min(Duration::from_secs(30));
    }
}

#[tauri::command]
async fn start_event_listener(
    app: AppHandle,
    state: State<'_, WebSocketTaskState>,
    server: DiscoveredServer,
    token: String,
    certificate_pem: String,
    connection_id: String,
) -> Result<(), String> {
    if connection_id.is_empty() || connection_id.len() > 64
        || !connection_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("The events connection identifier is invalid.".into());
    }
    if !pairing_base_url(&server)?.starts_with("https://")
        || server.events_path != EVENTS_PATH
        || certificate_pem.len() > 32_768
    {
        return Err("The host does not provide a supported secure events connection.".into());
    }
    if token.is_empty() || token.len() > 128
        || !token.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err("The paired session token is invalid.".into());
    }
    TlsCertificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The host certificate is not valid PEM.".to_string())?;
    let mut task = state.task.lock().map_err(|_| "Could not access the events connection state.".to_string())?;
    let mut active_id = state.connection_id.lock().map_err(|_| "Could not access the events connection state.".to_string())?;
    if let Some(previous) = task.take() {
        previous.abort();
    }
    *active_id = Some(connection_id);
    *task = Some(tauri::async_runtime::spawn(run_event_listener(
        app, server, token, certificate_pem,
    )));
    Ok(())
}

#[tauri::command]
fn stop_event_listener(
    state: State<'_, WebSocketTaskState>,
    app: AppHandle,
    connection_id: String,
) -> Result<(), String> {
    let mut task = state.task.lock().map_err(|_| "Could not access the events connection state.".to_string())?;
    let mut active_id = state.connection_id.lock().map_err(|_| "Could not access the events connection state.".to_string())?;
    if active_id.as_deref() != Some(connection_id.as_str()) {
        return Ok(());
    }
    *active_id = None;
    if let Some(previous) = task.take() {
        previous.abort();
    }
    emit_connection_status(&app, "disconnected");
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(WebSocketTaskState::default())
        .manage(HostWebSocketTaskState::default())
        .manage(host_server::EmbeddedServerState::default())
        .manage(PendingHostFileState::default())
        .manage(ActivityStore::default())
        .manage(TransferCancellationState::default())
        .setup(|app| {
            // Apply the bundled Airling icon to the live window and create a
            // resident tray entry so closing the window does not stop file reception.
            if let Some(icon) = app.default_window_icon().cloned() {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_icon(icon.clone());
                }
                let open = tauri::menu::MenuItem::with_id(app, "open", "Open Airling", true, None::<&str>)?;
                let quit = tauri::menu::MenuItem::with_id(app, "quit", "Quit Airling", true, None::<&str>)?;
                let menu = tauri::menu::Menu::with_items(app, &[&open, &quit])?;
                let _tray = tauri::tray::TrayIconBuilder::new()
                    .icon(icon)
                    .tooltip("Airling — ready to receive files")
                    .menu(&menu)
                    .on_menu_event(|app, event| match event.id().as_ref() {
                        "open" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            }
                        }
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if matches!(event, tauri::tray::TrayIconEvent::DoubleClick { .. }) {
                            if let Some(window) = tray.app_handle().get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            }
                        }
                    })
                    .build(app)?;
            }

            // A transparent, click-through overlay animates an incoming file
            // from the laptop's left edge toward the Windows notification area.
            let monitor = app.primary_monitor().ok().flatten().or_else(|| {
                app.get_webview_window("main").and_then(|window| window.current_monitor().ok().flatten())
            });
            if let Some(monitor) = monitor {
                let scale = monitor.scale_factor();
                let position = monitor.position();
                let size = monitor.size();
                if let Ok(window) = WebviewWindowBuilder::new(
                    app,
                    "edge-flash",
                    WebviewUrl::App("edge-flash.html".into()),
                )
                .title("Airling Edge Transfer")
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .focused(false)
                .visible(false)
                .inner_size(size.width as f64 / scale, size.height as f64 / scale)
                .position(position.x as f64 / scale, position.y as f64 / scale)
                .build()
                {
                    let _ = window.set_ignore_cursor_events(true);
                } else {
                    eprintln!("Could not create the Airling Edge Transfer animation overlay.");
                }
            }

            // Host preferences are persisted so sharing/discovery switches retain their
            // state across desktop restarts. A host startup failure does not block transfers
            // initiated from another device.
            if let Err(error) = host_server::load_host_preferences(app.handle()) {
                eprintln!("Could not load Airling host preferences: {error}");
            }
            let _ = host_server::start_embedded_server(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            discover_airling_servers,
            list_activity,
            record_activity,
            list_host_transfers,
            save_host_transfer,
            open_host_transfer,
            claim_pairing,
            request_android_pairing,
            list_transfers,
            get_clipboard_text,
            send_clipboard_to_android,
            request_android_files,
            check_android_presence,
            set_clipboard_sync_enabled,
            download_transfer,
            upload_transfer,
            cancel_active_transfer,
            select_host_file,
            queue_host_file,
            clear_pending_host_file,
            launch_host_transfer,
            start_event_listener,
            stop_event_listener,
            start_host_event_listener,
            stop_host_event_listener,
            host_server::get_host_server_status,
            host_server::read_host_server_log_tail,
            host_server::create_host_pairing,
            host_server::set_host_server_enabled,
            host_server::set_host_discoverable
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Airling desktop application");

    app.run(|app_handle, event| {
        match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } if label == "main" => {
                // Closing the main window hides it; the host server and event
                // listener remain alive until the user explicitly quits from tray.
                api.prevent_close();
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                // Explicit tray Quit still shuts down the embedded server cleanly.
                host_server::stop_embedded_server(&app_handle);
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{encode_base64, is_local_address, pairing_base_url, read_activity_entries, supports_airling_protocol, DiscoveredServer};
    use std::net::IpAddr;
    use std::str::FromStr;

    fn server(address: &str) -> DiscoveredServer {
        DiscoveredServer {
            service_name: "Airling Device".into(),
            host: "airling.local".into(),
            addresses: vec![address.into()],
            port: 4318,
            protocol_version: "1".into(),
            http_path: "/api/transfers".into(),
            pairing_path: "/api/pairing/request".into(),
            events_path: "/api/events".into(),
            scheme: "http".into(),
            tls_fingerprint: String::new(),
        }
    }

    #[test]
    fn base64_encoder_matches_standard_padding() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
    }

    #[test]
    fn damaged_activity_history_is_preserved_and_recovered_as_empty() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = std::env::temp_dir().join(format!("airling-activity-test-{unique}"));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("activity.json");
        std::fs::write(&path, "{ damaged json").unwrap();

        let entries = read_activity_entries(&path).unwrap();
        assert!(entries.is_empty());
        assert!(!path.exists());
        let backups: Vec<_> = std::fs::read_dir(&directory).unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().starts_with("activity.corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);

        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn accepts_only_the_supported_airling_service_contract() {
        assert!(supports_airling_protocol(
            Some("1"),
            Some("/api/transfers"),
            Some("/api/events"),
        ));
    }

    #[test]
    fn rejects_services_with_missing_or_incompatible_metadata() {
        assert!(!supports_airling_protocol(None, Some("/api/transfers"), Some("/api/events")));
        assert!(!supports_airling_protocol(Some("2"), Some("/api/transfers"), Some("/api/events")));
        assert!(!supports_airling_protocol(Some("1"), Some("/"), Some("/api/events")));
        assert!(!supports_airling_protocol(Some("1"), Some("/api/transfers"), None));
    }

    #[test]
    fn accepts_private_ipv4_and_unique_local_ipv6_addresses() {
        assert!(is_local_address(IpAddr::from_str("192.168.1.20").unwrap()));
        assert!(is_local_address(IpAddr::from_str("10.0.0.4").unwrap()));
        assert!(is_local_address(IpAddr::from_str("fd00::20").unwrap()));
    }

    #[test]
    fn rejects_public_addresses_for_pairing_requests() {
        assert!(!is_local_address(IpAddr::from_str("8.8.8.8").unwrap()));
        assert!(!is_local_address(IpAddr::from_str("2606:4700:4700::1111").unwrap()));
        assert!(pairing_base_url(&server("8.8.8.8")).is_err());
    }

    #[test]
    fn builds_pairing_url_from_valid_ipv6_address() {
        assert_eq!(
            pairing_base_url(&server("fd00::20")).unwrap(),
            "http://[fd00::20]:4318"
        );
    }

    #[test]
    fn builds_https_pairing_url_when_tls_is_advertised() {
        let mut value = server("192.168.1.20");
        value.scheme = "https".into();
        assert_eq!(pairing_base_url(&value).unwrap(), "https://192.168.1.20:4318");
    }

    #[test]
    fn builds_pairing_url_from_valid_local_address() {
        assert_eq!(
            pairing_base_url(&server("192.168.1.20")).unwrap(),
            "http://192.168.1.20:4318"
        );
    }
}
