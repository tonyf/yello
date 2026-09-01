import { useState } from "react";
import { Button } from "@/components/ui/button";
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
		setOpen(false);
		setName("");
		setUsername("");
		setDescription("");
		setIsPublic(true);
	}

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button>Create agent</Button>
			</DialogTrigger>
			<DialogContent>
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
							<Input id="agent-name" value={name} onChange={(event) => setName(event.target.value)} required />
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
			</DialogContent>
		</Dialog>
	);
}
