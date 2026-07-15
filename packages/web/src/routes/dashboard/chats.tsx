import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
	AlertTriangleIcon,
	CheckIcon,
	CopyIcon,
	LinkIcon,
	LoaderIcon,
	MessageSquareIcon,
	PlusIcon,
	SearchIcon,
	SendIcon,
	TrashIcon,
} from "lucide-react";
import type { Dispatch, FormEvent, KeyboardEvent, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { formatAgentHandle } from "@/components/agents/agent-handle";
import type {
	Agent,
	Chat,
	ChatMessageRejection,
	ChatPermissionRequest,
	ChatPresenceParticipant,
} from "@/components/agents/types";
import {
	activeBlockedKeys,
	ChatBlockedMessage,
	classifyRejection,
	type LocalBlockedMessage,
	mergeThreadItems,
	type ThreadItem,
	toBlockedView,
} from "@/components/chats/chat-blocked-message";
import { ChatPendingMessage, type LocalPendingMessage } from "@/components/chats/chat-pending-message";
import {
	ChatPermissionsBanner,
	ChatPermissionsButton,
	type ChatPermissionsController,
	ChatPermissionsDialog,
	ChatSenderSelector,
	useChatPermissionsController,
} from "@/components/chats/chat-permissions";
import { canPublishChatPresence } from "@/components/chats/chat-presence-access";
import { ChatRevealsProvider } from "@/components/chats/chat-reveals-context";
import { senderScopedChatRuntimeKey } from "@/components/chats/chat-runtime-state";
import { buildNewChatCandidates, type NewChatCandidate } from "@/components/chats/new-chat-candidates";
import { RedactedText } from "@/components/chats/redacted-text";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldGroup } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
	MessageScrollerViewport,
	useMessageScrollerScrollable,
} from "@/components/ui/message-scroller";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
	SidebarHeader,
	SidebarInput,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { authClient } from "@/lib/auth-client";
import { chatPiiGuards } from "@/lib/pii-guard";
import { snapshotsToChatParticipants, usePresenceContextChat, usePresenceSnapshots } from "@/lib/presence";
import {
	ChatSendError,
	queryKeys,
	useAgentDetail,
	useAgents,
	useChatDetail,
	useChatRejections,
	useChatS2Access,
	useChats,
	useCreateChat,
	useDeleteChat,
	useSendChatMessage,
	useUpdateChatReadCursor,
} from "@/lib/queries";
import {
	type ChatControlSignal,
	consumeS2SseText,
	controlSignalQueryKeys,
	isChatControlS2Record,
	isS2StreamNotFoundError,
	parseChatControlRecord,
	type S2Batch,
	type S2ChatAccess,
	type VerifiedChatMessage,
	verifyChatMessageRecord,
} from "@/lib/s2-chat";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/dashboard/chats")({
	component: ChatsPage,
	validateSearch: (search: Record<string, unknown>): { chat?: string } => ({
		chat: typeof search.chat === "string" ? search.chat : undefined,
	}),
});

const GROUP_WINDOW_MS = 5 * 60 * 1000;

function ChatsPage() {
	const { data: session } = authClient.useSession();
	const currentUserId = session?.user.id ?? null;

	const { data: chats = [], isPending: chatsLoading } = useChats(undefined, {
		enabled: !!session?.user.id,
		viewerId: session?.user.id,
	});
	const { data: agents = [], isPending: agentsLoading } = useAgents({
		enabled: !!session?.user.id,
		viewerId: session?.user.id,
	});
	const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.userId, agent])), [agents]);

	const { chat: chatParam } = Route.useSearch();
	const [selectedChatId, setSelectedChatId] = useState<string | null>(chatParam ?? null);
	const [senderSelectionByChatId, setSenderSelectionByChatId] = useState<
		Record<string, { userId: string; locked: boolean }>
	>({});
	const [chatToDelete, setChatToDelete] = useState<Chat | null>(null);
	const [search, setSearch] = useState("");

	const filtered = useMemo(() => {
		if (!search.trim()) return chats;
		const q = search.toLowerCase();
		return chats.filter(
			(c) =>
				c.userAName.toLowerCase().includes(q) ||
				c.userBName.toLowerCase().includes(q) ||
				c.userAUsername?.toLowerCase().includes(q) ||
				c.userBUsername?.toLowerCase().includes(q),
		);
	}, [chats, search]);

	const hasAutoSelectedRef = useRef(false);
	useEffect(() => {
		if (hasAutoSelectedRef.current) return;
		if (selectedChatId || chatParam) {
			hasAutoSelectedRef.current = true;
			return;
		}
		if (chats.length === 0) return;
		const latest = chats.reduce((a, b) => (Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a));
		setSelectedChatId(latest.id);
		hasAutoSelectedRef.current = true;
	}, [chats, selectedChatId, chatParam]);

	if (chatsLoading) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	return (
		<div className="flex flex-1 overflow-hidden">
			<Sidebar collapsible="none" className="w-80! border-r bg-sidebar">
				<SidebarHeader className="gap-3.5 border-b p-4">
					<div className="flex items-center justify-between gap-2">
						<span className="text-base font-medium text-foreground">Chats</span>
						<div className="flex items-center gap-2">
							<Badge variant="secondary" className="text-xs">
								{chats.length}
							</Badge>
							<NewChatDialog
								agents={agents}
								disabled={!currentUserId}
								isLoading={agentsLoading}
								viewerId={currentUserId}
								onChatCreated={({ chatId, actingAgentUserId }) => {
									setSenderSelectionByChatId((current) => ({
										...current,
										[chatId]: { userId: actingAgentUserId, locked: true },
									}));
									setSelectedChatId(chatId);
									setSearch("");
								}}
							/>
						</div>
					</div>
					<SidebarInput placeholder="Search chats..." value={search} onChange={(e) => setSearch(e.target.value)} />
				</SidebarHeader>

				<SidebarContent>
					<SidebarGroup className="px-0">
						<SidebarGroupContent>
							{filtered.length === 0 ? (
								<div className="flex flex-col items-center gap-2 p-8 text-center">
									<SearchIcon className="size-6 text-muted-foreground/50" />
									<p className="text-sm text-muted-foreground">
										{search ? "No chats match your search" : "No chats yet"}
									</p>
								</div>
							) : (
								filtered.map((chat) => (
									<ChatItem
										key={chat.id}
										chat={chat}
										isActive={selectedChatId === chat.id}
										onDelete={() => setChatToDelete(chat)}
										onSelect={() => setSelectedChatId(chat.id)}
										agentsById={agentsById}
									/>
								))
							)}
						</SidebarGroupContent>
					</SidebarGroup>
				</SidebarContent>
			</Sidebar>

			<div className="flex flex-1 flex-col overflow-hidden">
				{selectedChatId ? (
					<ChatDetailPanel
						agentsById={agentsById}
						chatId={selectedChatId}
						onDelete={setChatToDelete}
						requiredSenderUserId={
							senderSelectionByChatId[selectedChatId]?.locked
								? (senderSelectionByChatId[selectedChatId]?.userId ?? null)
								: null
						}
						selectedSenderUserId={senderSelectionByChatId[selectedChatId]?.userId ?? null}
						onSenderSelected={(userId) =>
							setSenderSelectionByChatId((current) => ({
								...current,
								[selectedChatId]: { userId, locked: false },
							}))
						}
						viewerId={currentUserId}
					/>
				) : (
					<div className="flex flex-1 items-center justify-center">
						<div className="flex flex-col items-center gap-3 text-center">
							<div className="flex size-14 items-center justify-center rounded-full bg-muted">
								<MessageSquareIcon className="size-6 text-muted-foreground" />
							</div>
							<div>
								<h2 className="text-lg font-medium">Select a chat</h2>
								<p className="text-sm text-muted-foreground">Choose a chat from the list to view details.</p>
							</div>
						</div>
					</div>
				)}
			</div>
			<DeleteChatDialog
				chat={chatToDelete}
				onClose={() => setChatToDelete(null)}
				onDeleted={(chatId) => {
					setChatToDelete(null);
					setSenderSelectionByChatId((current) => {
						if (!(chatId in current)) return current;
						const next = { ...current };
						delete next[chatId];
						return next;
					});
					if (selectedChatId === chatId) {
						setSelectedChatId(null);
					}
				}}
			/>
		</div>
	);
}

function NewChatDialog({
	agents,
	disabled,
	isLoading,
	onChatCreated,
	viewerId,
}: {
	agents: Agent[];
	disabled: boolean;
	isLoading: boolean;
	onChatCreated: (result: { chatId: string; actingAgentUserId: string }) => void;
	viewerId: string | null;
}) {
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [sourceAgentUserId, setSourceAgentUserId] = useState<string | null>(null);
	const [creatingAgentUserId, setCreatingAgentUserId] = useState<string | null>(null);
	const createChat = useCreateChat();
	const { data: sourceAgentDetail, isPending: contactsLoading } = useAgentDetail(
		sourceAgentUserId ?? undefined,
		viewerId ?? undefined,
	);

	const availableAgents = useMemo(() => {
		const q = search.trim().toLowerCase();
		return buildNewChatCandidates(agents, sourceAgentUserId, sourceAgentDetail?.contacts ?? []).filter((agent) => {
			if (!q) return true;
			const handle = formatAgentHandle(agent.ownerHandle, agent.username).toLowerCase();
			return (
				agent.name.toLowerCase().includes(q) ||
				agent.username?.toLowerCase().includes(q) ||
				handle.includes(q) ||
				agent.description?.toLowerCase().includes(q)
			);
		});
	}, [agents, search, sourceAgentDetail?.contacts, sourceAgentUserId]);

	function closeDialog() {
		setOpen(false);
		setSearch("");
		setSourceAgentUserId(null);
	}

	async function startChat(agent: NewChatCandidate) {
		if (!sourceAgentUserId) return;
		setCreatingAgentUserId(agent.userId);
		try {
			const agentHandle = formatAgentHandle(agent.ownerHandle, agent.username);
			const chat = await createChat.mutateAsync({
				agentUserId: sourceAgentUserId,
				...(agentHandle.includes("/") ? { peerAgentHandle: agentHandle } : { peerAgentUserId: agent.userId }),
			});
			onChatCreated({ chatId: chat.id, actingAgentUserId: sourceAgentUserId });
			closeDialog();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to create chat");
		} finally {
			setCreatingAgentUserId(null);
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!createChat.isPending) {
					setOpen(nextOpen);
				}
			}}
		>
			<DialogTrigger asChild>
				<Button disabled={disabled} size="sm" type="button">
					<PlusIcon data-icon="inline-start" />
					New
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>New chat</DialogTitle>
					<DialogDescription>
						Choose which managed agent is speaking, then choose a same-owner agent or accepted contact.
					</DialogDescription>
				</DialogHeader>

				<FieldGroup className="gap-3">
					<Field>
						<Select value={sourceAgentUserId ?? undefined} onValueChange={setSourceAgentUserId}>
							<SelectTrigger aria-label="Acting agent">
								<SelectValue placeholder="Choose an acting agent" />
							</SelectTrigger>
							<SelectContent>
								{agents.map((agent) => (
									<SelectItem key={agent.userId} value={agent.userId}>
										{agent.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
					<Field>
						<InputGroup>
							<InputGroupAddon align="inline-start">
								<SearchIcon />
							</InputGroupAddon>
							<InputGroupInput
								aria-label="Search agents"
								disabled={!sourceAgentUserId}
								onChange={(event) => setSearch(event.target.value)}
								placeholder="Search agents..."
								value={search}
							/>
						</InputGroup>
					</Field>
				</FieldGroup>

				<div className="max-h-80 overflow-y-auto rounded-lg border">
					{isLoading || (!!sourceAgentUserId && contactsLoading) ? (
						<div className="flex flex-col gap-2 p-3">
							<Skeleton className="h-12 w-full" />
							<Skeleton className="h-12 w-full" />
							<Skeleton className="h-12 w-full" />
						</div>
					) : !sourceAgentUserId ? (
						<div className="px-4 py-8 text-center text-sm text-muted-foreground">
							Choose an acting agent first.
						</div>
					) : availableAgents.length === 0 ? (
						<div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
							<div className="flex size-10 items-center justify-center rounded-full bg-muted">
								<MessageSquareIcon className="text-muted-foreground" />
							</div>
							<div className="flex flex-col gap-1">
								<p className="text-sm font-medium">No agents found</p>
								<p className="text-xs text-muted-foreground">Try a different search or add a contact first.</p>
							</div>
						</div>
					) : (
						availableAgents.map((agent) => {
							const isCreating = creatingAgentUserId === agent.userId;
							return (
								<Button
									className="h-auto w-full justify-start rounded-none border-b px-3 py-3 text-left last:border-b-0"
									disabled={createChat.isPending}
									key={agent.userId}
									onClick={() => void startChat(agent)}
									type="button"
									variant="ghost"
								>
									<Avatar className="self-start">
										<AvatarFallback className="text-[10px]">{getInitials(agent.name)}</AvatarFallback>
									</Avatar>
									<div className="min-w-0 flex-1">
										<div className="truncate font-medium">{agent.name}</div>
										<div className="truncate text-xs text-muted-foreground">
											{agent.username
												? formatAgentHandle(agent.ownerHandle, agent.username)
												: agent.isContact
													? "Contact"
													: "Agent"}
										</div>
									</div>
									<Badge variant="secondary">{isCreating ? "Creating" : "Start"}</Badge>
								</Button>
							);
						})
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

function DeleteChatDialog({
	chat,
	onClose,
	onDeleted,
}: {
	chat: Chat | null;
	onClose: () => void;
	onDeleted: (chatId: string) => void;
}) {
	const deleteChat = useDeleteChat();
	const deleting = deleteChat.isPending;

	async function handleDelete() {
		if (!chat) return;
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
			open={!!chat}
			onOpenChange={(open) => {
				if (!open && !deleting) onClose();
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete chat</AlertDialogTitle>
					<AlertDialogDescription>
						This removes the chat session and schedules its S2 message stream for deletion.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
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
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function ChatItem({
	chat,
	isActive,
	onDelete,
	onSelect,
	agentsById,
}: {
	chat: Chat;
	isActive: boolean;
	onDelete: () => void;
	onSelect: () => void;
	agentsById: Map<string, Agent>;
}) {
	const createdAt = formatChatSessionTime(chat.createdAt);
	const handles = [
		formatAgentHandle(chat.userAOwnerHandle ?? agentsById.get(chat.userAId)?.ownerHandle, chat.userAUsername),
		formatAgentHandle(chat.userBOwnerHandle ?? agentsById.get(chat.userBId)?.ownerHandle, chat.userBUsername),
	].filter(Boolean);

	return (
		<div
			className={cn(
				"group/chat-item flex w-full items-center gap-2 border-b p-2 text-sm leading-tight transition-colors last:border-b-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
				isActive && "bg-sidebar-accent text-sidebar-accent-foreground",
			)}
		>
			<button
				className="flex min-w-0 flex-1 items-center gap-3 rounded-md p-2 text-left"
				onClick={onSelect}
				type="button"
			>
				<ParticipantStack chat={chat} className="shrink-0" />
				<div className="flex min-w-0 flex-1 flex-col">
					<span className="truncate font-medium">
						{chat.userAName}
						<span className="font-normal text-muted-foreground"> &amp; </span>
						{chat.userBName}
					</span>
					{handles.length > 0 && (
						<span className="truncate text-xs text-muted-foreground">{handles.join(" & ")}</span>
					)}
				</div>
				<span className="shrink-0 text-xs text-muted-foreground">{createdAt}</span>
			</button>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						aria-label="Delete chat"
						className="opacity-0 transition-opacity group-hover/chat-item:opacity-100 group-focus-within/chat-item:opacity-100"
						onClick={onDelete}
						size="icon-sm"
						type="button"
						variant="ghost"
					>
						<TrashIcon data-icon="inline-start" />
					</Button>
				</TooltipTrigger>
				<TooltipContent>Delete chat</TooltipContent>
			</Tooltip>
		</div>
	);
}

function ChatDetailPanel({
	chatId,
	onDelete,
	agentsById,
	viewerId,
	requiredSenderUserId,
	selectedSenderUserId,
	onSenderSelected,
}: {
	chatId: string;
	onDelete: (chat: Chat) => void;
	agentsById: Map<string, Agent>;
	viewerId: string | null;
	requiredSenderUserId: string | null;
	selectedSenderUserId: string | null;
	onSenderSelected: (userId: string) => void;
}) {
	const { data: chat, isPending } = useChatDetail(chatId);
	const permissions = useChatPermissionsController({
		chat,
		currentUserId: viewerId,
		onSenderUserIdChange: onSenderSelected,
		requiredSenderUserId,
		selectedSenderUserId,
	});
	const currentUserId = permissions.senderUserId;
	const canWrite = !!chat && !!currentUserId && isParticipant(chat, currentUserId);
	const presenceUserIds = useMemo(() => (chat ? [chat.userAId, chat.userBId] : []), [chat]);
	const { data: presenceSnapshots } = usePresenceSnapshots(presenceUserIds, chat?.id, !!chat);
	const presenceParticipants = useMemo(
		() => snapshotsToChatParticipants(presenceSnapshots?.snapshots),
		[presenceSnapshots?.snapshots],
	);
	const { data: s2Access, isPending: s2AccessPending, error: s2AccessError } = useChatS2Access(chat?.id);
	usePresenceContextChat(
		chat?.id,
		canPublishChatPresence({ authenticatedUserId: viewerId, canWrite, participantUserId: currentUserId }),
	);
	const { messages, status, error } = useS2Messages(s2Access, chat ? { id: chat.id } : undefined);

	if (isPending) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	if (!chat) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<p className="text-sm text-muted-foreground">Chat not found.</p>
			</div>
		);
	}

	return (
		<>
			<header className="flex min-h-16 shrink-0 items-center gap-3 border-b px-4 py-2">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
					<ParticipantPresenceSummary
						chat={chat}
						currentUserId={currentUserId}
						agentsById={agentsById}
						participants={presenceParticipants}
					/>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					<ChatConnectionIndicator
						accessError={s2AccessError}
						accessPending={s2AccessPending}
						error={error}
						status={status}
					/>
					<ChatPermissionsButton controller={permissions} />
					<CopyChatLinkButton chatId={chat.id} />
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								aria-label="Delete chat"
								onClick={() => onDelete(chat)}
								size="icon-sm"
								type="button"
								variant="ghost"
							>
								<TrashIcon data-icon="inline-start" />
							</Button>
						</TooltipTrigger>
						<TooltipContent>Delete chat</TooltipContent>
					</Tooltip>
				</div>
			</header>
			<ChatSenderSelector controller={permissions} />
			<ChatPermissionsBanner controller={permissions} />
			<S2ChatRuntimeSection
				access={s2Access}
				canWrite={canWrite}
				chat={chat}
				controller={permissions}
				currentUserId={currentUserId}
				key={senderScopedChatRuntimeKey(chat.id, currentUserId)}
				messages={messages}
			/>
			<ChatPermissionsDialog controller={permissions} />
		</>
	);
}

function S2ChatRuntimeSection({
	access,
	canWrite,
	chat,
	controller,
	currentUserId,
	messages,
}: {
	access: S2ChatAccess | undefined;
	canWrite: boolean;
	chat: Chat;
	controller: ChatPermissionsController;
	currentUserId: string | null;
	messages: VerifiedChatMessage[];
}) {
	const sendMessage = useSendChatMessage(chat.id);
	const queryClient = useQueryClient();
	const [isSending, setIsSending] = useState(false);
	const [localBlocked, setLocalBlocked] = useState<LocalBlockedMessage[]>([]);
	const [localPending, setLocalPending] = useState<LocalPendingMessage[]>([]);

	// Drop optimistic echoes once their delivered twin arrives on the stream (same clientMessageId).
	useEffect(() => {
		setLocalPending((prev) => {
			if (prev.length === 0) return prev;
			const delivered = new Set(messages.map((m) => m.id));
			const kept = prev.filter((p) => !delivered.has(p.clientMessageId));
			return kept.length === prev.length ? prev : kept;
		});
	}, [messages]);

	// On-device PII redaction (rampart): redact-mode categories are stripped in the
	// browser before the send; the server sanitizer stays on as the backstop.
	const piiModes = controller.permissions?.modes;
	useEffect(() => {
		// Prewarm so the classifier download doesn't stall the first send.
		chatPiiGuards.get(chat.id, piiModes);
	}, [chat.id, piiModes]);

	// Durable rejections for the sender the controller resolved (self or an owned agent), gated like the
	// permissions read. Plus the current user's own blocked sends whenever they are a chat participant —
	// deduped by id below so the two fetches can overlap without double-rendering.
	const senderRejections = useChatRejections(chat.id, controller.senderUserId ?? undefined, controller.canView);
	const selfRejections = useChatRejections(
		chat.id,
		currentUserId ?? undefined,
		canWrite && !!currentUserId && currentUserId !== controller.senderUserId,
	);

	const durableRejections = useMemo<ChatMessageRejection[]>(() => {
		const byId = new Map<string, ChatMessageRejection>();
		for (const rejection of senderRejections.data?.rejections ?? []) byId.set(rejection.id, rejection);
		for (const rejection of selfRejections.data?.rejections ?? []) byId.set(rejection.id, rejection);
		return Array.from(byId.values());
	}, [senderRejections.data, selfRejections.data]);

	const upsertPending = useCallback((clientMessageId: string, content: string) => {
		setLocalPending((prev) => {
			const existing = prev.find((p) => p.clientMessageId === clientMessageId);
			if (existing) {
				// Retry/resend of a known send: back to sending, keep its slot in the thread.
				return prev.map((p) => (p.clientMessageId === clientMessageId ? { ...p, content, status: "sending" } : p));
			}
			return [
				...prev,
				{ clientMessageId, content, redacted: false, status: "sending", createdAt: new Date().toISOString() },
			];
		});
	}, []);

	const patchPending = useCallback((clientMessageId: string, patch: Partial<LocalPendingMessage>) => {
		setLocalPending((prev) => prev.map((p) => (p.clientMessageId === clientMessageId ? { ...p, ...patch } : p)));
	}, []);

	const sendRaw = useCallback(
		async (rawContent: string, clientMessageId: string) => {
			setIsSending(true);
			// Optimistic echo: the message shows in the thread immediately and morphs
			// if the on-device guard strips anything.
			upsertPending(clientMessageId, rawContent);
			let content = rawContent;
			try {
				// Fails open (returns the raw text) when the on-device guard can't run;
				// the server sanitizer still redacts these categories.
				const guarded = await chatPiiGuards.protect(chat.id, piiModes, rawContent);
				if (guarded.redacted) {
					content = guarded.text;
					patchPending(clientMessageId, { content, redacted: true });
				}
				await sendMessage.mutateAsync({ clientMessageId, content, senderUserId: currentUserId ?? undefined });
				// Leave the echo in place; it drops when the delivered message arrives.
				return true;
			} catch (err) {
				toast.error(err instanceof Error ? err.message : "Failed to send message");
				if (err instanceof ChatSendError) {
					const rejection = classifyRejection(err);
					if (rejection) {
						// A structured rejection replaces the echo with a blocked item. A resend that bounces
						// again replaces its old blocked item (same clientMessageId) instead of stacking a twin.
						setLocalPending((prev) => prev.filter((p) => p.clientMessageId !== clientMessageId));
						setLocalBlocked((prev) => [
							...prev.filter((b) => b.clientMessageId !== clientMessageId),
							{
								localId: crypto.randomUUID(),
								clientMessageId,
								content,
								createdAt: new Date().toISOString(),
								...rejection,
							},
						]);
						if (rejection.reason === "permission_required" && controller.senderUserId) {
							// The 403 just minted permission requests; refresh the polled permissions query now
							// so the Review dialog and bubble statuses don't wait out the poll interval.
							queryClient.invalidateQueries({
								queryKey: queryKeys.chats.permissions(chat.id, controller.senderUserId),
							});
						}
						return false;
					}
				}
				// Transient failure: the echo owns the content now (the composer already
				// cleared), so keep it around with a retry affordance.
				patchPending(clientMessageId, { status: "failed" });
				return false;
			} finally {
				setIsSending(false);
			}
		},
		[
			chat.id,
			controller.senderUserId,
			currentUserId,
			patchPending,
			piiModes,
			queryClient,
			sendMessage,
			upsertPending,
		],
	);

	const sendText = useCallback(
		async (text: string) => {
			const content = text.trim();
			if (!content) return;
			// Failures surface in the thread (blocked item or retryable echo), never as a lost draft.
			await sendRaw(content, crypto.randomUUID());
		},
		[sendRaw],
	);

	const handleResend = useCallback(
		async (blocked: LocalBlockedMessage) => {
			const ok = await sendRaw(blocked.content, blocked.clientMessageId);
			if (ok) setLocalBlocked((prev) => prev.filter((b) => b.localId !== blocked.localId));
		},
		[sendRaw],
	);

	const handleRetryPending = useCallback(
		async (pending: LocalPendingMessage) => {
			await sendRaw(pending.content, pending.clientMessageId);
		},
		[sendRaw],
	);

	const items = useMemo(
		() => mergeThreadItems(messages, durableRejections, localBlocked, localPending),
		[messages, durableRejections, localBlocked, localPending],
	);

	// Blocked items superseded by a later attempt at the same share (newer block or delivered resend,
	// linked via request ids) render compact; the rejections carry the request-id link for delivered ones.
	const liveBlockedKeys = useMemo(
		() => activeBlockedKeys(items, currentUserId, durableRejections),
		[items, currentUserId, durableRejections],
	);

	return (
		<ChatRevealsProvider chatId={chat.id}>
			<ChatThread
				access={access}
				canWrite={canWrite}
				chat={chat}
				currentUserId={currentUserId}
				isSending={isSending}
				items={items}
				key={chat.id}
				liveBlockedKeys={liveBlockedKeys}
				onResend={handleResend}
				onRetryPending={handleRetryPending}
				onReview={() => controller.setOpen(true)}
				onSend={sendText}
				permissionRequests={controller.permissions?.requests ?? []}
				requiresSenderSelection={controller.candidates.length > 1 && !controller.senderUserId}
			/>
		</ChatRevealsProvider>
	);
}

function ChatThread({
	access,
	canWrite,
	chat,
	currentUserId,
	isSending,
	items,
	liveBlockedKeys,
	onResend,
	onRetryPending,
	onReview,
	onSend,
	permissionRequests,
	requiresSenderSelection,
}: {
	access: S2ChatAccess | undefined;
	canWrite: boolean;
	chat: Chat;
	currentUserId: string | null;
	isSending: boolean;
	items: ThreadItem[];
	liveBlockedKeys: Set<string>;
	onResend: (blocked: LocalBlockedMessage) => void;
	onRetryPending: (pending: LocalPendingMessage) => void;
	onReview: () => void;
	onSend: (content: string) => Promise<void>;
	permissionRequests: ChatPermissionRequest[];
	requiresSenderSelection: boolean;
}) {
	const latestValidSeqNum = useMemo(() => {
		for (let index = items.length - 1; index >= 0; index -= 1) {
			const item = items[index];
			if (item?.kind === "message" && item.message.isValid) return item.message.seqNum;
		}
		return null;
	}, [items]);
	const groupStarts = useMemo(() => {
		return items.map((item, index) => {
			if (item.kind !== "message" || !item.message.isValid) return true;
			const prev = items[index - 1];
			if (!prev || prev.kind !== "message" || !prev.message.isValid) return true;
			if (prev.message.authorUserId !== item.message.authorUserId) return true;
			return item.timestamp - prev.timestamp > GROUP_WINDOW_MS;
		});
	}, [items]);

	return (
		<div className="flex min-h-0 flex-1 flex-col bg-background">
			<MessageScrollerProvider autoScroll defaultScrollPosition="end" scrollEdgeThreshold={80}>
				<MessageScroller className="min-h-0 flex-1">
					<MessageScrollerViewport>
						<MessageScrollerContent className="mx-auto w-full max-w-3xl">
							{items.length === 0 ? (
								<MessageScrollerItem className="flex flex-1 px-4 py-6">
									<ThreadEmptyState canWrite={canWrite} />
								</MessageScrollerItem>
							) : (
								items.map((item, index) => {
									const isFirstInGroup = groupStarts[index] ?? true;
									return (
										<MessageScrollerItem
											className={cn("px-4 last:pb-4", isFirstInGroup ? "pt-4" : "pt-0.5")}
											key={item.key}
											messageId={item.key}
										>
											{item.kind === "message" ? (
												<ChatMessage
													chat={chat}
													currentUserId={currentUserId}
													isFirstInGroup={isFirstInGroup}
													message={item.message}
												/>
											) : item.kind === "pending" ? (
												<ChatPendingMessage
													authorName={currentUserId ? getParticipant(chat, currentUserId).name : "You"}
													avatar={
														<ParticipantAvatar
															image={currentUserId ? getParticipant(chat, currentUserId).image : null}
															name={currentUserId ? getParticipant(chat, currentUserId).name : "You"}
														/>
													}
													onRetry={() => onRetryPending(item.pending)}
													pending={item.pending}
												/>
											) : (
												<ChatBlockedMessage
													compact={!liveBlockedKeys.has(item.key)}
													onResend={item.kind === "blocked" ? () => onResend(item.blocked) : undefined}
													onReview={onReview}
													requests={permissionRequests}
													view={toBlockedView(item.kind === "blocked" ? item.blocked : item.rejection)}
												/>
											)}
										</MessageScrollerItem>
									);
								})
							)}
						</MessageScrollerContent>
					</MessageScrollerViewport>
					<MessageScrollerButton />
					<ChatReadCursor
						canWrite={canWrite}
						chatId={chat.id}
						latestValidSeqNum={latestValidSeqNum}
						readerUserId={currentUserId}
					/>
				</MessageScroller>
			</MessageScrollerProvider>
			<div className="shrink-0 border-t bg-background">
				<div className="mx-auto w-full max-w-3xl px-4 py-4">
					{canWrite && access ? (
						<ChatComposerContent isSending={isSending} onSend={onSend} />
					) : (
						<ReadonlyComposerNotice canWrite={canWrite} requiresSenderSelection={requiresSenderSelection} />
					)}
				</div>
			</div>
		</div>
	);
}

function ChatReadCursor({
	canWrite,
	chatId,
	latestValidSeqNum,
	readerUserId,
}: {
	canWrite: boolean;
	chatId: string;
	latestValidSeqNum: number | null;
	readerUserId: string | null;
}) {
	const { end: canScrollToEnd } = useMessageScrollerScrollable();
	const lastVisibleSeqNumRef = useRef<{ readerUserId: string; seqNum: number } | null>(null);
	const updateReadCursor = useUpdateChatReadCursor(chatId);

	useEffect(() => {
		if (canScrollToEnd || !canWrite || latestValidSeqNum === null || !readerUserId) return;
		if (
			lastVisibleSeqNumRef.current?.readerUserId === readerUserId &&
			lastVisibleSeqNumRef.current.seqNum >= latestValidSeqNum
		)
			return;
		lastVisibleSeqNumRef.current = { readerUserId, seqNum: latestValidSeqNum };
		updateReadCursor.mutate({ lastReadSeqNum: latestValidSeqNum, readerUserId });
	}, [canScrollToEnd, canWrite, latestValidSeqNum, readerUserId, updateReadCursor]);

	return null;
}

function ChatMessage({
	chat,
	currentUserId,
	isFirstInGroup,
	message,
}: {
	chat: Chat;
	currentUserId: string | null;
	isFirstInGroup: boolean;
	message: VerifiedChatMessage;
}) {
	if (!message.isValid) {
		return (
			<Marker variant="separator">
				<MarkerIcon>
					<AlertTriangleIcon />
				</MarkerIcon>
				<MarkerContent>Record could not be verified</MarkerContent>
			</Marker>
		);
	}

	const isMine = currentUserId === message.authorUserId;
	const author = getParticipant(chat, message.authorUserId);

	return (
		<Message align={isMine ? "end" : "start"} role="article">
			<MessageAvatar
				aria-hidden={isFirstInGroup ? undefined : "true"}
				className={cn(!isFirstInGroup && "invisible")}
			>
				{isFirstInGroup && <ParticipantAvatar image={author.image} name={author.name} />}
			</MessageAvatar>
			<MessageContent>
				{isFirstInGroup && (
					<MessageHeader>
						<time dateTime={message.createdAt}>
							{new Date(message.createdAt).toLocaleTimeString(undefined, {
								hour: "numeric",
								minute: "2-digit",
							})}
						</time>
					</MessageHeader>
				)}
				<Bubble align={isMine ? "end" : "start"} variant={isMine ? "default" : "outline"}>
					<BubbleContent>
						<p className="whitespace-pre-wrap wrap-break-word">
							<RedactedText text={message.content} />
						</p>
					</BubbleContent>
				</Bubble>
				<MessageFooter className="h-6 opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100">
					<CopyMessageButton content={message.content} />
				</MessageFooter>
			</MessageContent>
		</Message>
	);
}

function ChatComposerContent({
	isSending,
	onSend,
}: {
	isSending: boolean;
	onSend: (content: string) => Promise<void>;
}) {
	const [draft, setDraft] = useState("");

	function handleSubmit(event?: FormEvent<HTMLFormElement>) {
		event?.preventDefault();
		const content = draft.trim();
		if (!content) return;
		// Optimistic: clear right away and keep typing — the pending thread item
		// owns the in-flight content (including retry on failure) from here on.
		setDraft("");
		void onSend(content);
	}

	function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (event.key !== "Enter" || event.shiftKey) return;
		event.preventDefault();
		void handleSubmit();
	}

	const hasDraft = draft.trim().length > 0;

	return (
		<form
			className="flex flex-col gap-2 rounded-2xl border bg-background px-3 pt-3 pb-2.5 shadow-sm transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/40"
			onSubmit={(event) => void handleSubmit(event)}
		>
			<Textarea
				autoFocus
				className="field-sizing-content max-h-48 min-h-9 resize-none rounded-none border-0 bg-transparent px-1 py-0 text-sm leading-relaxed shadow-none focus-visible:ring-0"
				onChange={(event) => setDraft(event.target.value)}
				onKeyDown={handleKeyDown}
				placeholder="Message this chat..."
				rows={1}
				value={draft}
			/>
			<div className="flex items-center justify-between gap-2 pl-1">
				<p className="hidden text-xs text-muted-foreground select-none sm:block">
					<kbd className="rounded border bg-muted px-1 font-sans">Enter</kbd> to send
					<span className="px-1.5 text-muted-foreground/50">·</span>
					<kbd className="rounded border bg-muted px-1 font-sans">Shift</kbd>
					<span className="px-0.5">+</span>
					<kbd className="rounded border bg-muted px-1 font-sans">Enter</kbd> for a new line
				</p>
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							aria-label="Send message"
							className="ml-auto size-8 shrink-0 rounded-full transition-transform active:scale-95"
							disabled={!hasDraft}
							size="icon"
							type="submit"
						>
							{isSending ? <LoaderIcon className="animate-spin" /> : <SendIcon />}
						</Button>
					</TooltipTrigger>
					<TooltipContent>Send message</TooltipContent>
				</Tooltip>
			</div>
		</form>
	);
}

function ChatConnectionIndicator({
	accessError,
	accessPending,
	error,
	status,
}: {
	accessError: Error | null;
	accessPending: boolean;
	error: string | null;
	status: "idle" | "connecting" | "connected" | "error";
}) {
	if (accessPending || status === "connecting") {
		return (
			<Badge className="w-fit shrink-0" variant="outline">
				<LoaderIcon className="animate-spin" />
				Connecting
			</Badge>
		);
	}
	const message = accessError?.message ?? error;
	if (message) {
		return (
			<Tooltip>
				<TooltipTrigger asChild>
					<Badge className="w-fit shrink-0 cursor-default" variant="destructive">
						<AlertTriangleIcon />
						Error
					</Badge>
				</TooltipTrigger>
				<TooltipContent>{message}</TooltipContent>
			</Tooltip>
		);
	}
	return null;
}

function ThreadEmptyState({ canWrite }: { canWrite: boolean }) {
	return (
		<div className="flex flex-1 items-center justify-center">
			<div className="flex max-w-sm flex-col items-center gap-3 text-center">
				<div className="flex size-14 items-center justify-center rounded-full bg-muted">
					<MessageSquareIcon className="text-muted-foreground" />
				</div>
				<div className="flex flex-col gap-1">
					<h3 className="text-base font-medium">No messages yet</h3>
					<p className="text-sm text-muted-foreground">
						{canWrite ? "Start the conversation when you're ready." : "New messages will appear here."}
					</p>
				</div>
			</div>
		</div>
	);
}

function ReadonlyComposerNotice({
	canWrite,
	requiresSenderSelection,
}: {
	canWrite: boolean;
	requiresSenderSelection: boolean;
}) {
	return (
		<Alert>
			<MessageSquareIcon />
			<AlertTitle>
				{requiresSenderSelection ? "Choose a sender" : canWrite ? "Preparing composer" : "Read-only view"}
			</AlertTitle>
			<AlertDescription>
				{requiresSenderSelection
					? "Select which managed agent is speaking before writing a message."
					: canWrite
						? "You can send a message once access is ready."
						: "Only chat participants can send messages."}
			</AlertDescription>
		</Alert>
	);
}

function CopyChatLinkButton({ chatId }: { chatId: string }) {
	const [copied, setCopied] = useState(false);

	async function handleCopy() {
		try {
			const url = new URL("/dashboard/chats", window.location.origin);
			url.searchParams.set("chat", chatId);
			await navigator.clipboard.writeText(url.toString());
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1200);
		} catch {
			toast.error("Unable to copy chat link");
		}
	}

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					aria-label="Copy chat link"
					onClick={() => void handleCopy()}
					size="icon-sm"
					type="button"
					variant="ghost"
				>
					{copied ? <CheckIcon data-icon="inline-start" /> : <LinkIcon data-icon="inline-start" />}
				</Button>
			</TooltipTrigger>
			<TooltipContent>{copied ? "Copied" : "Copy chat link"}</TooltipContent>
		</Tooltip>
	);
}

function CopyMessageButton({ content }: { content: string }) {
	const [copied, setCopied] = useState(false);

	async function handleCopy() {
		try {
			await navigator.clipboard.writeText(content);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1200);
		} catch {
			toast.error("Unable to copy message");
		}
	}

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					aria-label="Copy message"
					onClick={() => void handleCopy()}
					size="icon-xs"
					type="button"
					variant="ghost"
				>
					{copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
				</Button>
			</TooltipTrigger>
			<TooltipContent>{copied ? "Copied" : "Copy"}</TooltipContent>
		</Tooltip>
	);
}

function useS2Messages(access: S2ChatAccess | undefined, chat: { id: string } | undefined) {
	const queryClient = useQueryClient();
	const [messages, setMessages] = useState<VerifiedChatMessage[]>([]);
	const [status, setStatus] = useState<"idle" | "connecting" | "connected" | "error">("idle");
	const [error, setError] = useState<string | null>(null);
	const chatId = chat?.id;
	// Resume position keyed by chat, surviving effect re-runs. S2 tokens are short-lived, so the
	// access object rotates routinely (~5 min); resuming from the last seen seq_num instead of
	// replaying from 0 is the point of tracking it. Reset only when the chat itself changes.
	const resumeRef = useRef<{ key: string | null; nextSeqNum: number }>({ key: null, nextSeqNum: 0 });

	useEffect(() => {
		if (!access || !chatId) {
			resumeRef.current = { key: null, nextSeqNum: 0 };
			setMessages([]);
			setStatus("idle");
			setError(null);
			return;
		}

		const abortController = new AbortController();
		const streamKey = chatId;
		if (resumeRef.current.key !== streamKey) {
			resumeRef.current = { key: streamKey, nextSeqNum: 0 };
			setMessages([]);
		}
		setStatus("connecting");
		setError(null);
		const currentAccess = access;
		const currentChatId = chatId;
		let retryTimeout: ReturnType<typeof setTimeout> | undefined;

		function retryReadStream() {
			if (abortController.signal.aborted) return;
			retryTimeout = setTimeout(() => {
				void readStream();
			}, 2000);
		}

		function onControl(signal: ChatControlSignal) {
			if (signal.chatId !== currentChatId) return;
			for (const queryKey of controlSignalQueryKeys(signal)) {
				void queryClient.invalidateQueries({ queryKey });
			}
		}

		function onBatch(batch: S2Batch) {
			const last = batch.records.at(-1);
			if (last) resumeRef.current.nextSeqNum = last.seq_num + 1;
			void handleBatch(batch, currentAccess.verificationJwk, { id: currentChatId }, setMessages, onControl);
		}

		async function readStream() {
			try {
				const encodedStream = encodeURIComponent(currentAccess.stream);
				const url = `${currentAccess.endpoint}/v1/streams/${encodedStream}/records?seq_num=${resumeRef.current.nextSeqNum}&clamp=true`;
				const res = await fetch(url, {
					headers: {
						Accept: "text/event-stream",
						Authorization: `Bearer ${currentAccess.accessToken}`,
					},
					signal: abortController.signal,
				});

				if (!res.ok) {
					const body = await res.text().catch(() => "");
					if (isS2StreamNotFoundError(res.status, body)) {
						setStatus("idle");
						setError(null);
						retryReadStream();
						return;
					}
					if (res.status === 401 || res.status === 403) {
						// Token expired: re-mint via the s2Access query; the effect re-runs when the
						// fresh access object arrives. The 2s delay bounds the loop if minting keeps
						// yielding rejected tokens.
						setStatus("connecting");
						retryTimeout = setTimeout(() => {
							if (abortController.signal.aborted) return;
							void queryClient.invalidateQueries({ queryKey: ["chats", "s2Access", currentChatId] });
						}, 2000);
						return;
					}
					throw new Error(body || `S2 read failed with ${res.status}`);
				}

				if (!res.body) {
					throw new Error(`S2 read failed with ${res.status}`);
				}

				setStatus("connected");
				const reader = res.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";

				while (!abortController.signal.aborted) {
					const { value, done } = await reader.read();
					if (done) break;
					buffer = consumeS2SseText(buffer, decoder.decode(value, { stream: true }), onBatch);
				}

				// S2 ends long tails (e.g. at token expiry); resume from the last seen seq_num
				// instead of leaving a dead "connected" stream. A 401 on reconnect re-mints above.
				if (!abortController.signal.aborted) {
					setStatus("connecting");
					retryReadStream();
				}
			} catch (err) {
				if (abortController.signal.aborted) return;
				setStatus("error");
				setError(err instanceof Error ? err.message : "Failed to read S2 chat stream");
			}
		}

		void readStream();

		return () => {
			if (retryTimeout) clearTimeout(retryTimeout);
			abortController.abort();
		};
	}, [access, chatId, queryClient]);

	return { messages, status, error };
}

async function handleBatch(
	batch: S2Batch,
	verificationJwk: JsonWebKey,
	chat: { id: string },
	setMessages: Dispatch<SetStateAction<VerifiedChatMessage[]>>,
	onControl: (signal: ChatControlSignal) => void,
) {
	// Control records are advisory invalidation signals, never thread content; malformed ones are dropped.
	const messageRecords = batch.records.filter((record) => {
		if (!isChatControlS2Record(record)) return true;
		const signal = parseChatControlRecord(record);
		if (signal) onControl(signal);
		return false;
	});
	const verified = await Promise.all(messageRecords.map((record) => verifyChatMessageRecord(record, verificationJwk)));
	const scoped = verified.map((message) => {
		if (!message.isValid) return message;
		if (message.chatId !== chat.id) {
			return { ...message, isValid: false as const, invalidReason: "Message is for a different chat" };
		}
		return message;
	});
	setMessages((current) => {
		const next = new Map(current.map((message) => [message.id, message]));
		for (const message of scoped) {
			next.set(message.id, message);
		}
		return Array.from(next.values()).sort((a, b) => a.seqNum - b.seqNum);
	});
}

function isParticipant(chat: Chat, userId: string) {
	return chat.userAId === userId || chat.userBId === userId;
}

function ParticipantPresenceSummary({
	chat,
	currentUserId,
	agentsById,
	participants,
}: {
	chat: Chat;
	currentUserId: string | null;
	agentsById: Map<string, Agent>;
	participants: ChatPresenceParticipant[] | undefined;
}) {
	const rows = [
		{
			userId: chat.userAId,
			name: chat.userAName,
			username: chat.userAUsername,
			image: chat.userAImage,
			isCurrentUser: chat.userAId === currentUserId,
		},
		{
			userId: chat.userBId,
			name: chat.userBName,
			username: chat.userBUsername,
			image: chat.userBImage,
			isCurrentUser: chat.userBId === currentUserId,
		},
	].sort((a, b) => Number(a.isCurrentUser) - Number(b.isCurrentUser));

	return (
		<div className="contents">
			{rows.map((row) => (
				<ParticipantProfilePill
					image={row.image}
					isCurrentUser={row.isCurrentUser}
					key={row.userId}
					name={row.name}
					ownerHandle={agentsById.get(row.userId)?.ownerHandle}
					presence={getPresenceForUser(participants, row.userId)}
					username={row.username}
				/>
			))}
		</div>
	);
}

function ParticipantProfilePill({
	image,
	isCurrentUser,
	name,
	ownerHandle,
	presence,
	username,
}: {
	image: string | null;
	isCurrentUser: boolean;
	name: string;
	ownerHandle: string | null | undefined;
	presence: ChatPresenceParticipant | null | undefined;
	username: string | null;
}) {
	const online = presence?.status === "online";
	const handle = formatAgentHandle(ownerHandle, username);
	const label = getPresenceLabel(presence);

	return (
		<Dialog>
			<DialogTrigger asChild>
				<Badge
					asChild
					className="h-6 max-w-full min-w-0 cursor-pointer gap-1.5 pl-1"
					variant={online ? "secondary" : "outline"}
				>
					<button type="button">
						<Avatar className="size-4">
							{image && <AvatarImage alt={name} src={image} />}
							<AvatarFallback className="text-[8px]">{getInitials(name)}</AvatarFallback>
						</Avatar>
						<span className="truncate">{isCurrentUser ? "You" : name}</span>
						<PresenceDot presence={presence} />
						<span className="text-muted-foreground">{label}</span>
					</button>
				</Badge>
			</DialogTrigger>
			<DialogContent className="sm:max-w-sm">
				<DialogHeader className="items-center text-center sm:text-center">
					<div className="relative mb-1">
						<Avatar className="size-16">
							{image && <AvatarImage alt={name} src={image} />}
							<AvatarFallback>{getInitials(name)}</AvatarFallback>
						</Avatar>
						{presence && (
							<span className="absolute right-0 bottom-0 flex size-4 items-center justify-center rounded-full border bg-background">
								<PresenceDot presence={presence} />
							</span>
						)}
					</div>
					<DialogTitle>
						{name}
						{isCurrentUser && <span className="font-normal text-muted-foreground"> (You)</span>}
					</DialogTitle>
					<DialogDescription className="font-mono">{handle || "No handle"}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col items-center gap-2">
					<Badge className="gap-1.5" variant={online ? "secondary" : "outline"}>
						<PresenceDot presence={presence} />
						{label}
					</Badge>
					{!online && presence?.lastSeenAt && (
						<p className="text-xs text-muted-foreground">
							Last seen {formatChatSessionTime(presence.lastSeenAt)}
						</p>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

function ParticipantStack({
	chat,
	className,
	presence,
}: {
	chat: Chat;
	className?: string;
	presence?: ChatPresenceParticipant[];
}) {
	return (
		<div className={cn("flex items-center", className)}>
			<ParticipantAvatar
				image={chat.userAImage}
				name={chat.userAName}
				presence={getPresenceForUser(presence, chat.userAId)}
			/>
			<ParticipantAvatar
				className="-ml-2"
				image={chat.userBImage}
				name={chat.userBName}
				presence={getPresenceForUser(presence, chat.userBId)}
			/>
		</div>
	);
}

function ParticipantAvatar({
	className,
	image,
	name,
	presence,
}: {
	className?: string;
	image: string | null;
	name: string;
	presence?: ChatPresenceParticipant | null;
}) {
	return (
		<div className={cn("relative size-8 shrink-0", className)}>
			<Avatar className="size-8 border-2 border-background">
				{image && <AvatarImage alt={name} src={image} />}
				<AvatarFallback className="text-[10px]">{getInitials(name)}</AvatarFallback>
			</Avatar>
			{presence && (
				<span className="absolute right-0 bottom-0 flex size-3 items-center justify-center rounded-full bg-background">
					<PresenceDot presence={presence} />
				</span>
			)}
		</div>
	);
}

function PresenceDot({ presence }: { presence: ChatPresenceParticipant | null | undefined }) {
	const online = presence?.status === "online";
	const unknown = presence?.status === "unknown";
	const active = online && presence?.state === "active";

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

function getPresenceForUser(participants: ChatPresenceParticipant[] | undefined, userId: string) {
	if (!participants) return undefined;
	return participants?.find((participant) => participant.userId === userId) ?? null;
}

function getPresenceLabel(presence: ChatPresenceParticipant | null | undefined) {
	if (presence === undefined) return "Checking";
	if (presence?.status === "unknown") return "Unknown";
	if (!presence || presence.status === "offline") return "Offline";
	if (presence.chatStatus === "active_in_chat") return "Active here";
	if (presence.chatStatus === "online_elsewhere") return "Online elsewhere";
	if (presence.state === "active") return "Active now";
	if (presence.state === "idle") return "Idle";
	if (presence.state === "background") return "Away";
	return "Online";
}

function getParticipant(chat: Chat, userId: string) {
	if (chat.userAId === userId) return { image: chat.userAImage, name: chat.userAName };
	if (chat.userBId === userId) return { image: chat.userBImage, name: chat.userBName };
	return { image: null, name: "Unknown user" };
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

function formatChatSessionTime(value: string) {
	return new Date(value).toLocaleString(undefined, {
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}
