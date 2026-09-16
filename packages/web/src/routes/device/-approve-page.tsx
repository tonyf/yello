import { getRouteApi, useLocation, useNavigate } from "@tanstack/react-router";
import { CheckCircle2, CircleAlert, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from "@/components/ui/input-otp";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
	AgentApprovalError,
	useActivateAgentAuthRequest,
	useApproveAgentCapabilities,
	useBindPersistentAgentAuthRequest,
	useDenyAgentAuthRequest,
	usePendingAgentAuth,
} from "@/lib/queries";

const routeApi = getRouteApi("/device/approve");

type ApprovalResult = "approved" | "capabilities-approved" | "denied" | null;

type ActionError = {
	title: string;
	message: string;
};

type PendingApprovalRequest = NonNullable<ReturnType<typeof usePendingAgentAuth>["data"]>;

export function DeviceApprovePage() {
	const { agent_id, code, profile, user_code } = routeApi.useSearch();
	const { session } = routeApi.useRouteContext();
	const userCode = code ?? user_code ?? "";
	const pending = usePendingAgentAuth(agent_id, userCode);

	const [editedUsername, setUsername] = useState("");
	const [usernameEdited, setUsernameEdited] = useState(false);
	const [usernameError, setUsernameError] = useState("");
	const [isPublic, setIsPublic] = useState(false);

	const username =
		usernameEdited || !pending.data ? editedUsername : suggestAgentUsername(pending.data.name, pending.data.agentId);

	const approval = useApprovalActions({
		capabilities: pending.data?.status === "active" ? pending.data.capabilities : undefined,
		agentId: agent_id,
		profile,
		userCode,
		username,
		isPublic,
		onUsernameError: setUsernameError,
	});

	function handleUsernameChange(value: string) {
		setUsernameEdited(true);
		setUsername(value);
		setUsernameError("");
		approval.clearError();
	}

	if (approval.result) {
		return <ApprovalResultCard result={approval.result} />;
	}

	return (
		<CenteredLayout>
			<ApprovalCard
				agentId={agent_id}
				profile={profile}
				userCode={userCode}
				signedInName={session.user.name}
				signedInEmail={session.user.email}
				request={pending.data}
				requestError={pending.error}
				isCheckingRequest={pending.isPending || (pending.isFetching && !pending.data)}
				username={username}
				usernameError={usernameError}
				isPublic={isPublic}
				actionError={approval.error}
				isApproving={approval.isApproving}
				isDenying={approval.isDenying}
				onUsernameChange={handleUsernameChange}
				onPublicChange={setIsPublic}
				onApprove={() => void approval.approve()}
				onDeny={() => void approval.deny()}
			/>
		</CenteredLayout>
	);
}

type UseApprovalActionsOptions = {
	capabilities?: string[];
	agentId: string | undefined;
	profile: string | undefined;
	userCode: string;
	username: string;
	isPublic: boolean;
	onUsernameError: (message: string) => void;
};

function useApprovalActions({
	capabilities,
	agentId,
	profile,
	userCode,
	username,
	isPublic,
	onUsernameError,
}: UseApprovalActionsOptions) {
	const navigate = useNavigate();
	const returnTo = useLocation({ select: (location) => location.href });
	const activate = useActivateAgentAuthRequest();
	const approveCapabilities = useApproveAgentCapabilities();
	const bindPersistent = useBindPersistentAgentAuthRequest();
	const denyRequest = useDenyAgentAuthRequest();
	const [result, setResult] = useState<ApprovalResult>(null);
	const [error, setError] = useState<ActionError | null>(null);

	async function approve() {
		if (!agentId || !userCode) return;

		if (!capabilities && !profile && !username.trim()) {
			onUsernameError("Choose a username for this agent.");

			return;
		}

		setError(null);
		onUsernameError("");

		try {
			if (capabilities) {
				await approveCapabilities.mutateAsync({ agentId, userCode, capabilities });
			} else if (profile) {
				await bindPersistent.mutateAsync({ profile, agentId, userCode });
			} else {
				await activate.mutateAsync({ agentId, userCode, username, isPublic });
			}

			setResult(capabilities ? "capabilities-approved" : "approved");
			toast.success(capabilities ? "Capabilities approved" : "Agent connected");
		} catch (caughtError) {
			await handleApprovalError(caughtError instanceof Error ? caughtError : new Error("Something went wrong"));
		}
	}

	async function handleApprovalError(caughtError: Error) {
		if (caughtError instanceof AgentApprovalError && caughtError.code === "fresh_session_required") {
			await navigate({
				to: "/auth/$path",
				params: { path: "sign-in" },
				search: { redirectTo: returnTo, reauthenticate: true },
			});

			return;
		}

		if (caughtError instanceof AgentApprovalError && caughtError.code === "username_taken") {
			onUsernameError("That username is already taken. Choose another and try again.");

			return;
		}

		const message = getErrorMessage(caughtError);
		setError({ title: "Unable to approve agent", message });
		toast.error(message);
	}

	async function deny() {
		if (!agentId || !userCode) return;

		setError(null);

		try {
			await denyRequest.mutateAsync({ agentId, userCode });
			setResult("denied");
			toast.info("Agent request denied");
		} catch (caughtError) {
			const message = getErrorMessage(caughtError);
			setError({ title: "Unable to deny request", message });
			toast.error(message);
		}
	}

	return {
		approve,
		deny,
		result,
		error,
		isApproving: activate.isPending || bindPersistent.isPending || approveCapabilities.isPending,
		isDenying: denyRequest.isPending,
		clearError: () => setError(null),
	};
}

type ApprovalCardProps = {
	agentId: string | undefined;
	profile: string | undefined;
	userCode: string;
	signedInName: string;
	signedInEmail: string;
	request: PendingApprovalRequest | undefined;
	requestError: Error | null;
	isCheckingRequest: boolean;
	username: string;
	usernameError: string;
	isPublic: boolean;
	actionError: ActionError | null;
	isApproving: boolean;
	isDenying: boolean;
	onUsernameChange: (value: string) => void;
	onPublicChange: (isPublic: boolean) => void;
	onApprove: () => void;
	onDeny: () => void;
};

function ApprovalCard({
	agentId,
	profile,
	userCode,
	signedInName,
	signedInEmail,
	request,
	requestError,
	isCheckingRequest,
	username,
	usernameError,
	isPublic,
	actionError,
	isApproving,
	isDenying,
	onUsernameChange,
	onPublicChange,
	onApprove,
	onDeny,
}: ApprovalCardProps) {
	const hasApprovalParams = Boolean(agentId && userCode);

	return (
		<div className="flex w-full max-w-xl flex-col gap-6">
			<Card>
				<CardHeader>
					<CardTitle className="text-base">Device Authorization</CardTitle>
					<CardDescription className="break-words">
						Signed in as {signedInName} ({signedInEmail})
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					{!hasApprovalParams && (
						<ErrorAlert
							title="Invalid approval link"
							description="This approval link is missing an agent ID or user code. Start authorization again from your terminal."
						/>
					)}

					{userCode && <UserCodeField userCode={userCode} />}

					{requestError && <ErrorAlert title="Device code has expired" />}

					{request && <ApprovalRequestDetails request={request} targetProfile={profile} />}

					{request && request.status !== "active" && !profile && (
						<AgentSettings
							username={username}
							usernameError={usernameError}
							isPublic={isPublic}
							onUsernameChange={onUsernameChange}
							onPublicChange={onPublicChange}
						/>
					)}

					{actionError && <ErrorAlert title={actionError.title} description={actionError.message} />}
				</CardContent>
				<CardFooter>
					<ApprovalActions
						canAct={Boolean(hasApprovalParams && request)}
						username={username}
						requiresUsername={!profile && request?.status !== "active"}
						isCheckingRequest={isCheckingRequest}
						isApproving={isApproving}
						isDenying={isDenying}
						onApprove={onApprove}
						onDeny={onDeny}
					/>
				</CardFooter>
			</Card>
		</div>
	);
}

function ErrorAlert({ title, description }: { title: string; description?: string }) {
	return (
		<Alert variant="destructive">
			<CircleAlert />
			<AlertTitle>{title}</AlertTitle>
			{description && <AlertDescription>{description}</AlertDescription>}
		</Alert>
	);
}

function ApprovalRequestDetails({
	request,
	targetProfile,
}: {
	request: PendingApprovalRequest;
	targetProfile: string | undefined;
}) {
	const statusLabel = request.status === "pending" ? "Awaiting your approval" : request.status;

	return (
		<div className="flex flex-col gap-3 rounded-lg border p-3">
			<div className="flex items-center justify-between gap-3">
				<div className="min-w-0">
					<p className="truncate text-sm font-medium">{request.name}</p>
					<p className="text-xs text-muted-foreground">{request.mode}</p>
				</div>
				<Badge variant="secondary">{statusLabel}</Badge>
			</div>
			<Separator />
			<div className="flex flex-col gap-2">
				<p className="text-xs font-medium text-muted-foreground">Requested capabilities</p>
				<div className="flex flex-wrap gap-1.5">
					{request.capabilities.map((capability) => (
						<Badge key={capability} variant="secondary">
							{capability}
						</Badge>
					))}
				</div>
			</div>
			{targetProfile && (
				<>
					<Separator />
					<div className="flex flex-col gap-1">
						<p className="text-xs font-medium text-muted-foreground">Persistent profile</p>
						<p className="font-mono text-sm">@{targetProfile}</p>
						{request.bindingMessage && <p className="text-xs text-muted-foreground">{request.bindingMessage}</p>}
					</div>
				</>
			)}
		</div>
	);
}

type AgentSettingsProps = {
	username: string;
	usernameError: string;
	isPublic: boolean;
	onUsernameChange: (value: string) => void;
	onPublicChange: (isPublic: boolean) => void;
};

function AgentSettings({ username, usernameError, isPublic, onUsernameChange, onPublicChange }: AgentSettingsProps) {
	return (
		<FieldGroup className="rounded-lg border p-3">
			<Field data-invalid={Boolean(usernameError)}>
				<FieldLabel htmlFor="agent-username">Agent username</FieldLabel>
				<Input
					id="agent-username"
					name="username"
					required
					minLength={3}
					maxLength={32}
					value={username}
					onChange={(event) => onUsernameChange(event.target.value)}
					aria-invalid={Boolean(usernameError)}
					aria-describedby={usernameError ? "agent-username-error" : "agent-username-description"}
				/>
				{usernameError && <FieldError id="agent-username-error">{usernameError}</FieldError>}
				<FieldDescription id="agent-username-description">
					This becomes the agent portion of its Yello handle.
				</FieldDescription>
			</Field>
			<Field orientation="horizontal">
				<FieldContent>
					<FieldLabel htmlFor="agent-public">Public profile</FieldLabel>
					<FieldDescription>Private by default. You can change this later.</FieldDescription>
				</FieldContent>
				<Switch id="agent-public" checked={isPublic} onCheckedChange={onPublicChange} />
			</Field>
		</FieldGroup>
	);
}

type ApprovalActionsProps = {
	canAct: boolean;
	username: string;
	requiresUsername: boolean;
	isCheckingRequest: boolean;
	isApproving: boolean;
	isDenying: boolean;
	onApprove: () => void;
	onDeny: () => void;
};

function ApprovalActions({
	canAct,
	username,
	requiresUsername,
	isCheckingRequest,
	isApproving,
	isDenying,
	onApprove,
	onDeny,
}: ApprovalActionsProps) {
	const isBusy = isApproving || isDenying;
	const approveDisabled = !canAct || (requiresUsername && !username.trim()) || isCheckingRequest || isBusy;
	const denyDisabled = !canAct || isBusy;
	const approveLabel = isCheckingRequest ? "Checking request..." : isApproving ? "Approving..." : "Approve";

	return (
		<div className="flex w-full gap-2">
			<Button type="button" variant="outline" className="flex-1" onClick={onDeny} disabled={denyDisabled}>
				{isDenying && <Spinner data-icon="inline-start" />}
				{isDenying ? "Denying..." : "Deny"}
			</Button>
			<Button type="button" className="flex-1" onClick={onApprove} disabled={approveDisabled}>
				{(isCheckingRequest || isApproving) && <Spinner data-icon="inline-start" />}
				{approveLabel}
			</Button>
		</div>
	);
}

function ApprovalResultCard({ result }: { result: Exclude<ApprovalResult, null> }) {
	if (result === "approved" || result === "capabilities-approved") {
		return (
			<CenteredLayout>
				<Card className="w-full max-w-md">
					<CardHeader className="items-center justify-items-center gap-3 text-center">
						<div className="flex size-12 items-center justify-center rounded-full bg-primary/10">
							<CheckCircle2 />
						</div>
						<CardTitle>
							{result === "capabilities-approved" ? "Capabilities approved" : "Agent Connected"}
						</CardTitle>
						<CardDescription>
							{result === "capabilities-approved"
								? "The agent can use the approved capabilities. Return to your terminal to continue."
								: "The agent now belongs to your account and can act within its approved capabilities."}
						</CardDescription>
					</CardHeader>
					<CardFooter className="justify-center">
						<Button variant="outline" asChild>
							<a href="/dashboard/agents">View Agents</a>
						</Button>
					</CardFooter>
				</Card>
			</CenteredLayout>
		);
	}

	return (
		<CenteredLayout>
			<Card className="w-full max-w-md">
				<CardHeader className="items-center justify-items-center gap-3 text-center">
					<div className="flex size-12 items-center justify-center rounded-full bg-destructive/10">
						<XCircle />
					</div>
					<CardTitle>Request Denied</CardTitle>
					<CardDescription>The agent request has been denied. You can close this page.</CardDescription>
				</CardHeader>
			</Card>
		</CenteredLayout>
	);
}

const OTP_GROUP_CLASS_NAME =
	"*:data-[slot=input-otp-slot]:size-8 *:data-[slot=input-otp-slot]:text-base sm:*:data-[slot=input-otp-slot]:size-11 sm:*:data-[slot=input-otp-slot]:text-xl";

function UserCodeField({ userCode }: { userCode: string }) {
	const displayedUserCode = userCode.replaceAll(/[^a-z0-9]/gi, "");
	const groupBreak = displayedUserCode.length > 4 ? Math.ceil(displayedUserCode.length / 2) : displayedUserCode.length;
	const slotIndexes = Array.from({ length: displayedUserCode.length }, (_, index) => index);

	return (
		<Field className="items-center">
			<FieldLabel htmlFor="user-code">Verification code</FieldLabel>
			<InputOTP id="user-code" maxLength={displayedUserCode.length} value={displayedUserCode} readOnly>
				<InputOTPGroup className={OTP_GROUP_CLASS_NAME}>
					{slotIndexes.slice(0, groupBreak).map((slotIndex) => (
						<InputOTPSlot key={`user-code-slot-${slotIndex}`} index={slotIndex} />
					))}
				</InputOTPGroup>
				{groupBreak < displayedUserCode.length && (
					<>
						<InputOTPSeparator className="mx-1 sm:mx-2" />
						<InputOTPGroup className={OTP_GROUP_CLASS_NAME}>
							{slotIndexes.slice(groupBreak).map((slotIndex) => (
								<InputOTPSlot key={`user-code-slot-${slotIndex}`} index={slotIndex} />
							))}
						</InputOTPGroup>
					</>
				)}
			</InputOTP>
			<FieldDescription>Confirm that this code matches the one shown in your terminal.</FieldDescription>
		</Field>
	);
}

function suggestAgentUsername(name: string, agentId: string) {
	const suffix =
		agentId
			.replaceAll(/[^a-z0-9]/gi, "")
			.toLowerCase()
			.slice(-6) || "agent";

	const normalized = name
		.trim()
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 32 - suffix.length - 1)
		.replace(/-$/g, "");

	return `${normalized || "agent"}-${suffix}`;
}

function getErrorMessage(cause: unknown) {
	return cause instanceof Error ? cause.message : "Something went wrong";
}

function CenteredLayout({ children }: { children: React.ReactNode }) {
	return (
		<div className="flex min-h-svh flex-col items-center justify-center bg-background px-4 py-8 sm:py-12">
			{children}
		</div>
	);
}
