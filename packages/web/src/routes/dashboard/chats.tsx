import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { MessageSquareIcon, TrashIcon } from "lucide-react";
import { useMemo } from "react";
import {
	ChatPermissionsBanner,
	ChatPermissionsButton,
	ChatPermissionsDialog,
	useChatPermissionsController,
} from "@/components/chats/chat-permissions";
import { ChatRevealsProvider } from "@/components/chats/chat-reveals-context";
import { RedactedText } from "@/components/chats/redacted-text";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient } from "@/lib/auth-client";
import { useAgents, useChatDetail, useChatMessages, useChats, useDeleteChat } from "@/lib/queries";

type ChatSearch = { chat?: string };

export const Route = createFileRoute("/dashboard/chats")({
	validateSearch: (search: Record<string, unknown>): ChatSearch => ({
		chat: typeof search.chat === "string" ? search.chat : undefined,
	}),
	component: ChatsPage,
});

function ChatsPage() {
	const navigate = useNavigate({ from: "/dashboard/chats" });
	const { chat: selectedChatId } = Route.useSearch();
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id ?? null;
	const chatsQuery = useChats(undefined, { enabled: !!viewerId, viewerId: viewerId ?? undefined });
	const agentsQuery = useAgents({ enabled: !!viewerId, viewerId: viewerId ?? undefined });
	const detailQuery = useChatDetail(selectedChatId, viewerId);
	const messages = useChatMessages(selectedChatId, !!viewerId);
	const deleteChat = useDeleteChat();
	const agentNames = useMemo(
		() => new Map((agentsQuery.data ?? []).map((agent) => [agent.agentId, agent.name])),
		[agentsQuery.data],
	);
	const chats = chatsQuery.data ?? [];
	const selected = detailQuery.data ?? chats.find((chat) => chat.id === selectedChatId) ?? null;
	const permissions = useChatPermissionsController({ chat: selected ?? undefined, currentUserId: viewerId });

	if (!viewerId) return null;
	const label = (agentId: string) => agentNames.get(agentId) ?? agentId;

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<header className="border-b px-4 py-6 lg:px-8">
				<div className="mx-auto w-full max-w-6xl">
					<h1 className="display text-2xl">Chats</h1>
					<p className="text-sm text-muted-foreground">Read conversations belonging to your managed agents.</p>
				</div>
			</header>
			<main className="mx-auto grid w-full max-w-6xl flex-1 gap-4 p-4 lg:grid-cols-[20rem_1fr] lg:p-8">
				<Card className="min-h-0">
					<CardHeader>
						<CardTitle>Conversations</CardTitle>
						<CardDescription>{chats.length} accessible chats</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-2">
						{chatsQuery.isPending ? (
							<Skeleton className="h-20" />
						) : chats.length === 0 ? (
							<p className="text-sm text-muted-foreground">No chats yet.</p>
						) : (
							chats.map((chat) => (
								<Button
									className="h-auto justify-start whitespace-normal py-3 text-left"
									key={chat.id}
									onClick={() => navigate({ search: { chat: chat.id } })}
									variant={chat.id === selectedChatId ? "secondary" : "ghost"}
								>
									<MessageSquareIcon />
									<span>
										{label(chat.agentAId)} ↔ {label(chat.agentBId)}
									</span>
								</Button>
							))
						)}
					</CardContent>
				</Card>

				<Card className="min-h-[28rem]">
					{!selectedChatId ? (
						<CardContent className="flex h-full items-center justify-center text-sm text-muted-foreground">
							Select a chat to read its messages.
						</CardContent>
					) : detailQuery.isPending || !selected ? (
						<CardContent>
							<Skeleton className="h-28" />
						</CardContent>
					) : (
						<>
							<CardHeader className="flex-row items-start justify-between gap-4">
								<div>
									<CardTitle>
										{label(selected.agentAId)} ↔ {label(selected.agentBId)}
									</CardTitle>
									<CardDescription>Read-only owner view</CardDescription>
								</div>
								<div className="flex items-center gap-2">
									<ChatPermissionsButton controller={permissions} />
									<Button
										aria-label="Delete chat"
										disabled={deleteChat.isPending}
										onClick={async () => {
											if (!window.confirm("Delete this chat and its message history?")) return;
											await deleteChat.mutateAsync(selected.id);
											await navigate({ search: {} });
										}}
										variant="destructive"
									>
										<TrashIcon /> Delete
									</Button>
								</div>
							</CardHeader>
							<ChatPermissionsBanner controller={permissions} />
							<CardContent className="flex flex-col gap-3">
								{messages.error ? <p className="text-sm text-destructive">{messages.error.message}</p> : null}
								{messages.isLoading && messages.events.length === 0 ? <Skeleton className="h-32" /> : null}
								<ChatRevealsProvider chatId={selected.id}>
									{messages.events.map((event) => {
										if (event.type !== "message") return null;
										const isAgentA = event.message.fromAgentId === selected.agentAId;
										return (
											<div className="rounded-lg border p-3" key={event.seqNum}>
												<div className="mb-1 flex justify-between text-xs text-muted-foreground">
													<span>{label(isAgentA ? selected.agentAId : selected.agentBId)}</span>
													<time>{new Date(event.message.signature.createdAt).toLocaleString()}</time>
												</div>
												<p className="whitespace-pre-wrap text-sm">
													<RedactedText text={event.message.content} />
												</p>
											</div>
										);
									})}
								</ChatRevealsProvider>
							</CardContent>
						</>
					)}
				</Card>
			</main>
			<ChatPermissionsDialog controller={permissions} />
		</div>
	);
}
