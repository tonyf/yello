import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useCreateSwarm } from "@/lib/swarm-queries";
import { cn } from "@/lib/utils";

export function CreateSwarmForm({
	activeOrganizationId,
	onCancel,
	inDialog = false,
	onPendingChange,
}: {
	activeOrganizationId?: string | null;
	onCancel: () => void;
	inDialog?: boolean;
	onPendingChange?: (pending: boolean) => void;
}) {
	const navigate = useNavigate();
	const createSwarm = useCreateSwarm();
	const [name, setName] = useState("");
	const [visibility, setVisibility] = useState<"private" | "organization" | "public">("private");

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		onPendingChange?.(true);

		try {
			const result = await createSwarm.mutateAsync({ name: name.trim().toLowerCase(), visibility });
			await navigate({ to: "/dashboard/swarms/$swarmId", params: { swarmId: result.swarm.id } });
		} catch {
			/* Mutation errors are displayed beside the form. */
		} finally {
			onPendingChange?.(false);
		}
	}

	return (
		<form
			aria-label="Create swarm"
			aria-busy={createSwarm.isPending}
			className={cn("flex flex-col gap-4", !inDialog && "max-w-xl rounded-lg border p-4")}
			onSubmit={submit}
		>
			{!inDialog && <h2 className="text-lg font-medium">New swarm</h2>}
			<FieldGroup>
				<Field>
					<FieldLabel htmlFor="swarm-name">Name</FieldLabel>
					<Input
						id="swarm-name"
						placeholder="product-launch"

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
						onValueChange={(value) => setVisibility(z.enum(["private", "organization", "public"]).parse(value))}
					>
						<SelectTrigger id="new-swarm-visibility" className="w-full">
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
			{createSwarm.isError && (
				<Alert variant="destructive">
					<AlertTitle>Swarm could not be created</AlertTitle>
					<AlertDescription>{createSwarm.error.message}</AlertDescription>
				</Alert>
			)}
			<DialogFooter className={cn(!inDialog && "m-0 border-0 bg-transparent p-0")}>
				<Button type="button" variant="outline" disabled={createSwarm.isPending} onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" disabled={createSwarm.isPending || !name.trim()}>
					{createSwarm.isPending && <Spinner data-icon="inline-start" />}
					{createSwarm.isPending ? "Creating…" : "Create swarm"}
				</Button>
			</DialogFooter>
		</form>
	);
}
