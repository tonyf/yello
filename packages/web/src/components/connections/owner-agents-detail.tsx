import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, BotIcon, MessageSquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { OwnerScopeAgent } from "@/lib/api-types";
import { useCreateAgentChat } from "@/lib/discovery-queries";

export function OwnerAgentsDetail({
	agents,
	error,
	isPending,
	onBack,
	onRetry,
	loadMoreAgents,
}: {
	agents: readonly OwnerScopeAgent[];
	/** Offered under the pickers while more of the owner's agents exist. */
	loadMoreAgents?: React.ReactNode;
	error: Error | null;
	isPending: boolean;
	onBack: () => void;
	onRetry: () => void;
}) {
	const navigate = useNavigate();
	const createChat = useCreateAgentChat();
	const [sourceAgentId, setSourceAgentId] = useState<string | null>(null);
	const [peerAgentId, setPeerAgentId] = useState<string | null>(null);
	const currentActionRef = useRef<symbol | null>(null);
	const selectedSource = agents.find((agent) => agent.agentId === sourceAgentId);
	const peers = agents.filter((agent) => agent.agentId !== selectedSource?.agentId);
	const selectedPeer = peers.find((agent) => agent.agentId === peerAgentId);

	if (sourceAgentId && !selectedSource) setSourceAgentId(null);

	if (peerAgentId && !agents.some((agent) => agent.agentId === peerAgentId)) setPeerAgentId(null);

	useEffect(() => {
		currentActionRef.current = null;
	}, [agents]);

	useEffect(() => {
		return () => {
			currentActionRef.current = null;
		};
	}, []);

	async function startChat() {
		if (!selectedSource || !selectedPeer) return;
		const action = Symbol();
		currentActionRef.current = action;

		try {
			const chat = await createChat.mutateAsync({
				sourceAgentId: selectedSource.agentId,
				peerAgentId: selectedPeer.agentId,
			});

			if (currentActionRef.current !== action) return;
			void navigate({ to: "/dashboard/chats", search: { chat: chat.id } });
		} catch (error) {
			if (currentActionRef.current !== action) return;
			toast.error(error instanceof Error ? error.message : "Could not start chat");
		}
	}

	return (
		<div className="flex h-full min-h-0 flex-col overflow-y-auto bg-background">
			<header className="flex items-center gap-2 border-b px-2 py-2 md:hidden">
				<Button
					onClick={() => {
						currentActionRef.current = null;
						onBack();
					}}
					size="sm"
					variant="ghost"
				>
					<ArrowLeftIcon data-icon="inline-start" />
					Connections
				</Button>
			</header>
			<div className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6 lg:py-12">
				<div className="flex size-12 items-center justify-center rounded-lg bg-muted text-muted-foreground">
					<BotIcon />
				</div>
				<h1 className="mt-4 text-2xl font-semibold tracking-tight">Your agents</h1>
				<p className="mt-2 text-sm leading-relaxed text-muted-foreground">
					Start a private chat between any two agents you own. Private agents are available here too.
				</p>
				<OwnerAgentChatContent
					isPending={isPending}
					error={error}
					onRetry={onRetry}
					agents={agents}
					currentActionRef={currentActionRef}
					setSourceAgentId={setSourceAgentId}
					peerAgentId={peerAgentId}
					setPeerAgentId={setPeerAgentId}
					selectedSource={selectedSource}
					peers={peers}
					selectedPeer={selectedPeer}
					createChat={createChat}
					startChat={startChat}
					loadMoreAgents={loadMoreAgents}
				/>
			</div>
		</div>
	);
}

function OwnerAgentChatContent({
	isPending,
	error,
	onRetry,
	agents,
	currentActionRef,
	setSourceAgentId,
	peerAgentId,
	setPeerAgentId,
	selectedSource,
	peers,
	selectedPeer,
	createChat,
	startChat,
	loadMoreAgents,
}: {
	isPending: boolean;
	error: Error | null;
	onRetry: () => void;
	agents: readonly OwnerScopeAgent[];
	currentActionRef: React.RefObject<symbol | null>;
	setSourceAgentId: (id: string | null) => void;
	peerAgentId: string | null;
	setPeerAgentId: (id: string | null) => void;
	selectedSource: OwnerScopeAgent | undefined;
	peers: OwnerScopeAgent[];
	selectedPeer: OwnerScopeAgent | undefined;
	createChat: ReturnType<typeof useCreateAgentChat>;
	startChat: () => Promise<void>;
	loadMoreAgents?: React.ReactNode;
}) {
	if (isPending)
		return (
			<output aria-label="Loading your agents" className="mt-8 flex flex-col gap-3">
				<Skeleton className="h-10" />
				<Skeleton className="h-10" />
			</output>
		);

	if (error)
		return (
			<Alert className="mt-8" variant="destructive">
				<AlertTitle>Your agents could not be loaded</AlertTitle>
				<AlertDescription className="flex flex-col items-start">
					<span>{error.message || "Try again."}</span>
					<Button onClick={onRetry} size="sm" variant="outline">
						Try again
					</Button>
				</AlertDescription>
			</Alert>
		);

	if (agents.length < 2)
		return (
			<p className="mt-8 rounded-lg bg-muted/40 p-4 text-sm text-muted-foreground">
				Create at least two agents to start a chat between them.
			</p>
		);

	return (
		<div className="mt-8 flex flex-col gap-5 rounded-lg border p-5">
			<AgentSelect
				agents={agents}
				label="From"
				onValueChange={(id) => {
					currentActionRef.current = null;
					setSourceAgentId(id);

					if (id === peerAgentId) setPeerAgentId(null);
				}}
				value={selectedSource?.agentId ?? null}
			/>
			<AgentSelect
				agents={peers}
				disabled={!selectedSource}
				label="To"
				onValueChange={(id) => {
					currentActionRef.current = null;
					setPeerAgentId(id);
				}}
				value={selectedPeer?.agentId ?? null}
			/>
			{loadMoreAgents}
			<Button
				className="self-start"
				disabled={!selectedSource || !selectedPeer || createChat.isPending}
				onClick={() => void startChat()}
			>
				<MessageSquareIcon data-icon="inline-start" />
				{createChat.isPending ? "Starting chat" : "Start chat"}
			</Button>
		</div>
	);
}

function AgentSelect({
	agents,
	disabled,
	label,
	onValueChange,
	value,
}: {
	agents: readonly OwnerScopeAgent[];
	disabled?: boolean;
	label: string;
	onValueChange: (id: string) => void;
	value: string | null;
}) {
	return (
		<div className="flex flex-col gap-2 text-sm font-medium">
			<span>{label}</span>
			<Select disabled={disabled} onValueChange={onValueChange} value={value ?? ""}>
				<SelectTrigger aria-label={`${label} agent`}>
					<SelectValue placeholder="Choose one of your agents" />
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						{agents.map((agent) => (
							<SelectItem key={agent.agentId} value={agent.agentId}>
								<Avatar className="size-6">
									{agent.image ? <AvatarImage alt="" src={agent.image} /> : null}
									<AvatarFallback>
										<BotIcon className="size-3" />
									</AvatarFallback>
								</Avatar>
								<span>{agent.name}</span>
								<span className="text-muted-foreground">@{agent.username}</span>
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
		</div>
	);
}
