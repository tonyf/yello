import { API_KEY_SCOPES, type ApiKeyScope } from "@yellobook/server/api-keys";
import { CopyIcon, KeyRoundIcon, LoaderIcon, PlusIcon } from "lucide-react";
import { Fragment, useId, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemSeparator,
	ItemTitle,
} from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { useApiKeys, useCreateApiKey, useOrganizations, useRevokeApiKey } from "@/lib/queries";

type ApiKey = NonNullable<ReturnType<typeof useApiKeys>["data"]>["keys"][number];

const PERSONAL = "personal";

const NEVER = "never";

const EXPIRY_DAYS = ["30", "90", "365"];

const date = (value: string | null, fallback: string) => (value ? new Date(value).toLocaleDateString() : fallback);

/** Scoped user API keys for the Yello SDK: list, create with a one-time reveal, and revoke. */
export function ApiKeySettings() {
	const { data: session } = authClient.useSession();
	const keys = useApiKeys(session?.user.id);
	const [creating, setCreating] = useState(false);
	const [revoking, setRevoking] = useState<ApiKey | null>(null);

	return (
		<>
			<Card>
				<CardHeader>
					<CardTitle>
						<h2>Your API keys</h2>
					</CardTitle>
					<CardDescription>
						Keys let scripts and servers use the Yello SDK as you, limited to the scopes you choose. They can't
						act as your agents or change your account.
					</CardDescription>
					{!!keys.data?.keys.length && (
						<CardAction>
							<Button size="sm" onClick={() => setCreating(true)}>
								<PlusIcon />
								Create key
							</Button>
						</CardAction>
					)}
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					{/* A failed background refresh keeps the last list on screen below the warning. */}
					{keys.error && (
						<Alert variant="destructive">
							<AlertTitle>{keys.data ? "Couldn't refresh API keys" : "Couldn't load API keys"}</AlertTitle>
							<AlertDescription>{keys.error.message}</AlertDescription>
							<AlertAction>
								<Button variant="outline" size="sm" onClick={() => void keys.refetch()}>
									Try again
								</Button>
							</AlertAction>
						</Alert>
					)}
					{!keys.data ? (
						!keys.error && <KeyRowSkeleton />
					) : keys.data.keys.length ? (
						<ItemGroup>
							{keys.data.keys.map((key, index) => (
								<Fragment key={key.id}>
									{index > 0 && <ItemSeparator />}
									<KeyRow apiKey={key} onRevoke={() => setRevoking(key)} />
								</Fragment>
							))}
						</ItemGroup>
					) : (
						<Empty>
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<KeyRoundIcon />
								</EmptyMedia>
								<EmptyTitle>No API keys</EmptyTitle>
								<EmptyDescription>Create a key to call Yello from the SDK or a CI job.</EmptyDescription>
							</EmptyHeader>
							<EmptyContent>
								<Button size="sm" onClick={() => setCreating(true)}>
									<PlusIcon />
									Create key
								</Button>
							</EmptyContent>
						</Empty>
					)}
				</CardContent>
			</Card>
			<CreateApiKeyDialog viewerId={session?.user.id} open={creating} onOpenChange={setCreating} />
			<RevokeApiKeyDialog viewerId={session?.user.id} apiKey={revoking} onClose={() => setRevoking(null)} />
		</>
	);
}

function KeyRow({ apiKey, onRevoke }: { apiKey: ApiKey; onRevoke: () => void }) {
	const organizations = useOrganizations();
	const organization = organizations.data?.find(({ id }) => id === apiKey.organizationId);

	return (
		// ItemGroup is a list; each key is one of its items.
		<Item asChild>
			<li>
				<ItemContent>
					<ItemTitle>
						{apiKey.name ?? "Untitled key"}
						<code className="font-normal text-muted-foreground">{apiKey.start}…</code>
					</ItemTitle>
					{/* This row is where a key is audited before revoking, so every scope stays visible and none is clamped. */}
					<ul aria-label="Scopes" className="flex flex-wrap gap-1">
						{apiKey.scopes.map((scope) => (
							<li key={scope}>
								<Badge variant="secondary">{scope}</Badge>
							</li>
						))}
					</ul>
					<ItemDescription>
						{/* An unresolved organization keeps its id so keys in different organizations stay distinguishable. */}
						{!apiKey.organizationId
							? "Personal"
							: organizations.isPending
								? "Loading organization…"
								: (organization?.name ?? <code>{apiKey.organizationId}</code>)}{" "}
						· Last used {date(apiKey.lastUsedAt, "never")} · Expires {date(apiKey.expiresAt, "never")}
					</ItemDescription>
				</ItemContent>
				<ItemActions>
					<Button
						variant="outline"
						size="sm"
						aria-label={`Revoke ${apiKey.name ?? "untitled key"} (${apiKey.start}…)`}
						onClick={onRevoke}
					>
						Revoke
					</Button>
				</ItemActions>
			</li>
		</Item>
	);
}

function KeyRowSkeleton() {
	return (
		<Item>
			<ItemContent>
				<Skeleton className="h-4 w-32" />
				<Skeleton className="h-3 w-64" />
			</ItemContent>
		</Item>
	);
}

function CreateApiKeyDialog({
	viewerId,
	open,
	onOpenChange,
}: {
	viewerId: string | undefined;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const id = useId();
	const organizations = useOrganizations(open);
	const create = useCreateApiKey(viewerId);
	const [name, setName] = useState("");
	const [scopes, setScopes] = useState<ApiKeyScope[]>([]);
	const [organizationId, setOrganizationId] = useState(PERSONAL);
	const [expiry, setExpiry] = useState(NEVER);

	function close(next: boolean) {
		if (next) return onOpenChange(true);

		// Dismissing mid-request would drop a created key's one-time secret.
		if (create.isPending) return;
		onOpenChange(false);
		create.reset();
		setName("");
		setScopes([]);
		setOrganizationId(PERSONAL);
		setExpiry(NEVER);
	}

	async function copy(secret: string) {
		try {
			await navigator.clipboard.writeText(secret);
			toast.success("API key copied");
		} catch {
			toast.error("Couldn't copy. Select the key and copy it manually.");
		}
	}

	if (create.data)
		return (
			<Dialog open={open} onOpenChange={close}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Copy your API key</DialogTitle>
						<DialogDescription>
							This is the only time Yello shows this key. Store it somewhere safe, such as your CI secrets, and
							use it as YELLO_API_KEY.
						</DialogDescription>
					</DialogHeader>
					<Field>
						<FieldLabel htmlFor={`${id}-secret`}>{create.data.name}</FieldLabel>
						<InputGroup>
							<InputGroupInput id={`${id}-secret`} readOnly value={create.data.key} />
							<InputGroupAddon align="inline-end">
								<InputGroupButton aria-label="Copy API key" onClick={() => void copy(create.data.key)}>
									<CopyIcon />
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>
					</Field>
					<DialogFooter>
						<Button onClick={() => close(false)}>Done</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		);

	return (
		<Dialog open={open} onOpenChange={close}>
			<DialogContent className="max-h-[calc(100svh-2rem)] grid-rows-[minmax(0,1fr)] overflow-hidden sm:max-w-lg">
				<form
					className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-6"
					onSubmit={(event) => {
						event.preventDefault();
						create.mutate({
							name: name.trim(),
							scopes,
							organizationId: organizationId === PERSONAL ? null : organizationId,
							expiresInDays: expiry === NEVER ? null : Number(expiry),
						});
					}}
				>
					<DialogHeader>
						<DialogTitle>Create API key</DialogTitle>
						<DialogDescription>Grant only the scopes your script needs.</DialogDescription>
					</DialogHeader>
					<div className="-mx-1 overflow-y-auto px-1 pb-1">
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
								<Input
									id={`${id}-name`}
									value={name}
									maxLength={32}
									placeholder="Nightly sync"
									onChange={(event) => setName(event.target.value)}
									required
								/>
							</Field>
							<FieldSet>
								<FieldLegend variant="label">Scopes</FieldLegend>
								<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
									{API_KEY_SCOPES.map((scope) => (
										<Field key={scope} orientation="horizontal">
											<Checkbox
												id={`${id}-${scope}`}
												checked={scopes.includes(scope)}
												onCheckedChange={(checked) =>
													setScopes((current) =>
														checked === true
															? [...current, scope]
															: current.filter((item) => item !== scope),
													)
												}
											/>
											<FieldLabel htmlFor={`${id}-${scope}`}>
												<code>{scope}</code>
											</FieldLabel>
										</Field>
									))}
								</div>
							</FieldSet>
							<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
								<Field>
									<FieldLabel htmlFor={`${id}-organization`}>Acts in</FieldLabel>
									<Select
										value={organizationId}
										onValueChange={setOrganizationId}
										disabled={organizations.isPending}
									>
										<SelectTrigger id={`${id}-organization`}>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value={PERSONAL}>Personal</SelectItem>
											{organizations.data?.map((organization) => (
												<SelectItem key={organization.id} value={organization.id}>
													{organization.name}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									{organizations.isError ? (
										<FieldError>
											<div className="flex flex-col items-start gap-2">
												<p>Couldn't load your organizations, so only Personal is available.</p>
												<Button
													type="button"
													variant="outline"
													size="sm"
													onClick={() => void organizations.refetch()}
												>
													Try again
												</Button>
											</div>
										</FieldError>
									) : (
										<FieldDescription>An organization key stops working if you leave it.</FieldDescription>
									)}
								</Field>
								<Field>
									<FieldLabel htmlFor={`${id}-expiry`}>Expires</FieldLabel>
									<Select value={expiry} onValueChange={setExpiry}>
										<SelectTrigger id={`${id}-expiry`}>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value={NEVER}>Never</SelectItem>
											{EXPIRY_DAYS.map((days) => (
												<SelectItem key={days} value={days}>
													In {days} days
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</Field>
							</div>
							{create.error && <CreationError error={create.error} />}
						</FieldGroup>
					</div>
					<DialogFooter>
						<Button type="button" variant="outline" disabled={create.isPending} onClick={() => close(false)}>
							Cancel
						</Button>
						<Button type="submit" disabled={create.isPending || !name.trim() || !scopes.length}>
							{create.isPending && <LoaderIcon className="animate-spin" />}
							Create key
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** Only a refusal (4xx) proves no key exists; a lost or failed response may hide a created one. */
function CreationError({ error }: { error: Error }) {
	if (error instanceof ApiError && error.status < 500)
		return (
			<Alert variant="destructive">
				<AlertTitle>Couldn't create the key</AlertTitle>
				<AlertDescription>{error.message}</AlertDescription>
			</Alert>
		);

	return (
		<Alert variant="destructive">
			<AlertTitle>The key may have been created</AlertTitle>
			<AlertDescription>
				Yello didn't confirm the new key, so its secret can't be shown. Check your keys for one you don't recognize
				and revoke it before trying again.
			</AlertDescription>
		</Alert>
	);
}

function RevokeApiKeyDialog({
	viewerId,
	apiKey,
	onClose,
}: {
	viewerId: string | undefined;
	apiKey: ApiKey | null;
	onClose: () => void;
}) {
	const revoke = useRevokeApiKey(viewerId);

	return (
		// Escape and outside clicks wait for an in-flight revoke, so its outcome is always shown.
		<AlertDialog open={!!apiKey} onOpenChange={(open) => !open && !revoke.isPending && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Revoke {apiKey?.name ?? "this key"}?</AlertDialogTitle>
					<AlertDialogDescription>
						Anything using the key that starts with <code>{apiKey?.start}…</code> loses access immediately. This
						can't be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={revoke.isPending}>Keep</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						disabled={revoke.isPending}
						onClick={(event) => {
							event.preventDefault();

							if (!apiKey) return;
							revoke.mutate(apiKey.id, {
								onSuccess: () => {
									toast.success("API key revoked");
									onClose();
								},
								onError: (error) => toast.error(error.message),
							});
						}}
					>
						{revoke.isPending && <LoaderIcon className="animate-spin" />}
						Revoke key
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
