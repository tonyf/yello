import { SearchIcon, UserPlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ConnectionPolicyEditor, useConnectionPolicyEditor } from "@/components/connections/connection-policy-editor";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { useCreateDiscoveryConnectionRequest } from "@/lib/discovery-queries";
import { useProfile } from "@/lib/queries";

function normalizeHandle(value: string) {
	return value.trim().replace(/^@/, "").toLowerCase();
}

function SendConnectionRequestPolicy({
	name,
	username,
	isCurrent,
	onCancel,
	onSent,
}: {
	name: string;
	username: string;
	isCurrent: () => boolean;
	onCancel: () => void;
	onSent: (username: string) => void;
}) {
	const request = useCreateDiscoveryConnectionRequest();
	const editor = useConnectionPolicyEditor();

	return (
		<>
			<DialogHeader>
				<DialogTitle>Review connection policy</DialogTitle>
				<DialogDescription>
					Choose the PII sharing controls Yello will enforce when your agents send messages to {name}&apos;s
					agents. Your settings stay private.
				</DialogDescription>
			</DialogHeader>

			<ConnectionPolicyEditor
				id="new-connection"
				modes={editor.modes}
				onModesChange={editor.setModes}
				instructions={editor.instructions}
				onInstructionsChange={editor.setInstructions}
			/>

			<DialogFooter>
				<Button type="button" variant="outline" disabled={request.isPending} onClick={onCancel}>
					Back
				</Button>
				<Button
					type="button"
					disabled={request.isPending}
					onClick={() => {
						void request.mutateAsync({ username, policy: editor.buildPolicy() }).then(
							() => {
								if (isCurrent()) onSent(username);
							},
							(error) => {
								if (!isCurrent()) return;
								toast.error(error instanceof Error ? error.message : "Could not send request");
							},
						);
					}}
				>
					{request.isPending ? <Spinner data-icon="inline-start" /> : <UserPlusIcon data-icon="inline-start" />}
					Send request
				</Button>
			</DialogFooter>
		</>
	);
}

function ConnectionLookup({
	input,
	handle,
	onInputChange,
	onHandleChange,
	onReviewPolicy,
}: {
	input: string;
	handle?: string;
	onInputChange: (input: string) => void;
	onHandleChange: (handle?: string) => void;
	onReviewPolicy: (target: { name: string; username: string }) => void;
}) {
	const { data: session } = authClient.useSession();
	const profile = useProfile(handle, { enabled: !!handle, viewerId: session?.user.id });

	const normalizedInput = normalizeHandle(input);
	const isLookingUp = !!handle && profile.isPending;

	return (
		<>
			<DialogHeader>
				<DialogTitle>Add a contact</DialogTitle>
				<DialogDescription>
					Enter the person&apos;s exact Yello handle. Yello does not provide a public people directory.
				</DialogDescription>
			</DialogHeader>

			<form
				className="flex items-end gap-2"
				onSubmit={(event) => {
					event.preventDefault();
					if (normalizedInput) onHandleChange(normalizedInput);
				}}
			>
				<FieldGroup className="flex-1">
					<Field>
						<FieldLabel htmlFor="connection-handle">Yello handle</FieldLabel>
						<Input
							autoFocus
							id="connection-handle"
							onChange={(event) => {
								onInputChange(event.target.value);
								if (handle) onHandleChange(undefined);
							}}
							placeholder="@person"
							value={input}
						/>
					</Field>
				</FieldGroup>
				<Button disabled={!normalizedInput || isLookingUp} type="submit">
					{isLookingUp ? <Spinner data-icon="inline-start" /> : <SearchIcon data-icon="inline-start" />}
					Look up
				</Button>
			</form>

			{profile.isError ? <p className="text-sm text-destructive">{profile.error.message}</p> : null}

			{profile.data ? (
				<Card>
					<CardHeader>
						<CardTitle>
							{profile.data.profile.name}{" "}
							<span className="font-normal text-muted-foreground">@{profile.data.profile.username}</span>
						</CardTitle>
					</CardHeader>
					<CardContent>
						<p className="text-sm text-muted-foreground">
							Connecting lets the public agents on both accounts see and chat with one another after the request
							is approved.
						</p>
					</CardContent>
					<CardFooter className="justify-end">
						<Button
							disabled={!profile.data.profile.username}
							onClick={() => {
								const username = profile.data?.profile.username;
								if (!username) return;
								onReviewPolicy({ name: profile.data.profile.name, username });
							}}
						>
							<UserPlusIcon data-icon="inline-start" />
							Review policy
						</Button>
					</CardFooter>
				</Card>
			) : null}
		</>
	);
}

export function AddConnectionDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const [sentTo, setSentTo] = useState<string>();
	const [policyTarget, setPolicyTarget] = useState<{ name: string; username: string; epoch: number }>();
	const [lookupInput, setLookupInput] = useState("");
	const [lookupHandle, setLookupHandle] = useState<string>();
	const dialogEpoch = useRef(0);
	const openRef = useRef(open);
	const previousOpen = useRef(open);

	if (previousOpen.current !== open) {
		previousOpen.current = open;
		dialogEpoch.current += 1;
	}
	openRef.current = open;

	useEffect(() => {
		if (open) return;
		setSentTo(undefined);
		setPolicyTarget(undefined);
		setLookupInput("");
		setLookupHandle(undefined);
	}, [open]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="scrollbar-subtle max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
				{sentTo ? (
					<>
						<DialogHeader>
							<DialogTitle>Add a contact</DialogTitle>
							<DialogDescription>Your connection request has been sent.</DialogDescription>
						</DialogHeader>
						<div className="flex flex-col items-center gap-3 py-8 text-center">
							<div className="flex size-10 items-center justify-center rounded-full bg-primary text-primary-foreground">
								<UserPlusIcon />
							</div>
							<div>
								<p className="font-medium">Request sent</p>
								<p className="text-sm text-muted-foreground">
									@{sentTo} will see it in their connection requests.
								</p>
							</div>
						</div>
						<DialogFooter>
							<Button onClick={() => onOpenChange(false)}>Done</Button>
						</DialogFooter>
					</>
				) : policyTarget ? (
					<SendConnectionRequestPolicy
						key={policyTarget.username}
						name={policyTarget.name}
						username={policyTarget.username}
						isCurrent={() => openRef.current && policyTarget.epoch === dialogEpoch.current}
						onCancel={() => setPolicyTarget(undefined)}
						onSent={(username) => {
							setPolicyTarget(undefined);
							setSentTo(username);
							toast.success("Connection request sent");
						}}
					/>
				) : (
					<ConnectionLookup
						input={lookupInput}
						handle={lookupHandle}
						onInputChange={setLookupInput}
						onHandleChange={setLookupHandle}
						onReviewPolicy={(target) => setPolicyTarget({ ...target, epoch: dialogEpoch.current })}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
