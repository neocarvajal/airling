export const PROTOCOL_VERSION = "1";

export interface TransferMetadata {
  id: string;
  fileName: string;
  size: number;
  sha256: string;
  createdAt: string;
}

export interface TransferCreatedResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  transfer: TransferMetadata;
}

export interface TransferListResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  transfers: TransferMetadata[];
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

export interface HealthResponse {
  status: "ok";
  protocolVersion: typeof PROTOCOL_VERSION;
}

export interface PairingStartResponse {
  code: string;
  expiresInSeconds: number;
}

export interface PairingClaimRequest {
  code: string;
}

export interface PairingClaimResponse {
  token: string;
  tokenType: "Bearer";
}

/**
 * Platform-neutral result produced by a native mDNS discovery adapter.
 * Discovery data is untrusted and must never be treated as authorization.
 */
export interface DiscoveredServer {
  serviceName: string;
  host: string;
  addresses: string[];
  port: number;
  protocolVersion: typeof PROTOCOL_VERSION;
  httpPath: "/api/transfers";
  eventsPath: "/api/events";
  scheme: "http" | "https";
}

export interface ConnectionReadyEvent {
  type: "connection.ready";
  protocolVersion: typeof PROTOCOL_VERSION;
  occurredAt: string;
}

export interface TransferCreatedEvent {
  type: "transfer.created";
  protocolVersion: typeof PROTOCOL_VERSION;
  occurredAt: string;
  transfer: TransferMetadata;
}

export type ServerEvent = ConnectionReadyEvent | TransferCreatedEvent;
