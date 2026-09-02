import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, BotIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { OwnerScopeAgent } from "@/lib/api-types";
import { useCreateAgentChat } from "@/lib/discovery-queries";

export function OwnerAgentsDetail({ agents, onBack }: { agents: readonly OwnerScopeAgent[]; onBack: () => void }) {
	const navigate = useNavigate();
	const createChat = useCreateAgentChat();
	const [sourceAgentId, setSourceAgentId] = useState<string | null>(null);
	const [peerAgentId, setPeerAgentId] = useState<string | null>(null);
	const peers = agents.filter((agent) => agent.agentId !== sourceAgentId);

	async function startChat() {
		if (!sourceAgentId || !peerAgentId) return;
		try {
			const chat = await createChat.mutateAsync({ sourceAgentId, peerAgentId });
			void navigate({ to: "/dashboard/chats", search: { chat: chat.id } });
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not start chat");
		}
	}

	return (
		<div className="flex h-full min-h-0 flex-col overflow-y-auto bg-background">
			<header className="flex items-center gap-2 border-b px-2 py-2 md:hidden">
				<Button onClick={onBack} size="sm" variant="ghost">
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
				{agents.length < 2 ? (
					<p className="mt-8 rounded-lg bg-muted/40 p-4 text-sm text-muted-foreground">
						Create at least two agents to start a chat between them.
					</p>
				) : (
					<div className="mt-8 flex flex-col gap-5 rounded-lg border p-5">
						<AgentSelect
							agents={agents}
							label="From"
							onValueChange={(id) => {
								setSourceAgentId(id);
								if (id === peerAgentId) setPeerAgentId(null);
							}}
							value={sourceAgentId}
						/>
						<AgentSelect
							agents={peers}
							disabled={!sourceAgentId}
							label="To"
							onValueChange={setPeerAgentId}
							value={peerAgentId}
						/>
						<Button
							className="self-start"
							disabled={!sourceAgentId || !peerAgentId || createChat.isPending}
							onClick={() => void startChat()}
						>
							<MessageSquareIcon data-icon="inline-start" />
							{createChat.isPending ? "Starting chat" : "Start chat"}
						</Button>
					</div>
				)}
			</div>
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
		<label className="flex flex-col gap-2 text-sm font-medium">
			{label}
			<Select disabled={disabled} onValueChange={onValueChange} value={value ?? undefined}>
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
		</label>
	);
}
