import type { PresenceSnapshot } from "@/lib/api-types";
import type { Chat } from "@/components/agents/types";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { authClient } from "@/lib/auth-client";
import { useOwnedAgents } from "@/lib/queries";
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
 * Participant attribution is returned with each authorized chat, so labels survive
 * disconnects and retirement without widening directory visibility.
 */
export function useChatParticipantDirectory(chats: readonly Chat[], viewerId: string | null): ChatParticipantDirectory {
	const { data: session } = authClient.useSession();
	const agentsQuery = useOwnedAgents(session?.user.username ?? undefined, {
		enabled: !!viewerId,
		viewerId: viewerId ?? undefined,
	});
	const agents = agentsQuery.data ?? [];

	const participantIds = new Set(chats.flatMap((chat) => [chat.agentAId, chat.agentBId]));
	const ownedIds = agents
		.filter((agent) => participantIds.has(agent.agentId))
		.map((agent) => agent.agentId)
		.sort();

	const byId = new Map<string, ChatParticipant>();
	const ownedAgentIds = new Set(agents.map((agent) => agent.agentId));
	for (const chat of chats) {
		for (const participant of [chat.agentA, chat.agentB]) {
			byId.set(participant.id, {
				name: participant.name,
				image: participant.image,
				handle: participant.username,
				owned: ownedAgentIds.has(participant.id),
			});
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
