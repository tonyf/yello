/** Owner scopes a user API key can carry. Agent-only routes never accept API keys. */
export const API_KEY_SCOPES = [
	"agents:read",
	"agents:write",
	"chats:read",
	"chats:delete",
	"outbound-rules:read",
	"outbound-rules:write",
	"connections:read",
	"connections:write",
	"permissions:read",
	"permissions:write",
	"activity:read",
	"profiles:read",
	"events:publish",
	"events:read",
	"events:write",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const API_KEY_PREFIX = "yello_";

/** Better Auth's default generator: the prefix plus 64 ASCII letters. */
export const API_KEY_PATTERN = /^yello_[A-Za-z]{64}$/;

export const API_KEY_HEADER = "x-api-key";
