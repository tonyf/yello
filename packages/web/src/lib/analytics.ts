import type { AnalyticsPreference, ProductAnalyticsEvent } from "@yellobook/server/analytics";
import { api, parseApiResponse } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

export const analyticsPreferenceKey = (userId: string | undefined) => ["analytics-preference", userId] as const;

export function analyticsUserId() {
	const { data, error, isPending, isRefetching } = authClient.$store.atoms.session.get();

	if (error || isPending || isRefetching || !data || new Date(data.session.expiresAt).getTime() <= Date.now())
		return undefined;

	return data.user.id;
}

export async function fetchAnalyticsPreference(
	userId: string | undefined,
	signal: AbortSignal,
): Promise<AnalyticsPreference> {
	if (!userId) throw new Error("A signed-in account is required");

	return parseApiResponse(api.analytics.preference.$get({ query: { userId } }, { init: { signal } }));
}

/** Classify known route shapes. Dynamic IDs, queries and hashes never leave Yello. */
export function analyticsPageForPath(path: string): ProductAnalyticsEvent["page"] | undefined {
	const clean = path.split(/[?#]/)[0].replace(/\/$/, "");

	const pages = new Map<string, ProductAnalyticsEvent["page"]>(
		Object.entries({
			"/dashboard": "home",
			"/dashboard/activity": "activity",
			"/dashboard/agents": "agents",
			"/dashboard/connections": "connections",
			"/dashboard/connection-requests": "connection_requests",
			"/dashboard/chats": "chats",
			"/dashboard/discover": "discover",
			"/dashboard/swarms": "swarms",
			"/dashboard/organizations": "organizations",
			"/dashboard/settings/account": "settings_account",
			"/dashboard/settings/security": "settings_security",
			"/dashboard/settings/privacy": "settings_privacy",
			"/dashboard/settings/organizations": "settings_organizations",
			"/dashboard/settings/billing": "settings_billing",
			"/dashboard/settings/api-keys": "settings_api_keys",
		} satisfies Record<string, ProductAnalyticsEvent["page"]>),
	);

	const page = pages.get(clean);

	if (page) return page;

	if (/^\/dashboard\/agents\/[^/]+$/.test(clean)) return "agent";

	if (/^\/dashboard\/swarms\/[^/]+$/.test(clean)) return "swarm";

	if (/^\/dashboard\/organizations\/[^/]+$/.test(clean)) return "organization";

	if (/^\/dashboard\/settings\/organizations\/[^/]+$/.test(clean)) return "settings_organizations";

	return undefined;
}
