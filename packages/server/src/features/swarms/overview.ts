import { queryPresenceSnapshots } from "@server/features/presence/presence";

type Member = { swarmId: string; agentProfileId: string; name: string };

type Overview = {
	memberCount: number;
	members: { agentProfileId: string; name: string }[];
	online: number;
	offline: number;
	unknown: number;
};

/** Input contains only live, current members of swarms already authorized by the caller. */
export async function summarizeSwarmMembers(rows: Member[], readPresence = queryPresenceSnapshots) {
	const agentIds = [...new Set(rows.map((row) => row.agentProfileId))];
	const presence = new Map<string, "online" | "offline" | "unknown">();

	for (let i = 0; i < agentIds.length; i += 100) {
		const result = await readPresence({ agentIds: agentIds.slice(i, i + 100) });

		for (const snapshot of result.snapshots)
			presence.set(snapshot.agentId, result.available ? snapshot.status : "unknown");
	}

	const overviews = new Map<string, Overview>();

	for (const row of rows) {
		const overview = overviews.get(row.swarmId) ?? { memberCount: 0, members: [], online: 0, offline: 0, unknown: 0 };
		overview.memberCount++;
		overview[presence.get(row.agentProfileId) ?? "unknown"]++;

		if (overview.members.length < 3) overview.members.push({ name: row.name, agentProfileId: row.agentProfileId });
		overviews.set(row.swarmId, overview);
	}

	return overviews;
}
