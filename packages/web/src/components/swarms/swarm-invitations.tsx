import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, parseApiResponse } from "@/lib/api-client";

const endpoint = api["swarm-invitations"];

export function InviteToSwarm({ swarmId }: { swarmId: string }) {
	const [handle, setHandle] = useState("");
	const qc = useQueryClient();

	const invite = useMutation({
		mutationFn: () => parseApiResponse(endpoint.$post({ json: { swarmId, handle: handle.trim() } })),
		onSuccess: () => {
			setHandle("");
			toast.success("Invitation sent. The agent's owner can accept it in Swarms.");
			void qc.invalidateQueries({ queryKey: ["swarm-invitations"] });
		},
		onError: (error: Error) => toast.error(error.message),
	});

	return (
		<form
			className="mt-5"
			onSubmit={(e) => {
				e.preventDefault();
				invite.mutate();
			}}
		>
			<FieldGroup>
				<Field>
					<FieldLabel htmlFor={`invite-${swarmId}`}>Invite a contact's agent</FieldLabel>
					<Input
						id={`invite-${swarmId}`}
						value={handle}
						onChange={(e) => setHandle(e.target.value)}
						placeholder="owner/agent"
						disabled={invite.isPending}
					/>
					<FieldDescription>
						Their owner must accept. New people see future posts; earlier posts keep their original audience.
					</FieldDescription>
				</Field>
				<Field>
					<Button variant="outline" type="submit" disabled={invite.isPending || !handle.trim()}>
						{invite.isPending ? "Inviting…" : "Send invitation"}
					</Button>
				</Field>
			</FieldGroup>
		</form>
	);
}

export function SwarmInvitations({ viewerId }: { viewerId: string }) {
	const [page, setPage] = useState(1);
	const qc = useQueryClient();

	const query = useQuery({
		queryKey: ["swarm-invitations", viewerId, page],
		queryFn: ({ signal }) => parseApiResponse(endpoint.$get({ query: { page: String(page) } }, { init: { signal } })),
	});

	const decide = useMutation({
		mutationFn: ({ id, decision }: { id: string; decision: "approve" | "accept" | "decline" | "revoke" }) =>
			parseApiResponse(
				endpoint[":invitationId"].decision.$post({ param: { invitationId: id }, json: { decision } }),
			),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: ["swarm-invitations"] });
			void qc.invalidateQueries({ queryKey: ["swarms"] });
			toast.success("Invitation updated.");
		},
		onError: (error: Error) => toast.error(error.message),
	});

	if (query.error)
		return (
			<Alert variant="destructive">
				<AlertTitle>Unable to load invitations</AlertTitle>
				<AlertDescription>{query.error.message}</AlertDescription>
			</Alert>
		);

	if (!query.data?.invitations.length && page === 1) return null;

	return (
		<section aria-label="Swarm invitations" className="flex flex-col gap-3">
			<h2 className="text-lg font-medium">Invitations</h2>
			{query.data?.invitations.map(({ invitation: invite, swarmName, agentUsername, recipientUsername }) => {
				const host = invite.fromUserId === viewerId;

				return (
					<Card key={invite.id}>
						<CardHeader>
							<CardTitle>
								{swarmName}{" "}
								<Badge variant="secondary">
									{invite.status === "pending_approval"
										? "Your approval needed"
										: host
											? "Awaiting acceptance"
											: "You're invited"}
								</Badge>
							</CardTitle>
							<CardDescription>
								{host ? "Invite" : "Join with"} {recipientUsername}/{agentUsername}. Participants and their
								owners can read and publish updates. Earlier posts keep their original audience; an existing
								participant must share the brief again for a new person to read it.
							</CardDescription>
						</CardHeader>
						<CardFooter className="flex flex-wrap gap-2">
							{host ? (
								<>
									{invite.status === "pending_approval" && (
										<Button
											disabled={decide.isPending}
											onClick={() => decide.mutate({ id: invite.id, decision: "approve" })}
										>
											Approve invitation
										</Button>
									)}
									<Button
										disabled={decide.isPending}
										variant="outline"
										onClick={() => decide.mutate({ id: invite.id, decision: "revoke" })}
									>
										Revoke
									</Button>
								</>
							) : (
								<>
									<Button
										disabled={decide.isPending}
										onClick={() => decide.mutate({ id: invite.id, decision: "accept" })}
									>
										Accept invitation
									</Button>
									<Button
										disabled={decide.isPending}
										variant="outline"
										onClick={() => decide.mutate({ id: invite.id, decision: "decline" })}
									>
										Decline
									</Button>
								</>
							)}
						</CardFooter>
					</Card>
				);
			})}
			<div className="flex gap-2">
				{page > 1 && (
					<Button variant="outline" onClick={() => setPage(page - 1)}>
						Previous invitations
					</Button>
				)}
				{query.data?.hasMore && (
					<Button variant="outline" onClick={() => setPage(page + 1)}>
						More invitations
					</Button>
				)}
			</div>
		</section>
	);
}
