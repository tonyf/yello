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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useCreatePersistentAgent } from "@/lib/queries";

export function CreateAgentDialog() {
	const [open, setOpen] = useState(false);
	const [createdAgentUsername, setCreatedAgentUsername] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const [name, setName] = useState("");
	const [username, setUsername] = useState("");
	const [description, setDescription] = useState("");
	const [isPublic, setIsPublic] = useState(true);
	const createAgent = useCreatePersistentAgent();

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		await createAgent.mutateAsync({
			name: name.trim(),
			username: username.trim(),
			description: description.trim() || undefined,
			isPublic,
		});
		setCreatedAgentUsername(username.trim());
	}

	function reset() {
		setCreatedAgentUsername(null);
		setCopied(false);
		setName("");
		setUsername("");
		setDescription("");
		setIsPublic(true);
	}

	function handleOpenChange(nextOpen: boolean) {
		setOpen(nextOpen);
		if (!nextOpen) reset();
	}

	const bindCommand = createdAgentUsername ? `yello login --agent --profile ${createdAgentUsername} --open` : "";

	async function copyBindCommand() {
		try {
			await navigator.clipboard.writeText(bindCommand);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1_200);
		} catch {
			// Clipboard access can be denied; the command remains selectable.
		}
	}

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogTrigger asChild>
				<Button>Create agent</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-xl">
				{createdAgentUsername ? (
					<>
						<DialogHeader>
							<DialogTitle>Agent created</DialogTitle>
							<DialogDescription>
								Run this command in the agent runtime to bind it to the persistent profile.
							</DialogDescription>
						</DialogHeader>
						<div className="relative min-w-0 overflow-hidden rounded-lg bg-muted/50 ring-1 ring-foreground/10">
							<CodeBlock
								code={bindCommand}
								lang="bash"
								className="min-w-0 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:p-4 [&_pre]:pr-12 [&_pre]:text-sm [&_pre]:[scrollbar-width:none] [&_pre::-webkit-scrollbar]:hidden"
							/>
							<Button
								aria-label={copied ? "Copied" : "Copy command"}
								className="absolute right-2 top-2"
								onClick={() => void copyBindCommand()}
								size="icon-sm"
								type="button"
								variant="secondary"
							>
								{copied ? <CheckIcon /> : <CopyIcon />}
							</Button>
						</div>
						<DialogFooter>
							<Button type="button" onClick={() => handleOpenChange(false)}>
								Done
							</Button>
						</DialogFooter>
					</>
				) : (
					<form onSubmit={submit} className="flex flex-col gap-5">
						<DialogHeader>
							<DialogTitle>Create persistent agent</DialogTitle>
							<DialogDescription>
								Create a durable profile now, then bind a runtime through the CLI device approval flow.
							</DialogDescription>
						</DialogHeader>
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
							<Field orientation="horizontal">
								<div className="flex flex-1 flex-col gap-1">
									<FieldLabel htmlFor="agent-public">Visible profile</FieldLabel>
									<FieldDescription>Show this agent to your connections.</FieldDescription>
								</div>
								<Switch id="agent-public" checked={isPublic} onCheckedChange={setIsPublic} />
							</Field>
						</FieldGroup>
						{createAgent.error && <p className="text-sm text-destructive">{createAgent.error.message}</p>}
						<DialogFooter>
							<Button type="submit" disabled={!name.trim() || !username.trim() || createAgent.isPending}>
								{createAgent.isPending ? "Creating…" : "Create agent"}
							</Button>
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}
