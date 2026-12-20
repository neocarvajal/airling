use mdns_sd::{ServiceDaemon, ServiceEvent};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use std::time::{Duration, Instant};

const SERVICE_TYPE: &str = "_airling._tcp.local.";
const PROTOCOL_VERSION: &str = "1";
const HTTP_PATH: &str = "/api/transfers";
const EVENTS_PATH: &str = "/api/events";
const MAX_DISCOVERY_TIMEOUT_MS: u64 = 10_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveredServer {
    service_name: String,
    host: String,
    addresses: Vec<String>,
    port: u16,
    protocol_version: String,
    http_path: String,
    events_path: String,
    scheme: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairingClaimResponse {
    token: String,
    token_type: String,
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransferListResponse {
    protocol_version: String,
    transfers: Vec<TransferMetadata>,
}

fn supports_airling_protocol(
    version: Option<&str>,
    http_path: Option<&str>,
    events_path: Option<&str>,
) -> bool {
    version == Some(PROTOCOL_VERSION)
        && http_path == Some(HTTP_PATH)
        && events_path == Some(EVENTS_PATH)
}

fn is_local_address(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        IpAddr::V6(ip) => {
            ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()
        }
    }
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
fn discover_airling_servers(timeout_ms: Option<u64>) -> Result<Vec<DiscoveredServer>, String> {
    let timeout = timeout_ms
        .unwrap_or(5_000)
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
                let version = info.get_property_val_str("protocolVersion");
                let http_path = info.get_property_val_str("httpPath");
                let events_path = info.get_property_val_str("eventsPath");
                let scheme = info.get_property_val_str("scheme").unwrap_or("http");

                if !supports_airling_protocol(version, http_path, events_path) {
                    continue;
                }

                let addresses: Vec<String> = info
                    .get_addresses()
                    .iter()
                    .map(ToString::to_string)
                    .collect();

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
                    host: info.get_hostname().trim_end_matches('.').to_string(),
                    addresses,
                    port: info.get_port(),
                    protocol_version: version.unwrap_or_default().to_string(),
                    http_path: http_path.unwrap_or_default().to_string(),
                    events_path: events_path.unwrap_or_default().to_string(),
                    scheme: scheme.to_string(),
                };

                if !discovered.iter().any(|existing: &DiscoveredServer| {
                    existing.service_name == server.service_name
                }) {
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
    server: DiscoveredServer,
    code: String,
    certificate_pem: String,
) -> Result<String, String> {
    if !code.chars().all(|character| character.is_ascii_digit()) || code.len() != 6 {
        return Err("Enter the six-digit pairing code shown on the host device.".into());
    }

    let base_url = pairing_base_url(&server)?;
    if !base_url.starts_with("https://") {
        return Err("This Airling host does not offer encrypted transport. Pairing is blocked by the Windows client.".into());
    }
    if certificate_pem.len() > 32_768 || !certificate_pem.contains("-----BEGIN CERTIFICATE-----") {
        return Err("Paste the host certificate PEM shown by the Airling server.".into());
    }
    let certificate = reqwest::Certificate::from_pem(certificate_pem.as_bytes())
        .map_err(|_| "The host certificate is not valid PEM.".to_string())?;
    let client = Client::builder()
        .add_root_certificate(certificate)
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|error| format!("Could not create the pairing client: {error}"))?;

    let response = client
        .post(format!("{base_url}/api/pairing/claim"))
        .json(&serde_json::json!({ "code": code }))
        .send()
        .await
        .map_err(|_| "Could not reach the selected device. Check that both devices are on the same network.".to_string())?;

    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 => "The pairing code is invalid or has expired.".into(),
            429 => "Too many attempts. Wait one minute before trying again.".into(),
            _ => format!("The host rejected pairing (HTTP {}).", response.status()),
        });
    }

    let pairing: PairingClaimResponse = response
        .json()
        .await
        .map_err(|_| "The host returned an invalid pairing response.".to_string())?;

    if pairing.token.is_empty() || pairing.token_type != "Bearer" {
        return Err("The host returned an unsupported authentication response.".into());
    }

    Ok(pairing.token)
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
    let client = Client::builder()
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
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            discover_airling_servers,
            claim_pairing,
            list_transfers
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Airling desktop application");
}

#[cfg(test)]
mod tests {
    use super::{is_local_address, pairing_base_url, supports_airling_protocol, DiscoveredServer};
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
            events_path: "/api/events".into(),
            scheme: "http".into(),
        }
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
