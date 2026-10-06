// Encoded 100k-character content plus the maximum 32,768-span local PII report.
export const API_BODY_LIMIT_BYTES = 4 * 1024 * 1024;

// 100 S2 records (at most 1 MiB each), duplicated in structuredContent and
// further escaped text. This also covers native 262,144-code-unit drafts.
export const MCP_RESPONSE_BODY_LIMIT_BYTES = 384 * 1024 * 1024;
