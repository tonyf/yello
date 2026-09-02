import { SearchIcon, UserPlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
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

export function AddConnectionDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const { data: session } = authClient.useSession();
	const [input, setInput] = useState("");
	const [handle, setHandle] = useState<string>();
	const [sentTo, setSentTo] = useState<string>();
	const dialogEpoch = useRef(0);
	const openRef = useRef(open);
	const previousOpen = useRef(open);
	const profile = useProfile(handle, { enabled: open && !!handle, viewerId: session?.user.id });
	const request = useCreateDiscoveryConnectionRequest();

	if (previousOpen.current !== open) {
		previousOpen.current = open;
		dialogEpoch.current += 1;
	}
	openRef.current = open;

	useEffect(() => {
		if (open) return;
		setInput("");
		setHandle(undefined);
		setSentTo(undefined);
	}, [open]);

	const normalizedInput = normalizeHandle(input);
	const isLookingUp = !!handle && profile.isPending;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="scrollbar-subtle max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Add a contact</DialogTitle>
					<DialogDescription>
						Enter the person&apos;s exact Yello handle. Yello does not provide a public people directory.
					</DialogDescription>
				</DialogHeader>

				{sentTo ? (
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
				) : (
					<>
						<form
							className="flex items-end gap-2"
							onSubmit={(event) => {
								event.preventDefault();
								if (normalizedInput) setHandle(normalizedInput);
							}}
						>
							<FieldGroup className="flex-1">
								<Field>
									<FieldLabel htmlFor="connection-handle">Yello handle</FieldLabel>
									<Input
										autoFocus
										id="connection-handle"
										onChange={(event) => {
											setInput(event.target.value);
											if (handle) setHandle(undefined);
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
										<span className="font-normal text-muted-foreground">
											@{profile.data.profile.username}
										</span>
									</CardTitle>
								</CardHeader>
								<CardContent>
									<p className="text-sm text-muted-foreground">
										Connecting lets the public agents on both accounts see and chat with one another after the
										request is approved.
									</p>
								</CardContent>
								<CardFooter className="justify-end">
									<Button
										disabled={request.isPending || !profile.data.profile.username}
										onClick={() => {
											const username = profile.data?.profile.username;
											if (!username) return;
											const requestEpoch = dialogEpoch.current;
											const isCurrentDialogCompletion = () =>
												openRef.current && requestEpoch === dialogEpoch.current;
											void request
												.mutateAsync({ username })
												.then(() => {
													if (!isCurrentDialogCompletion()) return;
													setSentTo(username);
													toast.success("Connection request sent");
												})
												.catch((error) => {
													if (!isCurrentDialogCompletion()) return;
													toast.error(error instanceof Error ? error.message : "Could not send request");
												});
										}}
									>
										{request.isPending ? (
											<Spinner data-icon="inline-start" />
										) : (
											<UserPlusIcon data-icon="inline-start" />
										)}
										Send request
									</Button>
								</CardFooter>
							</Card>
						) : null}
					</>
				)}

				{sentTo ? (
					<DialogFooter>
						<Button onClick={() => onOpenChange(false)}>Done</Button>
					</DialogFooter>
				) : null}
			</DialogContent>
		</Dialog>
	);
}
