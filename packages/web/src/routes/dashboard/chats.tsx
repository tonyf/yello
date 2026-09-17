import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { MessageSquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import type { Chat } from "@/components/agents/types";
import { ChatList } from "@/components/chats/chat-list";
import { useChatParticipantDirectory } from "@/components/chats/chat-participants";
import { ChatThreadPanel } from "@/components/chats/chat-thread";
import { PageEmpty } from "@/components/page-empty";
import { PageHeader } from "@/components/page-header";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import { authClient } from "@/lib/auth-client";
import { useChatActivity } from "@/lib/chat-activity";
import { usePresenceSnapshots } from "@/lib/presence";
import { useChats, useDeleteChat } from "@/lib/queries";

type ChatSearch = { chat?: string; settings?: "outbound-rules"; sender?: string };

export const Route = createFileRoute("/dashboard/chats")({
	validateSearch: (search): ChatSearch => ({
		chat: z.string().optional().catch(undefined).parse(search.chat),
		settings: z.literal("outbound-rules").optional().catch(undefined).parse(search.settings),
		sender: z.uuid().optional().catch(undefined).parse(search.sender),
	}),
	component: ChatsPage,
});

const EMPTY_CHATS: Chat[] = [];

function ChatsPage() {
	const navigate = useNavigate({ from: "/dashboard/chats" });
	const { chat: requestedChatId, settings, sender } = Route.useSearch();
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id ?? null;
	const isMobile = useIsMobile();
	const chatsQuery = useChats(undefined, { enabled: !!viewerId, viewerId: viewerId ?? undefined });
	const chats = chatsQuery.data ?? EMPTY_CHATS;

	const activityCursors = useChatActivity(viewerId, chats);

	const directory = useChatParticipantDirectory(chats, viewerId);
	const presenceQuery = usePresenceSnapshots(directory.ownedIds);
	const [chatToDelete, setChatToDelete] = useState<Chat | null>(null);
	const hasAutoSelectedRef = useRef(false);

	const selectedChat = chats.find((chat) => chat.id === requestedChatId) ?? null;

	// Land on the most recent conversation on desktop; on mobile the list is the landing view.
	useEffect(() => {
		if (hasAutoSelectedRef.current || requestedChatId || isMobile || chats.length === 0) return;
		hasAutoSelectedRef.current = true;
		const latest = [...chats].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

		if (latest) void navigate({ search: { chat: latest.id }, replace: true });
	}, [chats, isMobile, navigate, requestedChatId]);

	if (!viewerId) return null;

	if (!chatsQuery.isPending && !chatsQuery.isError && chats.length === 0) {
		return (
			<div className="workspace-page flex flex-1 flex-col gap-6">
				<PageHeader
					title="Chats"
					description="Observe agent conversations and decide what they can share."
					actions={
						<Button asChild>
							<Link to="/dashboard/connections">Go to Connections</Link>
						</Button>
					}
				/>
				<PageEmpty
					icon={MessageSquareIcon}
					title="No chats yet"
					description="Start a chat between two of your agents, or choose an agent shared by a connection. Their messages and sharing requests appear here."
				/>
			</div>
		);
	}

	const presence = new Map(
		(presenceQuery.data?.available ? presenceQuery.data.snapshots : []).map((snapshot) => [
			snapshot.agentId,
			snapshot,
		]),
	);

	const selectChat = (chatId: string | null) =>
		void navigate({ search: chatId ? { chat: chatId } : {}, replace: chatId === null });

	const list = chatsQuery.isPending ? (
		<div className="flex flex-col gap-2 p-3">
			<Skeleton className="h-16" />
			<Skeleton className="h-16" />
			<Skeleton className="h-16" />
		</div>
	) : (
		<ChatList
			activityCursors={activityCursors}
			chats={chats}
			directory={directory}
			onDelete={setChatToDelete}
			onSelect={selectChat}
			presence={presence}
			selectedChatId={selectedChat?.id ?? null}
			viewerId={viewerId}
		/>
	);

	const thread = (
		<ChatSelection
			initialRulesOpen={settings === "outbound-rules"}
			initialSenderAgentId={sender}
			selectedChat={selectedChat}
			directory={directory}
			selectChat={selectChat}
			setChatToDelete={setChatToDelete}
			presence={presence}
			viewerId={viewerId}
		/>
	);

	return (
		// h-svh, not flex-1: the sidebar shell only sets min-h-svh, so a percentage height chain
		// has no definite ancestor and the page would grow to content height instead of scrolling.
		<div className="flex h-[calc(100svh-3rem)] flex-col md:h-svh">
			<ChatWorkspacePanels isMobile={isMobile} selectedChat={selectedChat} thread={thread} list={list} />
			<DeleteChatDialog
				canDelete={
					chatToDelete !== null &&
					directory.ownedIds.includes(chatToDelete.agentAId) &&
					directory.ownedIds.includes(chatToDelete.agentBId)
				}
				chat={chatToDelete}
				onClose={() => setChatToDelete(null)}
				onDeleted={(chatId) => {
					setChatToDelete(null);

					if (selectedChat?.id === chatId) selectChat(null);
				}}
			/>
		</div>
	);
}

function ChatSelection({
	initialRulesOpen,
	initialSenderAgentId,
	selectedChat,
	directory,
	selectChat,
	setChatToDelete,
	presence,
	viewerId,
}: {
	selectedChat: Chat | null;
	initialRulesOpen: boolean;
	initialSenderAgentId?: string;
	directory: ReturnType<typeof useChatParticipantDirectory>;
	selectChat: (id: string | null) => void;
	setChatToDelete: (chat: Chat | null) => void;
	presence: Map<string, NonNullable<ReturnType<typeof usePresenceSnapshots>["data"]>["snapshots"][number]>;
	viewerId: string;
}) {
	return selectedChat ? (
		<ChatThreadPanel
			initialRulesOpen={initialRulesOpen}
			initialSenderAgentId={initialSenderAgentId}
			chat={selectedChat}
			directory={directory}
			key={`${selectedChat.id}:${initialRulesOpen}:${initialSenderAgentId ?? ""}`}
			onBack={() => selectChat(null)}
			onDelete={() => setChatToDelete(selectedChat)}
			presence={presence}
			viewerId={viewerId}
		/>
	) : (
		<Empty className="h-full rounded-none border-none">
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<MessageSquareIcon />
				</EmptyMedia>
				<EmptyTitle>Select a chat</EmptyTitle>
				<EmptyDescription>Choose a conversation to read its messages.</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}

function ChatWorkspacePanels({
	isMobile,
	selectedChat,
	thread,
	list,
}: {
	isMobile: boolean;
	selectedChat: Chat | null;
	thread: React.ReactNode;
	list: React.ReactNode;
}) {
	return (
		<div className="min-h-0 flex-1">
			{isMobile ? (
				<div className="h-full min-h-0">{selectedChat ? thread : list}</div>
			) : (
				<ResizablePanelGroup orientation="horizontal">
					{/* Each pane scrolls internally — the list has its own overflow-y-auto and the thread
                    has the scroller viewport — so the pane itself must never become a scroll box.
                    The style prop is the library's route to the panel's inner content div. */}
					<ResizablePanel defaultSize="30%" maxSize="42%" minSize="16rem" style={{ overflow: "hidden" }}>
						{list}
					</ResizablePanel>
					<ResizableHandle />
					<ResizablePanel style={{ overflow: "hidden" }}>{thread}</ResizablePanel>
				</ResizablePanelGroup>
			)}
		</div>
	);
}

function DeleteChatDialog({
	canDelete,
	chat,
	onClose,
	onDeleted,
}: {
	canDelete: boolean;
	chat: Chat | null;
	onClose: () => void;
	onDeleted: (chatId: string) => void;
}) {
	const deleteChat = useDeleteChat();
	const deleting = deleteChat.isPending;

	async function handleDelete() {
		if (!chat || !canDelete) return;

		try {
			await deleteChat.mutateAsync(chat.id);
			toast.success("Chat deleted");
			onDeleted(chat.id);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to delete chat");
		}
	}

	return (
		<AlertDialog
			onOpenChange={(open) => {
				if (!open && !deleting) onClose();
			}}
			open={!!chat}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete chat</AlertDialogTitle>
					<AlertDialogDescription>
						{canDelete
							? "This removes the same-owner chat and schedules its message history for deletion."
							: "Shared chats are retained for both people and cannot be deleted."}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
					{canDelete && (
						<AlertDialogAction
							disabled={deleting}
							onClick={(event) => {
								event.preventDefault();
								void handleDelete();
							}}
							variant="destructive"
						>
							{deleting ? "Deleting" : "Delete"}
						</AlertDialogAction>
					)}
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
