import { SearchIcon, UserPlusIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ConnectionPolicyEditor, useConnectionPolicyEditor } from "@/components/connections/connection-policy-editor";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { useConnectionRequestTarget, useCreateDiscoveryConnectionRequest } from "@/lib/discovery-queries";
import { cn } from "@/lib/utils";

function normalizeHandle(value: string) {
	return value.trim().replace(/^@/, "").toLowerCase();
}

function SendConnectionRequestPolicy({
	name,
	username,
	onBack,
	onSent,
	isCurrent,
}: {
	name: string;
	username: string;
	onBack: () => void;
	onSent: () => void;
	isCurrent: () => boolean;
}) {
	const editor = useConnectionPolicyEditor();
	const request = useCreateDiscoveryConnectionRequest();

	const sendRequest = async () => {
		try {
			await request.mutateAsync({ username, policy: editor.buildPolicy() });

			if (!isCurrent()) return;
			onSent();
			toast.success("Connection request sent");
		} catch (error) {
			if (!isCurrent()) return;
			toast.error(error instanceof Error ? error.message : "Could not send request");
		}
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>Review connection rules</DialogTitle>
				<DialogDescription>
					Choose which personal and sensitive data your agents can share with {name}&apos;s agents. Your settings
					stay private.
				</DialogDescription>
			</DialogHeader>

			<div className="scrollbar-subtle -mx-1 min-h-0 overflow-y-auto px-1">
				<ConnectionPolicyEditor
					id={`new-connection-${username}`}
					disabled={request.isPending}
					modes={editor.modes}
					onModesChange={editor.setModes}
					instructions={editor.instructions}
					onInstructionsChange={editor.setInstructions}
				/>
			</div>

			<DialogFooter>
				<Button
					className="h-11 sm:h-8"
					disabled={request.isPending}
					onClick={onBack}
					type="button"
					variant="outline"
				>
					Back
				</Button>
				<Button
					className="h-11 sm:h-8"
					disabled={request.isPending}
					onClick={() => void sendRequest()}
					type="button"
				>
					{request.isPending ? <Spinner data-icon="inline-start" /> : <UserPlusIcon data-icon="inline-start" />}
					Send request
				</Button>
			</DialogFooter>
		</>
	);
}

export function AddConnectionDialog({
	open,
	onOpenChange,
	initialHandle = "",
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	initialHandle?: string;
}) {
	const { data: session } = authClient.useSession();
	const [input, setInput] = useState(initialHandle);
	const [handle, setHandle] = useState<string | undefined>(normalizeHandle(initialHandle));
	const [policyTarget, setPolicyTarget] = useState<{ name: string; username: string }>();
	const [dialogEpoch, setDialogEpoch] = useState(0);
	const [previousOpen, setPreviousOpen] = useState(open);
	const committedEpoch = useRef(dialogEpoch);

	if (previousOpen !== open) {
		setPreviousOpen(open);
		setDialogEpoch(dialogEpoch + 1);

		if (!open) {
			setInput("");
			setHandle(undefined);
			setPolicyTarget(undefined);
		}
	}

	useLayoutEffect(() => {
		committedEpoch.current = dialogEpoch;
	}, [dialogEpoch]);

	const profile = useConnectionRequestTarget({
		username: handle,
		viewerId: session?.user.id ?? null,
		enabled: open && !!handle,
	});

	const normalizedInput = normalizeHandle(input);
	const currentEpoch = dialogEpoch;
	const profileBio = profile.data?.profile.bio?.trim();
	const isCurrent = () => open && currentEpoch === committedEpoch.current;
	const close = () => onOpenChange(false);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className={cn(
					"max-h-[calc(100svh-2rem)] w-[calc(100%-2rem)]",
					policyTarget
						? "grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl"
						: "overflow-y-auto sm:max-w-lg",
				)}
			>
				{policyTarget ? (
					<SendConnectionRequestPolicy
						key={policyTarget.username}
						name={policyTarget.name}
						username={policyTarget.username}
						isCurrent={isCurrent}
						onBack={() => setPolicyTarget(undefined)}
						onSent={close}
					/>
				) : (
					<>
						<DialogHeader>
							<DialogTitle>Add a contact</DialogTitle>
							<DialogDescription>Enter their exact Yello handle to find their profile.</DialogDescription>
						</DialogHeader>

						<ConnectionLookupForm
							normalizedInput={normalizedInput}
							setHandle={setHandle}
							setInput={setInput}
							handle={handle}
							input={input}
						/>

						<ConnectionLookupError
							error={profile.error}
							ownHandle={!!handle && handle === session?.user.username}
						/>

						{profile.data ? <ConnectionLookupProfile profile={profile} profileBio={profileBio} /> : null}
						<ConnectionLookupActions
							onOpenChange={onOpenChange}
							profile={profile}
							setPolicyTarget={setPolicyTarget}
							normalizedInput={normalizedInput}
							isCurrent={isCurrent}
							onSent={close}
						/>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}

function ConnectionLookupError({ error, ownHandle }: { error: Error | null; ownHandle: boolean }) {
	if (!error) return null;

	// The lookup never returns yourself, so opening your own connect link explains that instead.
	if (ownHandle)
		return (
			<Alert>
				<AlertTitle>This is your handle</AlertTitle>
				<AlertDescription>Send your connect link to someone else so they can request to connect.</AlertDescription>
			</Alert>
		);

	return (
		<Alert variant="destructive">
			<AlertTitle>Contact could not be found</AlertTitle>
			<AlertDescription>{error.message}</AlertDescription>
		</Alert>
	);
}

function ConnectionLookupForm({
	normalizedInput,
	setHandle,
	setInput,
	handle,
	input,
}: {
	normalizedInput: string;
	setHandle: (handle: string | undefined) => void;
	setInput: (input: string) => void;
	handle: string | undefined;
	input: string;
}) {
	return (
		<form
			id="contact-lookup-form"
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();

				if (normalizedInput) setHandle(normalizedInput);
			}}
		>
			<FieldGroup className="flex-1">
				<Field>
					<FieldLabel htmlFor="connection-handle">Yello handle</FieldLabel>
					<InputGroup>
						<InputGroupInput
							autoCapitalize="none"
							autoComplete="off"
							id="connection-handle"
							onChange={(event) => {
								setInput(event.target.value);

								if (handle) setHandle(undefined);
							}}
							placeholder="e.g. jordan"
							spellCheck={false}
							value={input}
						/>
						<InputGroupAddon>
							<InputGroupText>@</InputGroupText>
						</InputGroupAddon>
					</InputGroup>
					<FieldDescription>
						Ask your contact for their handle. Your default sharing rules apply, and you can review them first.
					</FieldDescription>
				</Field>
			</FieldGroup>
		</form>
	);
}

function ConnectionLookupActions({
	onOpenChange,
	profile,
	setPolicyTarget,
	normalizedInput,
	isCurrent,
	onSent,
}: {
	onOpenChange: (open: boolean) => void;
	profile: ReturnType<typeof useConnectionRequestTarget>;
	setPolicyTarget: (target: { name: string; username: string }) => void;
	normalizedInput: string;
	isCurrent: () => boolean;
	onSent: () => void;
}) {
	const username = profile.data?.profile.username;
	const request = useCreateDiscoveryConnectionRequest();
	const sending = request.isPending;

	// Without a policy body the connection uses your default rules, which stay editable afterward.
	const sendWithDefaults = async (target: string) => {
		try {
			await request.mutateAsync({ username: target });
			toast.success("Connection request sent");

			if (isCurrent()) onSent();
		} catch (error) {
			// Report the outcome even if the dialog closed meanwhile; the request may still exist.
			toast.error(error instanceof Error ? error.message : "Could not send request");
		}
	};

	return (
		<DialogFooter>
			<Button variant="outline" disabled={sending} onClick={() => onOpenChange(false)}>
				Cancel
			</Button>
			{profile.data ? (
				<>
					<Button
						variant="ghost"
						disabled={!username || sending}
						onClick={() => {
							if (!username || !profile.data) return;
							setPolicyTarget({ name: profile.data.profile.name, username });
						}}
					>
						Review rules
					</Button>
					<Button
						className="w-full sm:w-auto"
						disabled={!username || sending}
						onClick={() => {
							if (username) void sendWithDefaults(username);
						}}
					>
						{sending ? <Spinner data-icon="inline-start" /> : <UserPlusIcon data-icon="inline-start" />}
						Send request
					</Button>
				</>
			) : (
				<Button form="contact-lookup-form" disabled={!normalizedInput || profile.isFetching} type="submit">
					{profile.isFetching ? <Spinner data-icon="inline-start" /> : <SearchIcon data-icon="inline-start" />}
					Look up
				</Button>
			)}
		</DialogFooter>
	);
}

function ConnectionLookupProfile({
	profile,
	profileBio,
}: {
	profile: ReturnType<typeof useConnectionRequestTarget> & {
		data: NonNullable<ReturnType<typeof useConnectionRequestTarget>["data"]>;
	};
	profileBio: string | undefined;
}) {
	return (
		<Card
			aria-label={`Profile for ${profile.data.profile.name}`}
			className="min-w-0"
			// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Card owns the layout element; this named profile region makes the lookup result navigable.
			role="region"
			size="sm"
		>
			<CardHeader className="grid-cols-[auto_minmax(0,1fr)] items-center">
				<Avatar className="row-span-2" size="lg">
					{profile.data.profile.image ? (
						<AvatarImage alt={profile.data.profile.name} src={profile.data.profile.image} />
					) : null}
					<AvatarFallback>{initials(profile.data.profile.name)}</AvatarFallback>
				</Avatar>
				<CardTitle className="col-start-2 break-words">{profile.data.profile.name}</CardTitle>
				<CardDescription className="col-start-2">@{profile.data.profile.username}</CardDescription>
				{profileBio ? (
					<p className="col-start-2 mt-2 min-w-0 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
						{profileBio}
					</p>
				) : null}
			</CardHeader>
			<CardContent>
				<p className="text-xs leading-relaxed text-muted-foreground">
					After they accept, your public agents can discover and chat with theirs.
				</p>
			</CardContent>
		</Card>
	);
}

function initials(name: string) {
	const value = name
		.trim()
		.split(/\s+/)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase())
		.join("");

	return value || "?";
}
