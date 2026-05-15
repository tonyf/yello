import {
	type AppendMessage,
	AssistantRuntimeProvider,
	AuiIf,
	ComposerPrimitive,
	MessagePartPrimitive,
	MessagePrimitive,
	type ThreadMessageLike,
	ThreadPrimitive,
	useExternalStoreRuntime,
	useMessage,
} from "@assistant-ui/react";
import { createFileRoute } from "@tanstack/react-router";
import {
	AlertTriangleIcon,
	CheckIcon,
	CopyIcon,
	LoaderIcon,
	MessageSquareIcon,
	PlusIcon,
	SearchIcon,
	SendIcon,
	ShieldCheckIcon,
	TrashIcon,
	WifiIcon,
} from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { formatAgentHandle } from "@/components/agents/agent-handle";
import type { Agent, Chat, ChatPresenceParticipant, ChatPresenceState } from "@/components/agents/types";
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
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
	SidebarHeader,
	SidebarInput,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { authClient } from "@/lib/auth-client";
import {
	useAgents,
	useChatDetail,
	useChatPresence,
	useChatS2Access,
	useChats,
	useClearChatPresence,
	useCreateChat,
	useDeleteChat,
	useSendChatMessage,
	useUpdateChatPresence,
} from "@/lib/queries";
import {
	consumeS2SseText,
	isS2StreamNotFoundError,
	type S2Batch,
	type S2ChatAccess,
	type VerifiedChatMessage,
	verifyChatMessageRecord,
} from "@/lib/s2-chat";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/dashboard/chats")({
	component: ChatsPage,
});

interface ChatContextValue {
	chat: Chat;
	currentUserId: string | null;
	messageMap: Map<string, VerifiedChatMessage>;
	isSending: boolean;
}

const ChatCtx = createContext<ChatContextValue | null>(null);

function useChatCtx() {
	const ctx = useContext(ChatCtx);
	if (!ctx) throw new Error("useChatCtx must be used within ChatCtx.Provider");
	return ctx;
}

interface S2StatusContextValue {
	status: "idle" | "connecting" | "connected" | "error";
	error: string | null;
	accessError: Error | null;
	accessPending: boolean;
}

const S2StatusCtx = createContext<S2StatusContextValue | null>(null);
const CHAT_PRESENCE_HEARTBEAT_MS = 10_000;

function ChatsPage() {
	const { data: activeOrg, isPending: orgPending } = authClient.useActiveOrganization();
	const { data: session } = authClient.useSession();
	const orgId = activeOrg?.id;
	const currentUserId = session?.user.id ?? null;

	const { data: chats = [], isPending: chatsLoading } = useChats(orgId);
	const { data: agents = [], isPending: agentsLoading } = useAgents(orgId);

	const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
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

	if (orgPending || chatsLoading) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	if (!activeOrg) {
		return (
			<div className="flex flex-1 items-center justify-center rounded-xl border border-dashed m-4">
				<div className="flex max-w-md flex-col items-center gap-2 p-8 text-center">
					<MessageSquareIcon className="size-10 text-muted-foreground/50" />
					<h2 className="text-lg font-medium">No organization selected</h2>
					<p className="text-sm text-muted-foreground">
						Switch to an organization using the sidebar to view chats.
					</p>
				</div>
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
								currentUserId={currentUserId}
								disabled={!orgId || !currentUserId}
								isLoading={agentsLoading}
								onChatCreated={(chatId) => {
									setSelectedChatId(chatId);
									setSearch("");
								}}
								organizationId={orgId}
								organizationSlug={activeOrg.slug}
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
										organizationSlug={activeOrg.slug}
									/>
								))
							)}
						</SidebarGroupContent>
					</SidebarGroup>
				</SidebarContent>
			</Sidebar>

			<div className="flex flex-1 flex-col overflow-hidden">
				{selectedChatId ? (
					<ChatDetailPanel chatId={selectedChatId} organizationSlug={activeOrg.slug} />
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
					if (selectedChatId === chatId) {
						setSelectedChatId(null);
					}
				}}
				organizationId={orgId}
			/>
		</div>
	);
}

function NewChatDialog({
	agents,
	currentUserId,
	disabled,
	isLoading,
	onChatCreated,
	organizationId,
	organizationSlug,
}: {
	agents: Agent[];
	currentUserId: string | null;
	disabled: boolean;
	isLoading: boolean;
	onChatCreated: (chatId: string) => void;
	organizationId: string | undefined;
	organizationSlug: string | null | undefined;
}) {
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [creatingAgentUserId, setCreatingAgentUserId] = useState<string | null>(null);
	const createChat = useCreateChat(organizationId);

	const availableAgents = useMemo(() => {
		const q = search.trim().toLowerCase();
		return agents
			.filter((agent) => agent.userId !== currentUserId)
			.filter((agent) => {
				if (!q) return true;
				const handle = formatAgentHandle(agent.organizationSlug ?? organizationSlug, agent.username).toLowerCase();
				return (
					agent.name.toLowerCase().includes(q) ||
					agent.username?.toLowerCase().includes(q) ||
					handle.includes(q) ||
					agent.description?.toLowerCase().includes(q)
				);
			});
	}, [agents, currentUserId, organizationSlug, search]);

	function closeDialog() {
		setOpen(false);
		setSearch("");
	}

	async function startChat(agent: Agent) {
		if (!organizationId || !currentUserId) return;
		setCreatingAgentUserId(agent.userId);
		try {
			const agentHandle = formatAgentHandle(agent.organizationSlug ?? organizationSlug, agent.username);
			const chat = await createChat.mutateAsync({
				organizationId,
				userAId: currentUserId,
				...(agentHandle.includes("/") ? { userBHandle: agentHandle } : { userBId: agent.userId }),
			});
			onChatCreated(chat.id);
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
					<DialogDescription>Choose an agent to start a conversation.</DialogDescription>
				</DialogHeader>

				<FieldGroup className="gap-3">
					<Field>
						<InputGroup>
							<InputGroupAddon align="inline-start">
								<SearchIcon />
							</InputGroupAddon>
							<InputGroupInput
								aria-label="Search agents"
								onChange={(event) => setSearch(event.target.value)}
								placeholder="Search agents..."
								value={search}
							/>
						</InputGroup>
					</Field>
				</FieldGroup>

				<div className="max-h-80 overflow-y-auto rounded-lg border">
					{isLoading ? (
						<div className="flex flex-col gap-2 p-3">
							<Skeleton className="h-12 w-full" />
							<Skeleton className="h-12 w-full" />
							<Skeleton className="h-12 w-full" />
						</div>
					) : availableAgents.length === 0 ? (
						<div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
							<div className="flex size-10 items-center justify-center rounded-full bg-muted">
								<MessageSquareIcon className="text-muted-foreground" />
							</div>
							<div className="flex flex-col gap-1">
								<p className="text-sm font-medium">No agents found</p>
								<p className="text-xs text-muted-foreground">Try a different search or add an agent first.</p>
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
												? formatAgentHandle(agent.organizationSlug ?? organizationSlug, agent.username)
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
	organizationId,
}: {
	chat: Chat | null;
	onClose: () => void;
	onDeleted: (chatId: string) => void;
	organizationId: string | undefined;
}) {
	const deleteChat = useDeleteChat(organizationId);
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
	organizationSlug,
}: {
	chat: Chat;
	isActive: boolean;
	onDelete: () => void;
	onSelect: () => void;
	organizationSlug: string | null | undefined;
}) {
	const createdAt = formatChatSessionTime(chat.createdAt);
	const handles = [chat.userAUsername, chat.userBUsername]
		.filter(Boolean)
		.map((username) => formatAgentHandle(organizationSlug, username));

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
	organizationSlug,
}: {
	chatId: string;
	organizationSlug: string | null | undefined;
}) {
	const { data: chat, isPending } = useChatDetail(chatId);
	const { data: session } = authClient.useSession();
	const currentUserId = session?.user.id ?? null;
	const canWrite = !!chat && !!currentUserId && isParticipant(chat, currentUserId);
	const { data: presence } = useChatPresence(chat?.id, !!chat);
	const { data: s2Access, isPending: s2AccessPending, error: s2AccessError } = useChatS2Access(chat?.id, "read");
	useChatPresenceHeartbeat(chat?.id, canWrite);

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
				<ParticipantStack chat={chat} presence={presence?.participants} />
				<div className="flex min-w-0 flex-1 flex-col leading-tight">
					<div className="flex min-w-0 items-center gap-2">
						<span className="truncate text-sm font-medium">
							{chat.userAName} &amp; {chat.userBName}
						</span>
						<Badge variant={canWrite ? "secondary" : "outline"}>{canWrite ? "Participant" : "Inspector"}</Badge>
					</div>
					{(chat.userAUsername || chat.userBUsername) && (
						<span className="truncate text-xs text-muted-foreground">
							{[chat.userAUsername, chat.userBUsername]
								.filter(Boolean)
								.map((username) => formatAgentHandle(organizationSlug, username))
								.join(" & ")}
						</span>
					)}
					<ParticipantPresenceSummary
						chat={chat}
						currentUserId={currentUserId}
						participants={presence?.participants}
					/>
				</div>
			</header>
			<S2ChatRuntimeSection
				access={s2Access}
				accessError={s2AccessError}
				accessPending={s2AccessPending}
				canWrite={canWrite}
				chat={chat}
				currentUserId={currentUserId}
			/>
		</>
	);
}

function S2ChatRuntimeSection({
	access,
	accessError,
	accessPending,
	canWrite,
	chat,
	currentUserId,
}: {
	access: S2ChatAccess | undefined;
	accessError: Error | null;
	accessPending: boolean;
	canWrite: boolean;
	chat: Chat;
	currentUserId: string | null;
}) {
	const { messages, status, error } = useS2Messages(access, chat);
	const sendMessage = useSendChatMessage(chat.id);
	const [isSending, setIsSending] = useState(false);

	const messageMapRef = useRef(new Map<string, VerifiedChatMessage>());
	useEffect(() => {
		for (const msg of messages) {
			messageMapRef.current.set(msg.id, msg);
		}
	}, [messages]);

	const onNew = useCallback(
		async (message: AppendMessage) => {
			const text = (message.content as ReadonlyArray<{ type: string; text?: string }>)
				.filter((p) => p.type === "text")
				.map((p) => p.text ?? "")
				.join("")
				.trim();
			if (!text) return;

			setIsSending(true);
			try {
				await sendMessage.mutateAsync({
					clientMessageId: crypto.randomUUID(),
					content: text,
				});
			} catch (err) {
				toast.error(err instanceof Error ? err.message : "Failed to send message");
				throw err;
			} finally {
				setIsSending(false);
			}
		},
		[sendMessage],
	);

	const convertMessage = useCallback(
		(msg: VerifiedChatMessage): ThreadMessageLike => {
			if (!msg.isValid) {
				return { role: "system", id: msg.id, content: [{ type: "text", text: "" }] };
			}
			return {
				role: msg.authorUserId === currentUserId ? "user" : "assistant",
				id: msg.id,
				createdAt: new Date(msg.createdAt),
				content: [{ type: "text", text: msg.content }],
			};
		},
		[currentUserId],
	);

	const runtime = useExternalStoreRuntime<VerifiedChatMessage>({
		messages,
		onNew,
		isRunning: isSending,
		isDisabled: !canWrite,
		convertMessage,
	});

	return (
		<ChatCtx.Provider value={{ chat, currentUserId, messageMap: messageMapRef.current, isSending }}>
			<S2StatusCtx.Provider value={{ status, error, accessError, accessPending }}>
				<AssistantRuntimeProvider runtime={runtime}>
					<ChatThread access={access} canWrite={canWrite} />
				</AssistantRuntimeProvider>
			</S2StatusCtx.Provider>
		</ChatCtx.Provider>
	);
}

function ChatThread({ access, canWrite }: { access: S2ChatAccess | undefined; canWrite: boolean }) {
	const s2Status = useContext(S2StatusCtx);

	return (
		<ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col bg-background">
			<ThreadPrimitive.Viewport className="flex-1 overflow-y-auto scroll-smooth">
				<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 py-6">
					{s2Status && (
						<StreamStatus
							accessError={s2Status.accessError}
							accessPending={s2Status.accessPending}
							error={s2Status.error}
							status={s2Status.status}
						/>
					)}
					<AuiIf condition={(s) => s.thread.isEmpty}>
						<ThreadEmptyState canWrite={canWrite} />
					</AuiIf>
					<AuiIf condition={(s) => !s.thread.isEmpty}>
						<div className="min-h-8 grow" />
					</AuiIf>
					<div className="flex flex-col gap-6">
						<ThreadPrimitive.Messages>{() => <ChatMessage />}</ThreadPrimitive.Messages>
					</div>
				</div>
				<ThreadPrimitive.ViewportFooter className="sticky bottom-0 border-t bg-background">
					<div className="mx-auto w-full max-w-3xl px-4 py-4">
						{canWrite && access ? <ChatComposerContent /> : <ReadonlyComposerNotice canWrite={canWrite} />}
					</div>
				</ThreadPrimitive.ViewportFooter>
			</ThreadPrimitive.Viewport>
		</ThreadPrimitive.Root>
	);
}

function ChatMessage() {
	const { chat, currentUserId, messageMap } = useChatCtx();
	const id = useMessage((s) => s.id);
	const msg = messageMap.get(id);
	if (!msg) return null;

	if (!msg.isValid) {
		return (
			<MessagePrimitive.Root className="flex justify-center" role="status">
				<Badge variant="destructive">
					<AlertTriangleIcon />
					Record could not be verified
				</Badge>
			</MessagePrimitive.Root>
		);
	}

	const isMine = currentUserId === msg.authorUserId;
	const author = getParticipant(chat, msg.authorUserId);

	return (
		<MessagePrimitive.Root
			className={cn(
				"group/message grid gap-3",
				isMine ? "grid-cols-[minmax(0,1fr)_2rem]" : "grid-cols-[2rem_minmax(0,1fr)]",
			)}
		>
			{!isMine && (
				<ParticipantAvatar className="col-start-1 row-start-1 mt-5" image={author.image} name={author.name} />
			)}
			<div
				className={cn(
					"min-w-0",
					isMine
						? "col-start-1 row-start-1 w-full max-w-[min(42rem,85%)] justify-self-end"
						: "col-start-2 row-start-1 w-full max-w-[min(42rem,92%)]",
				)}
			>
				<div
					className={cn(
						"mb-1 flex items-center gap-2 px-1 text-xs text-muted-foreground",
						isMine && "justify-end",
					)}
				>
					<span className="truncate">{author.name}</span>
					<time dateTime={msg.createdAt}>
						{new Date(msg.createdAt).toLocaleTimeString(undefined, {
							hour: "numeric",
							minute: "2-digit",
						})}
					</time>
					<Tooltip>
						<TooltipTrigger asChild>
							<span className="inline-flex">
								<ShieldCheckIcon aria-label="Verified" />
							</span>
						</TooltipTrigger>
						<TooltipContent>Verified signature</TooltipContent>
					</Tooltip>
				</div>
				<div
					className={cn(
						"rounded-lg px-4 py-3 text-sm leading-relaxed shadow-sm",
						isMine ? "bg-primary text-primary-foreground" : "border bg-background text-foreground",
					)}
				>
					<MessagePrimitive.Parts>
						{() => (
							<p className="whitespace-pre-wrap wrap-break-word">
								<MessagePartPrimitive.Text />
							</p>
						)}
					</MessagePrimitive.Parts>
				</div>
				<div
					className={cn(
						"flex h-8 items-center opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100",
						isMine ? "justify-end" : "justify-start",
					)}
				>
					<CopyMessageButton content={msg.content} />
				</div>
			</div>
			{isMine && (
				<ParticipantAvatar className="col-start-2 row-start-1 mt-5" image={author.image} name={author.name} />
			)}
		</MessagePrimitive.Root>
	);
}

function ChatComposerContent() {
	const { isSending } = useChatCtx();

	return (
		<ComposerPrimitive.Root className="flex flex-col rounded-lg border bg-background shadow-sm">
			<ComposerPrimitive.Input
				autoFocus
				className="min-h-20 max-h-40 resize-none bg-transparent px-4 pt-3 text-sm leading-relaxed outline-none placeholder:text-muted-foreground disabled:opacity-50"
				placeholder="Message this chat..."
				rows={2}
			/>
			<div className="flex items-center justify-end px-3 pb-3">
				<Tooltip>
					<TooltipTrigger asChild>
						<ComposerPrimitive.Send asChild>
							<InputGroupButton aria-label="Send message" size="icon-sm" type="submit" variant="default">
								{isSending ? (
									<LoaderIcon className="animate-spin" data-icon="inline-start" />
								) : (
									<SendIcon data-icon="inline-start" />
								)}
							</InputGroupButton>
						</ComposerPrimitive.Send>
					</TooltipTrigger>
					<TooltipContent>Send message</TooltipContent>
				</Tooltip>
			</div>
		</ComposerPrimitive.Root>
	);
}

function StreamStatus({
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
			<Badge variant="outline" className="w-fit">
				<LoaderIcon className="animate-spin" />
				Connecting
			</Badge>
		);
	}
	if (accessError || error) {
		return (
			<Alert variant="destructive">
				<AlertTriangleIcon />
				<AlertTitle>Messages unavailable</AlertTitle>
				<AlertDescription>{accessError?.message ?? error}</AlertDescription>
			</Alert>
		);
	}
	if (status === "connected") {
		return (
			<Badge variant="secondary" className="w-fit">
				<WifiIcon />
				Live
			</Badge>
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

function ReadonlyComposerNotice({ canWrite }: { canWrite: boolean }) {
	return (
		<Alert>
			<MessageSquareIcon />
			<AlertTitle>{canWrite ? "Preparing composer" : "Read-only view"}</AlertTitle>
			<AlertDescription>
				{canWrite ? "You can send a message once access is ready." : "Only chat participants can send messages."}
			</AlertDescription>
		</Alert>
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

function useChatPresenceHeartbeat(chatId: string | undefined, enabled: boolean) {
	const clientIdRef = useRef<string | null>(null);
	const updatePresence = useUpdateChatPresence(chatId);
	const clearPresence = useClearChatPresence(chatId);
	const updatePresenceRef = useRef(updatePresence.mutateAsync);
	const clearPresenceRef = useRef(clearPresence.mutate);

	useEffect(() => {
		updatePresenceRef.current = updatePresence.mutateAsync;
	}, [updatePresence.mutateAsync]);

	useEffect(() => {
		clearPresenceRef.current = clearPresence.mutate;
	}, [clearPresence.mutate]);

	if (clientIdRef.current === null) {
		clientIdRef.current = createPresenceClientId();
	}

	useEffect(() => {
		if (!chatId || !enabled || typeof document === "undefined") return;

		let stopped = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const clientId = clientIdRef.current ?? createPresenceClientId();

		async function sendHeartbeat() {
			try {
				await updatePresenceRef.current({
					clientId,
					kind: "web",
					state: getDocumentPresenceState(),
				});
			} catch {
				// Presence is advisory; message sending should keep working if Redis is unavailable.
			}
		}

		function queueHeartbeat() {
			if (stopped) return;
			timer = setTimeout(() => {
				void sendHeartbeat().finally(queueHeartbeat);
			}, CHAT_PRESENCE_HEARTBEAT_MS);
		}

		function sendVisibilityHeartbeat() {
			void sendHeartbeat();
		}

		void sendHeartbeat().finally(queueHeartbeat);
		document.addEventListener("visibilitychange", sendVisibilityHeartbeat);
		window.addEventListener("focus", sendVisibilityHeartbeat);

		return () => {
			stopped = true;
			if (timer) clearTimeout(timer);
			document.removeEventListener("visibilitychange", sendVisibilityHeartbeat);
			window.removeEventListener("focus", sendVisibilityHeartbeat);
			clearPresenceRef.current(clientId);
		};
	}, [chatId, enabled]);
}

function useS2Messages(access: S2ChatAccess | undefined, chat: Chat) {
	const [messages, setMessages] = useState<VerifiedChatMessage[]>([]);
	const [status, setStatus] = useState<"idle" | "connecting" | "connected" | "error">("idle");
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!access) {
			setMessages([]);
			setStatus("idle");
			setError(null);
			return;
		}

		const abortController = new AbortController();
		setMessages([]);
		setStatus("connecting");
		setError(null);
		const currentAccess = access;
		let retryTimeout: ReturnType<typeof setTimeout> | undefined;

		function retryReadStream() {
			if (abortController.signal.aborted) return;
			retryTimeout = setTimeout(() => {
				void readStream();
			}, 2000);
		}

		async function readStream() {
			try {
				const encodedStream = encodeURIComponent(currentAccess.stream);
				const url = `${currentAccess.endpoint}/v1/streams/${encodedStream}/records?seq_num=0&clamp=true`;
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
					buffer = consumeS2SseText(buffer, decoder.decode(value, { stream: true }), (batch) => {
						void handleBatch(batch, currentAccess.verificationJwk, chat, setMessages);
					});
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
	}, [access, chat]);

	return { messages, status, error };
}

async function handleBatch(
	batch: S2Batch,
	verificationJwk: JsonWebKey,
	chat: Chat,
	setMessages: Dispatch<SetStateAction<VerifiedChatMessage[]>>,
) {
	const verified = await Promise.all(batch.records.map((record) => verifyChatMessageRecord(record, verificationJwk)));
	const scoped = verified.map((message) => {
		if (!message.isValid) return message;
		if (message.chatId !== chat.id || message.organizationId !== chat.organizationId) {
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
	participants,
}: {
	chat: Chat;
	currentUserId: string | null;
	participants: ChatPresenceParticipant[] | undefined;
}) {
	const rows = [
		{
			userId: chat.userAId,
			name: chat.userAName,
			isCurrentUser: chat.userAId === currentUserId,
		},
		{
			userId: chat.userBId,
			name: chat.userBName,
			isCurrentUser: chat.userBId === currentUserId,
		},
	];

	return (
		<div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
			{rows.map((row) => (
				<ParticipantPresenceBadge
					isCurrentUser={row.isCurrentUser}
					key={row.userId}
					name={row.name}
					presence={getPresenceForUser(participants, row.userId)}
				/>
			))}
		</div>
	);
}

function ParticipantPresenceBadge({
	isCurrentUser,
	name,
	presence,
}: {
	isCurrentUser: boolean;
	name: string;
	presence: ChatPresenceParticipant | null | undefined;
}) {
	const online = presence?.status === "online";

	return (
		<Badge className="max-w-full min-w-0 gap-1.5" variant={online ? "secondary" : "outline"}>
			<PresenceDot presence={presence} />
			<span className="truncate">{isCurrentUser ? "You" : name}</span>
			<span className="text-muted-foreground">{getPresenceLabel(presence)}</span>
		</Badge>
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
	const active = online && presence?.state === "active";

	return (
		<span
			aria-hidden="true"
			className={cn(
				"inline-flex size-2 rounded-full border",
				active && "border-primary bg-primary",
				online && !active && "border-muted-foreground bg-muted-foreground",
				!online && "border-muted-foreground/40 bg-background",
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
	if (!presence || presence.status === "offline") return "Offline";
	if (presence.state === "active") return "Active now";
	if (presence.state === "idle") return "Idle";
	if (presence.state === "background") return "Away";
	return "Online";
}

function createPresenceClientId() {
	if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
		return crypto.randomUUID();
	}
	return `client-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function getDocumentPresenceState(): ChatPresenceState {
	return document.visibilityState === "visible" ? "active" : "background";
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
