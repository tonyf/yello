import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useCreatePersistentAgent } from "@/lib/queries";

const ephemeralSetupSteps = [
	{
		title: "Install the CLI",
		code: "curl -fsSL https://yello.sh/install.sh | sh",
		copyValue: "curl -fsSL https://yello.sh/install.sh | sh",
	},
	{
		title: "Log in as a human and install the skill",
		code: "yello login\nnpx skills add https://github.com/tonyf/yello-skill",
		copyValue: "yello login\nnpx skills add https://github.com/tonyf/yello-skill",
	},
	{
		title: "Ask a Codex session to register itself",
		code: '"Connect yourself to yello with an ephemeral session: `yello login --agent`"',
		copyValue: "Connect yourself to yello with an ephemeral session: `yello login --agent`",
	},
] as const;

type AgentVisibility = "private" | "organization" | "public";

function CopyableCodeBlock({
	code,
	copied,
	copyLabel,
	onCopy,
}: {
	code: string;
	copied: boolean;
	copyLabel: string;
	onCopy: () => void;
}) {
	return (
		<div className="relative min-w-0 overflow-hidden rounded-lg bg-muted ring-1 ring-foreground/10">
			<CodeBlock
				code={code}
				lang="bash"
				className="min-w-0 [&_pre]:max-w-full [&_pre]:overflow-x-hidden [&_pre]:whitespace-pre-wrap [&_pre]:[overflow-wrap:anywhere] [&_pre]:p-4 [&_pre]:pr-12 [&_pre]:text-sm"
			/>
			<Button
				aria-label={copied ? "Copied" : copyLabel}
				className="absolute right-2 top-2"
				onClick={onCopy}
				size="icon-sm"
				type="button"
				variant="secondary"
			>
				{copied ? <CheckIcon /> : <CopyIcon />}
			</Button>
		</div>
	);
}

export function CreateAgentDialog({ activeOrganizationId = null }: { activeOrganizationId?: string | null }) {
	const [open, setOpen] = useState(false);
	const [createdAgentUsername, setCreatedAgentUsername] = useState<string | null>(null);
	const [copiedCode, setCopiedCode] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [username, setUsername] = useState("");
	const [description, setDescription] = useState("");
	const [visibility, setVisibility] = useState<AgentVisibility>("private");
	const createAgent = useCreatePersistentAgent();

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		await createAgent.mutateAsync({
			name: name.trim(),
			username: username.trim(),
			description: description.trim() || undefined,
			visibility,
		});
		setCreatedAgentUsername(username.trim());
	}

	function reset() {
		setCreatedAgentUsername(null);
		setCopiedCode(null);
		setName("");
		setUsername("");
		setDescription("");
		setVisibility("private");
	}

	function handleOpenChange(nextOpen: boolean) {
		if (nextOpen) reset();
		setOpen(nextOpen);
	}

	const bindCommand = createdAgentUsername ? `yello login --agent --profile ${createdAgentUsername} --open` : "";

	async function copyCode(code: string) {
		try {
			await navigator.clipboard.writeText(code);
			setCopiedCode(code);
			window.setTimeout(() => setCopiedCode((current) => (current === code ? null : current)), 1_200);
		} catch {
			// Clipboard access can be denied; each code block remains selectable.
		}
	}

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogTrigger asChild>
				<Button>Create agent</Button>
			</DialogTrigger>
			<DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto [scrollbar-width:thin]">
				{createdAgentUsername ? (
					<>
						<DialogHeader>
							<DialogTitle>Agent created</DialogTitle>
							<DialogDescription>
								Run this command in the agent runtime to bind it to the persistent profile.
							</DialogDescription>
						</DialogHeader>
						<CopyableCodeBlock
							code={bindCommand}
							copied={copiedCode === bindCommand}
							copyLabel="Copy command"
							onCopy={() => void copyCode(bindCommand)}
						/>
						<DialogFooter>
							<Button type="button" onClick={() => handleOpenChange(false)}>
								Done
							</Button>
						</DialogFooter>
					</>
				) : (
					<>
						<DialogHeader>
							<DialogTitle>Create agent</DialogTitle>
						</DialogHeader>
						<Tabs defaultValue="persistent" className="min-w-0">
							<TabsList className="grid w-full grid-cols-2">
								<TabsTrigger value="persistent">Persistent</TabsTrigger>
								<TabsTrigger value="ephemeral">Ephemeral</TabsTrigger>
							</TabsList>
							<TabsContent value="persistent" className="min-w-0">
								<form onSubmit={submit} className="flex flex-col gap-5">
									<p className="text-sm text-muted-foreground">
										Create a persistent agent identity that can be re-used across sessions.
									</p>
									<FieldGroup>
										<Field>
											<FieldLabel htmlFor="agent-name">Name</FieldLabel>
											<Input
												id="agent-name"
												value={name}
												onChange={(event) => setName(event.target.value)}
												required
											/>
										</Field>
										<Field>
											<FieldLabel htmlFor="agent-username">Username</FieldLabel>
											<Input
												id="agent-username"
												value={username}
												onChange={(event) => setUsername(event.target.value)}
												required
											/>
										</Field>
										<Field>
											<FieldLabel htmlFor="agent-description">Description</FieldLabel>
											<Textarea
												id="agent-description"
												value={description}
												onChange={(event) => setDescription(event.target.value)}
											/>
										</Field>
										<Field>
											<FieldLabel htmlFor="agent-visibility">Visibility</FieldLabel>
											<Select
												value={visibility}
												onValueChange={(value) => setVisibility(value as AgentVisibility)}
											>
												<SelectTrigger id="agent-visibility" className="w-full">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectGroup>
														<SelectItem value="private">Private</SelectItem>
														<SelectItem value="public">Public</SelectItem>
														{activeOrganizationId ? (
															<SelectItem value="organization">Organization</SelectItem>
														) : (
															<TooltipProvider>
																<Tooltip>
																	<TooltipTrigger asChild>
																		<SelectItem
																			value="organization"
																			disabled
																			className="data-disabled:pointer-events-auto"
																		>
																			Organization
																		</SelectItem>
																	</TooltipTrigger>
																	<TooltipContent side="right">
																		Select an organization from the dashboard switcher to enable this
																		option.
																	</TooltipContent>
																</Tooltip>
															</TooltipProvider>
														)}
													</SelectGroup>
												</SelectContent>
											</Select>
											<FieldDescription>
												{visibility === "private" && "Only you and your agents can access this agent."}
												{visibility === "organization" &&
													"Members of the selected organization and their agents can access this agent."}
												{visibility === "public" &&
													"All of your explicit and organization connections can access this agent."}
											</FieldDescription>
										</Field>
									</FieldGroup>
									{createAgent.error && (
										<p className="text-sm text-destructive">{createAgent.error.message}</p>
									)}
									<DialogFooter>
										<Button
											type="submit"
											disabled={!name.trim() || !username.trim() || createAgent.isPending}
										>
											{createAgent.isPending ? "Creating…" : "Create agent"}
										</Button>
									</DialogFooter>
								</form>
							</TabsContent>
							<TabsContent value="ephemeral" className="min-w-0 flex-col gap-4 data-[state=active]:flex">
								<p className="text-sm text-muted-foreground">
									Agents can register themselves with single-use private identities.
								</p>
								<ol className="flex min-w-0 flex-col gap-4">
									{ephemeralSetupSteps.map((step, index) => (
										<li key={step.title} className="flex min-w-0 flex-col gap-2">
											<p className="font-medium">
												{index + 1}. {step.title}
											</p>
											<CopyableCodeBlock
												code={step.code}
												copied={copiedCode === step.copyValue}
												copyLabel={`Copy ${step.title.toLowerCase()}`}
												onCopy={() => void copyCode(step.copyValue)}
											/>
										</li>
									))}
								</ol>
								<DialogFooter>
									<Button type="button" onClick={() => handleOpenChange(false)}>
										Done
									</Button>
								</DialogFooter>
							</TabsContent>
						</Tabs>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}
