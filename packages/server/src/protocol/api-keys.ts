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
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const API_KEY_PREFIX = "yello_";

export const API_KEY_HEADER = "x-api-key";
