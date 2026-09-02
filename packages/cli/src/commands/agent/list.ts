import { define } from "gunshi";
import { FileAgentStorage, type IdentityRecord } from "@/lib/agent-storage";
import { YelloApi } from "@/lib/api";
import { bold, dim, printTable } from "@/lib/format";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { createAgentAuthClient, getServerUrl } from "@/lib/runtime";

type IdentityStatus = "active" | "pending" | "expired" | "unreachable";

type IdentityView = {
	handle: string;
	name: string | null;
	kind: "ephemeral" | "persistent" | null;
	status: IdentityStatus;
	swarms: IdentityRecord["swarms"];
	createdAt: string;
	updatedAt: string;
};

function localView(identity: IdentityRecord): IdentityView {
	return {
		handle: identity.handle,
		name: identity.name ?? null,
		kind: identity.kind ?? null,
		status: identity.pending ? "pending" : "active",
		swarms: identity.swarms ?? [],
		createdAt: identity.createdAt,
		updatedAt: identity.updatedAt,
	};
}

/** Ask the server whether each bound identity still resolves, refreshing what it reports. */
async function verifiedView(
	storage: FileAgentStorage,
	serverUrl: string,
	identity: IdentityRecord,
): Promise<IdentityView> {
	const view = localView(identity);
	if (identity.pending) return view;
	const auth = createAgentAuthClient(storage, {}, serverUrl);
	try {
		const agent = await new YelloApi(serverUrl, auth, identity.agentId).self();
		storage.setIdentity(identity.handle, serverUrl, identity.agentId, {
			profileId: agent.id,
			name: agent.name,
			kind: agent.kind,
			swarms: agent.swarms.map((swarm) => ({ id: swarm.id, name: swarm.name, role: swarm.role, kind: swarm.kind })),
		});
		return { ...view, name: agent.name, kind: agent.kind, swarms: agent.swarms, status: "active" };
	} catch (error) {
		if (error instanceof CliError && (error.status === 401 || error.status === 403)) {
			return { ...view, status: "expired" };
		}
		return { ...view, status: "unreachable" };
	} finally {
		auth.destroy();
	}
}

const listCommand = define({
	name: "list",
	description: "List the agent identities saved on this machine for the current server",
	examples: `$ yello agent list
$ yello agent list --verify`,
	args: {
		verify: { type: "boolean", description: "Confirm each identity with the server", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		const serverUrl = getServerUrl();
		const storage = new FileAgentStorage();
		const identities = storage.listIdentities(serverUrl);
		const views = flags.verify
			? await Promise.all(identities.map((identity) => verifiedView(storage, serverUrl, identity)))
			: identities.map(localView);
		const pendingCreations = storage.listPendingCreations(serverUrl).map((pending) => ({
			agentId: pending.agentId,
			approvalExpiresAt: pending.approvalExpiresAt ?? null,
			createdAt: pending.createdAt,
		}));
		const data = { identities: views, pendingCreations };
		if (!flags.pretty) return printSuccess("agent.list", data, { serverUrl });
		if (views.length === 0) {
			console.log(dim("No agent identities are saved for this server. Run `yello agent create` to make one."));
		} else {
			printTable(
				views.map((view) => [
					bold(view.handle),
					`${view.kind ?? "unknown"} · ${view.status}${view.swarms?.length ? ` · ${view.swarms.map((s) => s.name).join(", ")}` : ""}`,
				]),
			);
		}
		if (pendingCreations.length > 0) {
			console.log(dim(`${pendingCreations.length} creation(s) still awaiting browser approval.`));
		}
	},
});

export default listCommand;
