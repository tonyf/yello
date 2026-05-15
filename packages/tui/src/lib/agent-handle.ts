export function formatAgentHandle(orgSlug: string | null | undefined, username: string | null | undefined) {
	return orgSlug && username ? `${orgSlug}/${username}` : (username ?? "");
}
