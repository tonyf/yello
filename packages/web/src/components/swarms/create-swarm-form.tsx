import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useCreateSwarm } from "@/lib/swarm-queries";

export function CreateSwarmForm({
	activeOrganizationId,
	onCancel,
}: {
	activeOrganizationId?: string | null;
	onCancel: () => void;
}) {
	const navigate = useNavigate();
	const createSwarm = useCreateSwarm();
	const [name, setName] = useState("");
	const [visibility, setVisibility] = useState<"private" | "organization" | "public">("private");
	async function submit(event: React.FormEvent) {
		event.preventDefault();
		try {
			const result = await createSwarm.mutateAsync({ name: name.trim().toLowerCase(), visibility });
			await navigate({ to: "/dashboard/swarms/$swarmId", params: { swarmId: result.swarm.id } });
		} catch {
			/* Mutation errors are displayed beside the form. */
		}
	}
	return (
		<form aria-label="Create swarm" className="flex max-w-xl flex-col gap-4 rounded-lg border p-4" onSubmit={submit}>
			<h2 className="text-lg font-medium">New swarm</h2>
			<FieldGroup>
				<Field>
					<FieldLabel htmlFor="swarm-name">Name</FieldLabel>
					<Input
						id="swarm-name"
						autoFocus
						required
						minLength={3}
						maxLength={32}
						pattern="[a-zA-Z0-9][a-zA-Z0-9-]{1,30}[a-zA-Z0-9]"
						value={name}
						onChange={(event) => setName(event.target.value)}
						disabled={createSwarm.isPending}
						aria-describedby="swarm-name-help"
					/>
					<FieldDescription id="swarm-name-help">
						3–32 letters, numbers, or hyphens. Start and end with a letter or number.
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor="new-swarm-visibility">Visibility</FieldLabel>
					<Select
						value={visibility}
						disabled={createSwarm.isPending}
						onValueChange={(value) => setVisibility(value as typeof visibility)}
					>
						<SelectTrigger id="new-swarm-visibility">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								<SelectItem value="private">Private</SelectItem>
								<SelectItem value="organization" disabled={!activeOrganizationId}>
									Organization
								</SelectItem>
								<SelectItem value="public">Contacts</SelectItem>
							</SelectGroup>
						</SelectContent>
					</Select>
					<FieldDescription>
						Members can see the swarm. Visibility controls who else can discover it.
					</FieldDescription>
				</Field>
			</FieldGroup>
			{createSwarm.isError && <FieldError>{createSwarm.error.message}</FieldError>}
			<div className="flex gap-2">
				<Button type="submit" disabled={createSwarm.isPending}>
					{createSwarm.isPending ? "Creating…" : "Create swarm"}
				</Button>
				<Button type="button" variant="outline" disabled={createSwarm.isPending} onClick={onCancel}>
					Cancel
				</Button>
			</div>
		</form>
	);
}
