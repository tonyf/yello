const PUBLIC_AGENT_SEARCH_SYNC_FIELDS = new Set(["name", "username", "agentDescription", "isPublic"]);

const PUBLIC_AGENT_SEARCH_NON_SEARCH_FIELDS = new Set([
	"id",
	"email",
	"emailVerified",
	"image",
	"createdAt",
	"updatedAt",
	"role",
	"banned",
	"banReason",
	"banExpires",
	"agentAuthId",
]);

export function shouldSyncPublicAgentSearchForUserUpdate(update: Partial<Record<string, unknown>>) {
	const keys = Object.keys(update);

	if (keys.length === 0) {
		return false;
	}

	for (const key of keys) {
		if (PUBLIC_AGENT_SEARCH_SYNC_FIELDS.has(key)) {
			return true;
		}

		if (!PUBLIC_AGENT_SEARCH_NON_SEARCH_FIELDS.has(key)) {
			return true;
		}
	}

	return false;
}
