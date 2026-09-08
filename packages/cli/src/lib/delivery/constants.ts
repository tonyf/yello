/** Every protocol limit and cadence used by native delivery, in one reviewable place. */

/** Local journal schema. Any other version is refused without migration or deletion. */
export const SCHEMA_VERSION = 7;

/** SSE frame and unfinished-frame limit; the server caps chat records at 1 MiB but events are references only. */
export const MAX_FRAME_BYTES = 64 * 1024;
/** Error bodies read from non-stream responses. */
export const MAX_ERROR_BODY_BYTES = 256 * 1024;
/** Connection establishment and heartbeat gap before a stream is treated as dead. */
export const STREAM_TIMEOUT_MS = 20_000;
/** Decode transport chunks in slices so one coalesced read cannot block for long. */
export const DECODE_SLICE_BYTES = 8192;

/** Prepared batches retained locally before the stream is paused (each server batch is one chat record). */
export const QUEUE_LIMIT = 256;
/** Server batches accepted from one stream event. */
export const MAX_BATCHES_PER_EVENT = 8;
/** Acknowledged batch IDs retained per receiver for idempotent repeat acknowledgements. */
export const RECEIPT_HISTORY = 1000;

/** A native offer that is not acknowledged within this window is offered again. */
export const REOFFER_MS = 120_000;
/** Offers of one batch before the receiver reports `receipt_overdue` and waits for a person. */
export const MAX_OFFERS = 3;
/** Native readiness may be reused for maintenance for this long; submissions always re-check. */
export const READINESS_MAX_AGE_MS = 5_000;
/** Status is `ready` only while the stream produced an event this recently. */
export const STREAM_FRESH_MS = 60_000;
/** Bounded catch-up read performed by turn-boundary hooks when no worker owns the stream. */
export const CATCH_UP_IDLE_MS = 750;
export const CATCH_UP_MAX_MS = 4_000;

/** Engine loop pacing. */
export const TICK_IDLE_MS = 1000;
export const TICK_BUSY_MS = 100;
export const RETRY_BASE_MS = 500;
export const RETRY_MAX_MS = 30_000;

/** Worker stop and identity switch. */
export const WORKER_STOP_WAIT_MS = 5_000;
export const WORKER_START_WAIT_MS = 1_000;
export const WORKER_LOG_LIMIT_BYTES = 1024 * 1024;

/** Codex app-server. */
export const CODEX_RPC_TIMEOUT_MS = 15_000;
export const CODEX_PREFLIGHT_TIMEOUT_MS = 3_000;
export const CODEX_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
/** The oldest app-server release verified to accept `turn/start` with `toolOutput` during an active turn. */
export const CODEX_ACTIVE_TURN_MIN_VERSION = "0.153.4";

/** Hook input size. */
export const MAX_HOOK_INPUT_BYTES = 1024 * 1024;
