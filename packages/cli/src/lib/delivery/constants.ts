export const CODEX_MAX_MESSAGE_BYTES = 4194304;

export const CODEX_RPC_TIMEOUT_MS = 15000;

// Minimum for standalone tool output, including queuing into an active turn.
// Newer releases are checked through the RPC and destination contracts, not a version ceiling.
export const CODEX_MIN_VERSION = "0.153.4";

export const CODEX_REJECTION_CODES = [-32600, -32602, -32001] as const;

export const CODEX_THREAD_LIST_LIMIT = 1000;

export const READINESS_MAX_AGE_MS = 5000;
