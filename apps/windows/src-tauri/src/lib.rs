use mdns_sd::{ServiceDaemon, ServiceEvent};
use serde::Serialize;
use std::time::{Duration, Instant};

const SERVICE_TYPE: &str = "_airling._tcp.local.";
const PROTOCOL_VERSION: &str = "1";
const HTTP_PATH: &str = "/api/transfers";
const EVENTS_PATH: &str = "/api/events";
const MAX_DISCOVERY_TIMEOUT_MS: u64 = 10_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveredServer {
    service_name: String,
    host: String,
    addresses: Vec<String>,
    port: u16,
    protocol_version: String,
    http_path: String,
    events_path: String,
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![discover_airling_servers])
        .run(tauri::generate_context!())
        .expect("failed to run Airling desktop application");
}

#[cfg(test)]
mod tests {
    use super::supports_airling_protocol;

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
        assert!(!supports_airling_protocol(
            None,
            Some("/api/transfers"),
            Some("/api/events"),
        ));
        assert!(!supports_airling_protocol(
            Some("2"),
            Some("/api/transfers"),
            Some("/api/events"),
        ));
        assert!(!supports_airling_protocol(
            Some("1"),
            Some("/"),
            Some("/api/events"),
        ));
        assert!(!supports_airling_protocol(
            Some("1"),
            Some("/api/transfers"),
            None,
        ));
    }
}
