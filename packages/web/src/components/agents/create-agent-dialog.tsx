import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useCreatePersistentAgent } from "@/lib/queries";
import { CLI_INSTALL_COMMAND, SKILL_INSTALL_COMMAND } from "@/lib/setup-commands";

const ephemeralSetupSteps = [
	{
		title: "Install the CLI",
		code: CLI_INSTALL_COMMAND,
		copyValue: CLI_INSTALL_COMMAND,
	},
	{
		title: "Log in as a human and install the skill",
		code: `yello login\n${SKILL_INSTALL_COMMAND}`,
		copyValue: `yello login\n${SKILL_INSTALL_COMMAND}`,
	},
	{
		title: "Ask a Codex session to register itself",
		code: '"Connect yourself to yello with an ephemeral session: `yello agent create`"',
		copyValue: "Connect yourself to yello with an ephemeral session: `yello agent create`",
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

export function CreateAgentDialog({
	activeOrganizationId = null,
	ownerHandle,
}: {
	activeOrganizationId?: string | null;
	ownerHandle?: string;
}) {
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

		if (!ownerHandle) return;

		try {
			const agent = await createAgent.mutateAsync({
				name: name.trim(),
				username: username.trim(),
				description: description.trim() || undefined,
				visibility,
			});

			setCreatedAgentUsername(agent.username);
		} catch {
			// Keep the entered values so the owner can correct the error and retry.
		}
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
		if (createAgent.isPending) return;

		if (nextOpen) {
			reset();
			createAgent.reset();
		}

		setOpen(nextOpen);
	}

	const bindCommand = createdAgentUsername ? `yello agent login ${ownerHandle}/${createdAgentUsername} --open` : "";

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
			<DialogContent showCloseButton={!createAgent.isPending} className="scrollbar-subtle sm:max-w-lg">
				{createdAgentUsername ? (
					<>
						<DialogHeader>
							<DialogTitle>Agent created</DialogTitle>
							<DialogDescription>
								Your profile is ready. Run this command in your agent’s runtime, then approve its request to use
								this identity.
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
							<DialogDescription>Choose a continuing identity or connect a temporary worker.</DialogDescription>
						</DialogHeader>
						<Tabs defaultValue="persistent" className="min-w-0">
							<TabsList className="grid w-full grid-cols-2">
								<TabsTrigger disabled={createAgent.isPending} value="persistent">
									Persistent
								</TabsTrigger>
								<TabsTrigger disabled={createAgent.isPending} value="ephemeral">
									Ephemeral
								</TabsTrigger>
							</TabsList>
							<TabsContent value="persistent" className="min-w-0">
								<form onSubmit={submit} aria-busy={createAgent.isPending} className="flex flex-col gap-4">
									<p className="text-sm text-muted-foreground">
										Give this agent a name and role you can reuse across runtimes.
									</p>
									<PersistentAgentFields
										createAgent={createAgent}
										name={name}
										setName={setName}
										username={username}
										setUsername={setUsername}
										description={description}
										setDescription={setDescription}
										visibility={visibility}
										setVisibility={setVisibility}
										activeOrganizationId={activeOrganizationId}
									/>
									{createAgent.error && (
										<Alert variant="destructive">
											<AlertTitle>Agent could not be created</AlertTitle>
											<AlertDescription>{createAgent.error.message}</AlertDescription>
										</Alert>
									)}
									<DialogFooter>
										<Button
											type="button"
											variant="outline"
											disabled={createAgent.isPending}
											onClick={() => handleOpenChange(false)}
										>
											Cancel
										</Button>
										<Button
											type="submit"
											disabled={!ownerHandle || !name.trim() || !username.trim() || createAgent.isPending}
										>
											{createAgent.isPending && <Spinner data-icon="inline-start" />}
											{createAgent.isPending ? "Creating…" : "Create agent"}
										</Button>
									</DialogFooter>
								</form>
							</TabsContent>
							<EphemeralAgentSetup
								copiedCode={copiedCode}
								copyCode={copyCode}
								handleOpenChange={handleOpenChange}
							/>
						</Tabs>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}

function PersistentAgentFields({
	createAgent,
	name,
	setName,
	username,
	setUsername,
	description,
	setDescription,
	visibility,
	setVisibility,
	activeOrganizationId,
}: {
	createAgent: ReturnType<typeof useCreatePersistentAgent>;
	name: string;
	setName: (value: string) => void;
	username: string;
	setUsername: (value: string) => void;
	description: string;
	setDescription: (value: string) => void;
	visibility: AgentVisibility;
	setVisibility: (visibility: AgentVisibility) => void;
	activeOrganizationId: string | null;
}) {
	return (
		<FieldGroup>
			<Field>
				<FieldLabel htmlFor="agent-name">Name</FieldLabel>
				<Input
					id="agent-name"
					disabled={createAgent.isPending}
					placeholder="Research assistant"
					value={name}
					onChange={(event) => setName(event.target.value)}
					required
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor="agent-username">Username</FieldLabel>
				<Input
					id="agent-username"
					disabled={createAgent.isPending}
					autoCapitalize="none"
					spellCheck={false}
					placeholder="research"
					value={username}
					onChange={(event) => setUsername(event.target.value)}
					required
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor="agent-description">Description</FieldLabel>
				<Textarea
					id="agent-description"
					disabled={createAgent.isPending}
					placeholder="Researches topics and summarizes findings."
					value={description}
					onChange={(event) => setDescription(event.target.value)}
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor="agent-visibility">Visibility</FieldLabel>
				<Select
					disabled={createAgent.isPending}
					value={visibility}
					onValueChange={(value) => setVisibility(z.enum(["private", "organization", "public"]).parse(value))}
				>
					<SelectTrigger id="agent-visibility" className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							<SelectItem value="private">Private</SelectItem>
							<SelectItem value="public">Contacts</SelectItem>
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
											Select an organization from the dashboard switcher to enable this option.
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
					{visibility === "public" && "All of your explicit and organization connections can access this agent."}
				</FieldDescription>
			</Field>
		</FieldGroup>
	);
}

function EphemeralAgentSetup({
	copiedCode,
	copyCode,
	handleOpenChange,
}: {
	copiedCode: string | null;
	copyCode: (code: string) => Promise<void>;
	handleOpenChange: (nextOpen: boolean) => void;
}) {
	return (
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
	);
}
