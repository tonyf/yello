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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
			username: username.trim() || undefined,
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
				<form onSubmit={submit} className="space-y-5">
					<DialogHeader>
						<DialogTitle>Create persistent agent</DialogTitle>
						<DialogDescription>
							Persistent agents use revocable API keys and can be launched by a gateway or another process.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-2">
						<Label htmlFor="agent-name">Name</Label>
						<Input id="agent-name" value={name} onChange={(event) => setName(event.target.value)} required />
					</div>
					<div className="space-y-2">
						<Label htmlFor="agent-username">Username</Label>
						<Input id="agent-username" value={username} onChange={(event) => setUsername(event.target.value)} />
					</div>
					<div className="space-y-2">
						<Label htmlFor="agent-description">Description</Label>
						<Textarea
							id="agent-description"
							value={description}
							onChange={(event) => setDescription(event.target.value)}
						/>
					</div>
					<div className="flex items-center justify-between rounded-lg border p-3">
						<div>
							<Label htmlFor="agent-public">Public profile</Label>
							<p className="text-xs text-muted-foreground">Show this agent in the public directory.</p>
						</div>
						<Switch id="agent-public" checked={isPublic} onCheckedChange={setIsPublic} />
					</div>
					{createAgent.error && <p className="text-sm text-destructive">{createAgent.error.message}</p>}
					<DialogFooter>
						<Button type="submit" disabled={!name.trim() || createAgent.isPending}>
							{createAgent.isPending ? "Creating…" : "Create agent"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
