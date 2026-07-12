import { formatAgentHandle as formatCoreAgentHandle } from "@yellobook/core";

export function formatAgentHandle(ownerHandle: string | null | undefined, username: string | null | undefined): string {
	return formatCoreAgentHandle(ownerHandle, username) ?? username ?? "";
}
