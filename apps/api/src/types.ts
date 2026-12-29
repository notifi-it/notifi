import type { LanguageCode } from '@notifi/copy';
import type { ApnsToken } from './apnstoken.js';
import type { DeviceSocket } from './socket.js';

export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  DEVICE_SOCKET: DurableObjectNamespace<DeviceSocket>;
  APNS_TOKEN: DurableObjectNamespace<ApnsToken>;
  SEND_IP_LIMIT: RateLimit;
  SEND_EVENTS: AnalyticsEngineDataset;
  COLLECT_EVENTS: AnalyticsEngineDataset;
  APNS_HOST: string;
  APNS_TOPIC: string;
  APNS_TEAM_ID: string;
  APNS_KEY_ID: string;
  APNS_PRIVATE_KEY: string;
  ENCRYPTION_KEY: string;
  PER_DEVICE_LIMIT?: string;
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT: string;
  SENTRY_RELEASE?: string;
}

export interface DeviceRow {
  id: number;
  encryption_public_key: string;
  last_seen_at: number;
  seq_counter: number;
}

export interface AppEnv {
  Bindings: Env;
  Variables: {
    rawBody: ArrayBuffer;
    publicKey: string;
    device: DeviceRow;
    language: LanguageCode;
  };
}
