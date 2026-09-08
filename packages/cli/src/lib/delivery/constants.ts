/** Client resource limits and lifecycle timings. Wire limits live in delivery-protocol. */
export { MAX_DELIVERY_REFERENCES } from "@yellobook/server/delivery-protocol";
export const RECEIVER_SCHEMA_VERSION = 6;
export const MAX_FRAME_BYTES = 64 * 1024;
export const FRAME_DECODE_CHUNK_BYTES = 8192;
export const MAX_ERROR_RESPONSE_BYTES = 256 * 1024;
export const MAX_CODEX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MAX_QUEUED_BATCHES = 8;
export const MAX_RETAINED_RECEIPTS = 1000;
export const HTTP_TIMEOUT_MS = 20_000;
export const CODEX_RPC_TIMEOUT_MS = 15_000;
export const AUTH_CHECK_INTERVAL_MS = 30_000;
export const READINESS_CACHE_MS = 5000;
export const RECEIPT_OVERDUE_MS = 120_000;
export const STATUS_SCAN_MAX_AGE_MS = 60_000;
export const CLAUDE_REOFFER_INTERVAL_MS = 60_000;
export const MAX_CLAUDE_OFFERS = 3;
export const WORKER_POLL_MS = 1000;
export const CHANNEL_CONTROL_POLL_MS = 100;
export const CHANNEL_REATTACH_DELAY_MS = 1000;
export const MAX_RETRY_DELAY_MS = 30_000;

// First version verified to accept external tool output during an active turn.
// Later stable versions retain that path; unknown/older versions wait for idle.
export const CODEX_ACTIVE_DELIVERY_MIN_VERSION = "0.153.4";
