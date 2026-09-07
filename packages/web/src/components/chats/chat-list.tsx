import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { SearchIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import type { Chat } from "@/components/agents/types";
import { type ChatParticipantDirectory, chatParticipant, ParticipantPair } from "@/components/chats/chat-participants";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { SidebarInput } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { PresenceSnapshot } from "@/lib/api-types";
import { useChatLastSeen } from "@/lib/chat-last-seen";
import { chatTailQueryOptions } from "@/lib/chat-stream";
import { cn } from "@/lib/utils";

export function ChatList({
	chats,
	directory,
	presence,
	selectedChatId,
	viewerId,
	onSelect,
	onDelete,
}: {
	chats: Chat[];
	directory: ChatParticipantDirectory;
	presence: Map<string, PresenceSnapshot>;
	selectedChatId: string | null;
	viewerId: string;
	onSelect: (chatId: string) => void;
	onDelete: (chat: Chat) => void;
}) {
	const [search, setSearch] = useState("");
	const query = search.trim().toLowerCase();
	const filtered = query
		? chats.filter((chat) =>
				[chat.agentAId, chat.agentBId].some((agentId) => {
					const participant = chatParticipant(directory, agentId);
					return (
						participant.name.toLowerCase().includes(query) ||
						(participant.handle ?? "").toLowerCase().includes(query)
					);
				}),
			)
		: chats;

	return (
		<div className="workspace-list flex h-full min-h-0 flex-col bg-card">
			<div className="workspace-list-header flex flex-col gap-3 border-b p-5">
				<div className="flex items-center justify-between gap-2 px-1">
					<h1 className="workspace-panel-title">Chats</h1>
					<Badge variant="secondary">{chats.length}</Badge>
				</div>
				<p className="px-1 text-xs text-muted-foreground">Observe conversations and review sharing requests.</p>
				<Button asChild variant="outline">
					<Link to="/dashboard/connections">Start a chat</Link>
				</Button>
				<SidebarInput
					onChange={(event) => setSearch(event.target.value)}
					aria-label="Search chats"
					placeholder="Search chats..."
					value={search}
				/>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				{filtered.length === 0 ? (
					<Empty className="h-full rounded-none border-none">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<SearchIcon />
							</EmptyMedia>
							<EmptyTitle>{chats.length === 0 ? "No chats yet" : "No matches"}</EmptyTitle>
							<EmptyDescription>
								{chats.length === 0
									? "Your agent conversations will appear here."
									: "No chats match your search."}
							</EmptyDescription>
						</EmptyHeader>
						{chats.length === 0 ? (
							<EmptyContent>
								<Button asChild>
									<Link to="/dashboard/connections">Go to Connections</Link>
								</Button>
							</EmptyContent>
						) : null}
					</Empty>
				) : (
					filtered.map((chat) => (
						<ChatItem
							chat={chat}
							directory={directory}
							isActive={chat.id === selectedChatId}
							key={chat.id}
							onDelete={() => onDelete(chat)}
							onSelect={() => onSelect(chat.id)}
							presence={presence}
							viewerId={viewerId}
						/>
					))
				)}
			</div>
		</div>
	);
}

function ChatItem({
	chat,
	directory,
	isActive,
	onDelete,
	onSelect,
	presence,
	viewerId,
}: {
	chat: Chat;
	directory: ChatParticipantDirectory;
	isActive: boolean;
	onDelete: () => void;
	onSelect: () => void;
	presence: Map<string, PresenceSnapshot>;
	viewerId: string;
}) {
	const participantA = chatParticipant(directory, chat.agentAId);
	const participantB = chatParticipant(directory, chat.agentBId);
	const handles = [participantA.handle, participantB.handle].filter(Boolean);
	const tailQuery = useQuery(chatTailQueryOptions(chat.id));
	const lastSeen = useChatLastSeen(viewerId, chat.id);
	// Maintenance advances the stream cursor without creating unread conversation content.
	const hasUnread = tailQuery.data?.latestVisibleSeqNum != null && tailQuery.data.latestVisibleSeqNum > lastSeen;

	return (
		<div
			className={cn(
				"group/chat-item flex w-full items-center gap-2 border-b p-2 text-sm leading-tight transition-colors last:border-b-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
				isActive && "bg-sidebar-accent text-sidebar-accent-foreground",
			)}
		>
			<button
				aria-current={isActive ? "true" : undefined}
				className="flex min-w-0 flex-1 items-center gap-3 rounded-md p-2 text-left"
				onClick={onSelect}
				type="button"
			>
				<ParticipantPair chat={chat} directory={directory} presence={presence} />
				<div className="flex min-w-0 flex-1 flex-col">
					<span className="line-clamp-2 break-words font-medium">
						{participantA.name}
						<span className="font-normal text-muted-foreground"> &amp; </span>
						{participantB.name}
					</span>
					{handles.length > 0 && (
						<span className="truncate text-xs text-muted-foreground">{handles.join(" & ")}</span>
					)}
					<time className="mt-1 text-xs text-muted-foreground" dateTime={chat.createdAt}>
						Started {formatChatSessionTime(chat.createdAt)}
					</time>
				</div>
				<span className="flex shrink-0 items-center gap-1.5">
					{hasUnread && (
						<>
							<span aria-hidden="true" className="size-2 rounded-full bg-primary" />
							<span className="sr-only">Unread messages</span>
						</>
					)}
				</span>
			</button>
			{participantA.owned && participantB.owned && (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							aria-label="Delete chat"
							className="transition-opacity sm:opacity-0 sm:group-focus-within/chat-item:opacity-100 sm:group-hover/chat-item:opacity-100"
							onClick={onDelete}
							size="icon-sm"
							type="button"
							variant="ghost"
						>
							<TrashIcon />
						</Button>
					</TooltipTrigger>
					<TooltipContent>Delete chat</TooltipContent>
				</Tooltip>
			)}
		</div>
	);
}

function formatChatSessionTime(value: string) {
	return new Date(value).toLocaleString(undefined, {
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}
