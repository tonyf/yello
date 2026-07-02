export function formatAgentHandle(ownerHandle: string | null | undefined, username: string | null | undefined) {
	return ownerHandle && username ? `${ownerHandle}/${username}` : (username ?? "");
}
