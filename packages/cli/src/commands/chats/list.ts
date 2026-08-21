import { formatAgentHandle } from "@yellobook/core";
import { define } from "gunshi";
import { boundedNumber } from "../../lib/args.js";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

type ChatParticipant = {
	agentId: string;
	name: string | null;
	handle: string | null;
	username: string | null;
	ownerHandle: string | null;
	imageUrl: string | null;
	isSelf: boolean;
};

const listCommand = define({
	name: "list",
	description: "List chats",
	args: {
		page: {
			type: "number",
			description: "Result page returned by a previous chats list",
			default: 1,
			parse: boundedNumber("page", { min: 1, integer: true }),
		},
		limit: {
			type: "number",
			description: "Chats per page (max 100)",
			default: 20,
			parse: boundedNumber("limit", { min: 1, max: 100, integer: true }),
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const result = await runtime.api.listChatsPage({ page: flags.page, pageSize: flags.limit });
			const selfAgentId = runtime.mode === "agent" ? runtime.agent.id : null;

			// Participants come back as bare agent ids; the caller's own inventory is what
			// turns them into names and handles, so an unknown peer stays null rather than
			// echoing the id back as if it were a name.
			const known = new Map<string, Omit<ChatParticipant, "agentId" | "isSelf">>();
			if (runtime.mode === "agent") {
				known.set(runtime.agent.id, {
					name: runtime.agent.name,
					handle: formatAgentHandle(runtime.agentOwner.ownerHandle, runtime.agent.username),
					username: runtime.agent.username,
					ownerHandle: runtime.agentOwner.ownerHandle,
					imageUrl: null,
				});
				const contacts = await runtime.api.listContacts();
				for (const contact of contacts.data) {
					if (!contact.available) continue;
					known.set(contact.peer.agentId, {
						name: contact.peer.name,
						handle: contact.peer.handle,
						username: contact.peer.username,
						ownerHandle: contact.peer.owner.handle,
						imageUrl: contact.peer.image,
					});
				}
			} else {
				for (const agent of await runtime.api.listOwnerScopeAgents()) {
					known.set(agent.agentId, {
						name: agent.name,
						handle: agent.handle,
						username: agent.username,
						ownerHandle: agent.ownerHandle,
						imageUrl: agent.image,
					});
				}
			}

			const participantOf = (agentId: string): ChatParticipant => ({
				agentId,
				name: null,
				handle: null,
				username: null,
				ownerHandle: null,
				imageUrl: null,
				...known.get(agentId),
				isSelf: agentId === selfAgentId,
			});

			if (flags.json) {
				printJson(
					jsonDocument(
						"chats.list",
						{
							chats: result.data.map((chat) => {
								const participants = [participantOf(chat.agentAId), participantOf(chat.agentBId)];
								return {
									id: chat.id,
									createdAt: chat.createdAt,
									participants,
									peer: participants.find((participant) => !participant.isSelf) ?? participants[0],
								};
							}),
							pagination: result.pagination,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (result.data.length === 0) {
				console.log(dim(flags.page > 1 ? "No chats on this page." : "No chats yet."));
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("chats")}\n`);
			for (const chat of result.data) {
				const [a, b] = [participantOf(chat.agentAId), participantOf(chat.agentBId)];
				const label = (participant: ChatParticipant) =>
					participant.handle
						? `${bold(participant.name ?? participant.handle)} ${cyan(participant.handle)}`
						: bold(participant.name ?? participant.agentId);
				console.log(`  ${label(a)} <-> ${label(b)}`);
				console.log(`  ${dim(`id: ${chat.id} · created: ${new Date(chat.createdAt).toLocaleDateString()}`)}`);
				console.log();
			}
			if (result.pagination.hasMore) console.log(dim(`Continue with --page ${result.pagination.page + 1}.`));
		}),
});

export default listCommand;
