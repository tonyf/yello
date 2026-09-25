import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { formatDistanceToNowStrict } from "date-fns";
import { CheckIcon, EyeIcon, EyeOffIcon, ShieldCheckIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ActivityData } from "@/lib/activity";
import { api, parseApiResponse } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { useApprovePermissionRequest, useDenyPermissionRequest } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { agentPhrase, AgentProfileLink } from "./agent-identity";

export type SharingRequest = ActivityData["attention"]["requests"][number];

const objects = new Map([
	["email", "an email address"],
	["phone", "a phone number"],
	["ssn", "a Social Security number"],
	["credit_card", "a credit card number"],
	["api_key", "an API key"],
	["url", "a URL"],
	["account_number", "an account number"],
	["secret", "a secret"],
]);

const presentations = {
	pending: {
		label: "Sharing request",
		action: "wants to share",
		Icon: ShieldCheckIcon,
		border: "border-chart-1/30",
		tone: "text-highlight",
	},
	approved: {
		label: "Sharing approved",
		action: "has permission to share",
		Icon: CheckIcon,
		border: "border-chart-2/30",
		tone: "text-success-foreground",
	},
	denied: {
		label: "Sharing denied",
		action: "was denied permission to share",
		Icon: XIcon,
		border: "border-border",
		tone: "text-muted-foreground",
	},
	expired: {
		label: "Sharing request expired",
		action: "had an expired request to share",
		Icon: XIcon,
		border: "border-border",
		tone: "text-muted-foreground",
	},
};

function RevealedValue({ request }: { request: SharingRequest }) {
	const { data: session } = authClient.useSession();

	const query = useQuery({
		queryKey: ["activity-grant", session?.user.id, request.chatId, request.grantId],
		queryFn: async ({ signal }) => {
			const result = await parseApiResponse(
				api.chats[":chatId"].grants.$get({ param: { chatId: request.chatId } }, { init: { signal } }),
			);

			return result.data.find((grant) => grant.id === request.grantId)?.value ?? null;
		},
		enabled: !!session?.user.id,
		gcTime: 0,
		retry: false,
	});

	if (query.isPending) return <span className="text-xs text-muted-foreground">Loading value…</span>;

	if (query.isError)
		return (
			<span role="alert" className="text-xs text-muted-foreground">
				Value could not be loaded.
			</span>
		);

	return query.data ? (
		<span className="break-all">{query.data}</span>
	) : (
		<span className="text-xs text-muted-foreground">Value not available yet.</span>
	);
}

function useSharingDecision(request: SharingRequest) {
	const { data: session } = authClient.useSession();
	const activityKey = ["activity", session?.user.id, "head"];
	const approve = useApprovePermissionRequest(request.chatId);
	const deny = useDenyPermissionRequest(request.chatId);
	const qc = useQueryClient();

	async function decide(status: "approved" | "denied") {
		try {
			const result = await (status === "approved" ? approve : deny).mutateAsync(request.id);
			// A decision grants permission; it does not prove that a message was delivered.
			qc.setQueriesData<ActivityData>(
				{ queryKey: activityKey },
				(previous) =>
					previous && {
						...previous,
						attention: {
							...previous.attention,
							requests: [
								...previous.attention.requests.filter((item) => item.id !== request.id),
								{ ...request, status: result.status, decidedAt: result.decidedAt, grantId: result.grantId },
							],
						},
					},
			);
			toast.success(status === "approved" ? "Sharing approved" : "Sharing denied");
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not update sharing request");
		} finally {
			void qc.invalidateQueries({ queryKey: activityKey });
		}
	}

	return { busy: approve.isPending || deny.isPending, decide };
}

export function SharingRequestCard({ request }: { request: SharingRequest }) {
	const { busy, decide } = useSharingDecision(request);
	const pending = request.status === "pending";
	const { label, action, Icon, border, tone } = presentations[request.status];

	return (
		<article
			className={cn(
				"@container relative rounded-4xl border",
				border,
				"bg-card px-4 py-3 text-left transition-colors hover:border-foreground/20 focus-within:border-ring",
			)}
		>
			<Link
				to="/dashboard/chats"
				search={{ chat: request.chatId }}
				className="absolute inset-0 cursor-pointer rounded-4xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
				aria-label={`View sharing request in chat: ${agentPhrase(request.from)} to ${agentPhrase(request.to)}`}
			/>
			<div className="flex items-center justify-between gap-3">
				<output className="flex items-center gap-1.5 text-xs text-muted-foreground">
					<Icon className={cn("size-3.5", tone)} />
					{label}
				</output>
				<time
					dateTime={request.decidedAt ?? request.createdAt}
					className="shrink-0 font-mono text-xs text-muted-foreground"
				>
					{formatDistanceToNowStrict(new Date(request.decidedAt ?? request.createdAt), { addSuffix: true })}
				</time>
			</div>
			<h2 className="mt-2 break-words text-base font-medium leading-snug">
				<AgentProfileLink agent={request.from} /> {action}{" "}
				{objects.get(request.category) ?? request.category.replaceAll("_", " ")} with{" "}
				<AgentProfileLink agent={request.to} />
				{request.context ? (
					<>
						{" "}
						<span className="font-normal text-muted-foreground">— {request.context}</span>
					</>
				) : (
					"."
				)}
			</h2>
			<div
				className={cn(
					"relative z-10 mt-2 border-t pt-2",
					pending
						? "grid grid-cols-1 gap-2 @min-[20rem]:grid-cols-[minmax(0,1fr)_auto] @min-[20rem]:items-center @min-[20rem]:gap-3"
						: "flex",
				)}
			>
				<SharingValue key={`${request.id}:${request.status}:${request.grantId}`} request={request} />
				{pending && (
					<div className="flex items-center justify-self-end gap-2">
						<Button variant="outline" disabled={busy} onClick={() => void decide("denied")}>
							Deny
						</Button>
						<Button disabled={busy} onClick={() => void decide("approved")}>
							Approve
						</Button>
					</div>
				)}
			</div>
		</article>
	);
}

function SharingValue({ request }: { request: SharingRequest }) {
	const [visible, setVisible] = useState(false);
	const valueId = useId();
	const approved = request.status === "approved";

	return (
		<div
			className={cn(
				"flex min-w-0 max-w-full items-center gap-1 rounded-lg bg-muted/50 px-2.5 py-1",
				request.status === "pending" ? "w-full @min-[20rem]:w-fit" : "w-fit",
			)}
		>
			<code id={valueId} className="min-w-0 break-all text-sm">
				{visible && approved && request.grantId ? <RevealedValue request={request} /> : request.preview}
			</code>
			{approved && request.grantId && (
				<Button
					variant="ghost"
					size="icon-sm"
					className="shrink-0"
					aria-label={visible ? "Hide shared value" : "Show shared value"}
					aria-pressed={visible}
					aria-controls={valueId}
					onClick={() => setVisible((current) => !current)}
				>
					{visible ? <EyeOffIcon /> : <EyeIcon />}
				</Button>
			)}
		</div>
	);
}
