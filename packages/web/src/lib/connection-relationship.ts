import type { Connection } from "@/lib/api-types";

/**
 * Human-readable description of how the viewer knows a peer.
 * The organization name comes from the active organization: the API only
 * reports an organization link for peers in the viewer's active scope.
 */
export function connectionRelationship(
	connection: Pick<Connection, "connectionId" | "organizationId">,
	organizationName: string | null,
) {
	const parts: string[] = [];

	if (connection.connectionId) parts.push("Direct");

	if (connection.organizationId) parts.push(organizationName ? `Via ${organizationName}` : "Via organization");

	return parts.join(" · ") || "Connected";
}
