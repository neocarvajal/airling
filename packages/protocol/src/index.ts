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
