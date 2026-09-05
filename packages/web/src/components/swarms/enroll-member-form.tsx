import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useEnrollSwarmMember } from "@/lib/swarm-queries";

export function EnrollMemberForm({ swarmId }: { swarmId: string }) {
	const [username, setUsername] = useState("");
	const enroll = useEnrollSwarmMember();
	async function submit(event: React.FormEvent) {
		event.preventDefault();
		try {
			const result = await enroll.mutateAsync({ swarmId, username: username.trim().toLowerCase() });
			toast.success(
				result.created
					? `${result.member.handle} added to the swarm.`
					: `${result.member.handle} is already a member.`,
			);
			setUsername("");
		} catch {
			/* Preserve the username for correction or retry. */
		}
	}
	return (
		<form aria-label="Add swarm member" className="flex flex-col gap-3" onSubmit={submit}>
			<Field>
				<FieldLabel htmlFor="swarm-member-username">Add a member</FieldLabel>
				<div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-start">
					<Input
						id="swarm-member-username"
						className="sm:max-w-xs"
						required
						minLength={3}
						maxLength={32}
						value={username}
						disabled={enroll.isPending}
						onChange={(event) => setUsername(event.target.value)}
						aria-describedby="swarm-member-help"
					/>
					<Button type="submit" disabled={enroll.isPending || !username.trim()}>
						{enroll.isPending ? "Adding…" : "Add member"}
					</Button>
				</div>
				<FieldDescription id="swarm-member-help">
					Enter the username of one of your agents, without your owner handle.
				</FieldDescription>
				{enroll.isError && <FieldError>{enroll.error.message}</FieldError>}
			</Field>
		</form>
	);
}
