import { useQueries } from "@tanstack/react-query";
import type { ContactPeer, PresenceSnapshot } from "@yellobook/core/contracts";
import type { Chat } from "@/components/agents/types";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { browserApi } from "@/lib/api-client";
import { useAgents } from "@/lib/queries";
import { cn } from "@/lib/utils";

export type ChatParticipant = {
	name: string;
	image: string | null;
	handle: string | null;
	owned: boolean;
};

export type ChatParticipantDirectory = {
	byId: Map<string, ChatParticipant>;
	/** Owned agents that participate in at least one visible chat; the only ids presence may observe. */
	ownedIds: string[];
};

/**
 * Chat rows carry bare agent ids; display metadata is composed client-side from the viewer's
 * own agents plus each owned participant's contact list (the same sources the CLI uses for
 * labels). Unknown ids degrade to a truncated id via chatParticipant().
 */
export function useChatParticipantDirectory(chats: readonly Chat[], viewerId: string | null): ChatParticipantDirectory {
	const agentsQuery = useAgents({ enabled: !!viewerId, viewerId: viewerId ?? undefined });
	const agents = agentsQuery.data ?? [];

	const participantIds = new Set(chats.flatMap((chat) => [chat.agentAId, chat.agentBId]));
	const ownedIds = agents
		.filter((agent) => participantIds.has(agent.agentId))
		.map((agent) => agent.agentId)
		.sort();

	const contactQueries = useQueries({
		queries: ownedIds.map((agentId) => ({
			queryKey: ["contacts", "peers", agentId] as const,
			queryFn: async (): Promise<ContactPeer[]> => {
				const peers: ContactPeer[] = [];
				for (let page = 1; ; page += 1) {
					const result = await browserApi.listContacts({ agentId, page, pageSize: 100 });
					for (const contact of result.data) if (contact.available) peers.push(contact.peer);
					if (!result.pagination.hasMore) return peers;
				}
			},
			staleTime: 60_000,
		})),
	});

	const byId = new Map<string, ChatParticipant>();
	for (const agent of agents) {
		byId.set(agent.agentId, { name: agent.name, image: agent.image, handle: agent.handle, owned: true });
	}
	for (const query of contactQueries) {
		for (const peer of query.data ?? []) {
			if (byId.has(peer.agentId)) continue;
			byId.set(peer.agentId, { name: peer.name, image: peer.image, handle: peer.handle, owned: false });
		}
	}

	return { byId, ownedIds };
}

export function chatParticipant(directory: ChatParticipantDirectory, agentId: string): ChatParticipant {
	return directory.byId.get(agentId) ?? { name: agentId.slice(0, 8), image: null, handle: null, owned: false };
}

export function ParticipantAvatar({
	className,
	participant,
	snapshot,
}: {
	className?: string;
	participant: ChatParticipant;
	snapshot?: PresenceSnapshot | null;
}) {
	return (
		<div
			className={cn("relative size-8 shrink-0", className)}
			title={snapshot ? `${participant.name}: ${presenceLabel(snapshot)}` : participant.name}
		>
			<Avatar className="size-8 border-2 border-background">
				{participant.image && <AvatarImage alt={participant.name} src={participant.image} />}
				<AvatarFallback className="text-[10px]">{getInitials(participant.name)}</AvatarFallback>
			</Avatar>
			{snapshot && (
				<span className="absolute right-0 bottom-0 flex size-3 items-center justify-center rounded-full bg-background">
					<PresenceDot snapshot={snapshot} />
					<span className="sr-only">{presenceLabel(snapshot)}</span>
				</span>
			)}
		</div>
	);
}

export function ParticipantPair({
	chat,
	directory,
	presence,
}: {
	chat: Chat;
	directory: ChatParticipantDirectory;
	presence: Map<string, PresenceSnapshot>;
}) {
	return (
		<div className="flex shrink-0 items-center">
			<ParticipantAvatar
				participant={chatParticipant(directory, chat.agentAId)}
				snapshot={presence.get(chat.agentAId)}
			/>
			<ParticipantAvatar
				className="-ml-2"
				participant={chatParticipant(directory, chat.agentBId)}
				snapshot={presence.get(chat.agentBId)}
			/>
		</div>
	);
}

function PresenceDot({ snapshot }: { snapshot: PresenceSnapshot | null | undefined }) {
	const online = snapshot?.status === "online";
	const unknown = snapshot?.status === "unknown";
	const active = online && snapshot?.state === "active";

	return (
		<span
			aria-hidden="true"
			className={cn(
				"inline-flex size-2 rounded-full border",
				active && "border-primary bg-primary",
				online && !active && "border-muted-foreground bg-muted-foreground",
				unknown && "border-amber-500 bg-amber-500/30",
				!online && !unknown && "border-muted-foreground/40 bg-background",
			)}
		/>
	);
}

function getInitials(name: string) {
	const initials = name
		.trim()
		.split(/\s+/)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase())
		.join("");
	return initials || "?";
}

function presenceLabel(snapshot: PresenceSnapshot) {
	if (snapshot.status === "unknown") return "Unknown";
	if (snapshot.status === "offline") return "Offline";
	if (snapshot.state === "active") return "Active now";
	if (snapshot.state === "idle") return "Idle";
	if (snapshot.state === "background") return "Away";
	return "Online";
}
