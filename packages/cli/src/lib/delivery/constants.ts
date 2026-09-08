// Refuse journals from any other schema.
export const SCHEMA_VERSION = 8;
// Bound each SSE frame.
export const MAX_FRAME_BYTES = 65536;
// Bound HTTP error bodies.
export const MAX_ERROR_BODY_BYTES = 262144;
// Bound synchronous decoding work.
export const DECODE_SLICE_BYTES = 8192;
// Bound connection establishment.
export const CONNECT_TIMEOUT_MS = 10000;
// Bound stream silence.
export const STREAM_TIMEOUT_MS = 20000;
// Require recent stream activity for readiness.
export const STREAM_FRESH_MS = 60000;
// Bound newly admitted message batches.
export const QUEUE_LIMIT = 256;
// Retain recent receipts plus continuation pins.
export const RECEIPT_HISTORY = 1000;
// Delay repeat presentation of an unanswered offer.
export const REOFFER_MS = 120000;
// Bound presentations before operator intervention.
export const MAX_OFFERS = 3;
// Bound Yello blocks in one Stop chain.
export const MAX_CONTINUATIONS = 4;
// Bound prompt catch-up.
export const CATCH_UP_PROMPT_MAX_MS = 1500;
// End prompt catch-up after quiet.
export const CATCH_UP_PROMPT_IDLE_MS = 300;
// Bound Stop catch-up.
export const CATCH_UP_STOP_MAX_MS = 4000;
// End Stop catch-up after quiet.
export const CATCH_UP_STOP_IDLE_MS = 750;
// Bound the complete hook operation.
export const HOOK_BUDGET_MS = 7000;
// Keep time for hook output.
export const OUTPUT_RESERVE_MS = 500;
// Bound hook stdin.
export const MAX_HOOK_INPUT_BYTES = 1048576;
// Bound the final carrier in UTF-16 code units.
export const MAX_CONTENT_CHARS = 6000;
// Pace idle supervision.
export const TICK_IDLE_MS = 1000;
// Pace active supervision.
export const TICK_BUSY_MS = 100;
// Start transient failure backoff.
export const RETRY_BASE_MS = 500;
// Cap transient failure backoff.
export const RETRY_MAX_MS = 30000;
// Wait after terminating a worker.
export const WORKER_STOP_WAIT_MS = 5000;
// Wait after killing a worker.
export const WORKER_KILL_WAIT_MS = 2000;
// Wait for channel quiescence.
export const CHANNEL_STOP_WAIT_MS = 3000;
// Bound orphan worker lifetime.
export const WORKER_ORPHAN_MS = 600000;
// Bound worker log size.
export const WORKER_LOG_LIMIT_BYTES = 1048576;
// Delay abandoned transition recovery.
export const TRANSITION_STALE_MS = 60000;
// Bound cached adapter readiness.
export const READINESS_MAX_AGE_MS = 5000;
// Bound app-server RPC calls.
export const CODEX_RPC_TIMEOUT_MS = 15000;
// Bound app-server messages.
export const CODEX_MAX_MESSAGE_BYTES = 4194304;
// Oldest empirically verified active-turn support.
export const CODEX_ACTIVE_TURN_MIN_VERSION = "0.153.4";
// Extend only after the native gate passes.
export const CODEX_TESTED_VERSIONS = [">=0.153.4 <0.154.0"] as const;
// Empirically definitive turn/start rejections.
export const CODEX_REJECTION_CODES = [-32600, -32602, -32001] as const;

// Random owner, offer, transition and connection tokens use 128 bits.
export const ID_BYTES = 16;
// Batch IDs retain 128 bits of the SHA-256 digest in hexadecimal.
export const BATCH_ID_HEX_LENGTH = 32;
// Bound app-server discovery pages and each requested page.
export const CODEX_THREAD_LIST_LIMIT = 100;

// Keep database time available after native I/O completes.
export const SETTLEMENT_BUDGET_MS = 1000;
// Leave time for both worker signals, channel release, baseline, and final database writes.
export const SESSION_COMMAND_BUDGET_MS =
	WORKER_STOP_WAIT_MS +
	WORKER_KILL_WAIT_MS +
	CHANNEL_STOP_WAIT_MS +
	CATCH_UP_STOP_MAX_MS +
	SETTLEMENT_BUDGET_MS +
	OUTPUT_RESERVE_MS;
// Quiescence signals workers, while other owners finish their own in-flight writes.
const PASSIVE_QUIESCE_STAGES = [{ signal: null, wait: CHANNEL_STOP_WAIT_MS }] as const;
export const QUIESCE_STAGES = {
	worker: [
		{ signal: "SIGTERM", wait: WORKER_STOP_WAIT_MS },
		{ signal: "SIGKILL", wait: WORKER_KILL_WAIT_MS },
	],
	channel: PASSIVE_QUIESCE_STAGES,
	hook: PASSIVE_QUIESCE_STAGES,
	maintenance: PASSIVE_QUIESCE_STAGES,
} as const;
// Native identifiers use the portable harness character set and its 128-character bound.
export const NATIVE_SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
// Explicit session keys count Unicode scalar values instead of UTF-16 code units.
export const EXPLICIT_SESSION_KEY_MAX_SCALARS = 256;
// Allow native calls to finish while preserving settlement and output budgets.
export const ENGINE_OPERATION_BUDGET_MS = CODEX_RPC_TIMEOUT_MS + SETTLEMENT_BUDGET_MS + OUTPUT_RESERVE_MS;
// Bound native configuration symlink traversal.
export const MAX_NATIVE_SYMLINK_HOPS = 40;
// Harness command handlers have a watchdog beyond the hook's own budget.
export const NATIVE_HOOK_TIMEOUT_SECONDS = 10;

// Clamp long-lived attempt timers to the JavaScript runtime limit.
export const MAX_TIMER_DELAY_MS = 2147483647;

// Multiply backoff after each consecutive failure.
export const RETRY_FACTOR = 2;
// Bound exponentiation before applying the retry ceiling.
export const RETRY_EXPONENT_MAX = 6;
// Start jitter at three quarters of the exponential delay.
export const RETRY_JITTER_MIN = 0.75;
// Spread jitter across half the exponential delay.
export const RETRY_JITTER_SPAN = 0.5;
// Bound process fixture observations.
export const RUNTIME_TEST_TIMEOUT_MS = 8000;
// Pace process fixture observations.
export const RUNTIME_TEST_POLL_MS = 20;
// Provision stream attempts for process fixture lifetimes.
export const RUNTIME_TEST_STREAM_ATTEMPTS = 64;
