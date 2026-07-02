import { RotateCcwIcon, ShieldXIcon } from "lucide-react";
import type {
	ChatMessageRejection,
	ChatMessageRejectionReason,
	ChatPermissionRequest,
	PiiCategory,
} from "@/components/agents/types";
import type { LocalPendingMessage } from "@/components/chats/chat-pending-message";
import { CATEGORY_LABELS } from "@/components/chats/chat-permissions";
import { RedactedText } from "@/components/chats/redacted-text";
import { Button } from "@/components/ui/button";
import type { ChatSendError } from "@/lib/queries";
import type { VerifiedChatMessage } from "@/lib/s2-chat";

/** A permission request captured on the send that was blocked, kept so a local item can show live status. */
export type LocalBlockedRequest = {
	id: string;
	category: PiiCategory;
	preview: string;
};

/**
 * A session-local blocked send. Created the moment a `POST /messages` is rejected, carrying the sender's
 * raw draft `content` so it can be re-sent verbatim. Survives only until reload; durable equivalents come
 * from `useChatRejections` (whose content is PII-redacted).
 */
export type LocalBlockedMessage = {
	localId: string;
	clientMessageId: string;
	content: string;
	reason: ChatMessageRejectionReason;
	categories: PiiCategory[];
	requests?: LocalBlockedRequest[];
	detail?: string;
	createdAt: string;
};

/** The rejection data a session-local blocked item needs, minus its bookkeeping fields. */
export type ClassifiedRejection = {
	reason: ChatMessageRejectionReason;
	categories: PiiCategory[];
	requests?: LocalBlockedRequest[];
	detail?: string;
};

/**
 * Map a send rejection into the data a session-local blocked item needs, or null when the failure is
 * transient (network, 503, or any non-structured error) and should stay toast-only with no blocked item.
 */
export function classifyRejection(err: ChatSendError): ClassifiedRejection | null {
	const { status, body } = err;
	if (status === 403) {
		if (body.error === "permission_required") {
			const requests: LocalBlockedRequest[] = (body.requests ?? []).map((r) => ({
				id: r.id,
				category: r.category,
				preview: r.preview,
			}));
			return { reason: "permission_required", categories: requests.map((r) => r.category), requests };
		}
		if (body.error === "permission_denied") {
			return { reason: "permission_denied", categories: body.categories ?? [] };
		}
		// Authorization failures are not policy rejections — leave them toast-only.
		if (body.error.startsWith("Agent runtime requires") || body.error.startsWith("Only chat participants")) {
			return null;
		}
		// Any other 403 with a reason string is a natural-language conversation-policy rejection.
		return { reason: "policy_rejected", categories: [], detail: body.error };
	}
	if (status === 400 && body.error === "Message content is empty after sanitization") {
		return { reason: "empty_after_sanitization", categories: [] };
	}
	return null;
}

/** A unified thread entry: a delivered S2 message, a durable rejection, a session-local blocked send,
 * or a session-local optimistic send still in flight. */
export type ThreadItem =
	| { kind: "message"; key: string; timestamp: number; message: VerifiedChatMessage }
	| { kind: "rejection"; key: string; timestamp: number; rejection: ChatMessageRejection }
	| { kind: "blocked"; key: string; timestamp: number; blocked: LocalBlockedMessage }
	| { kind: "pending"; key: string; timestamp: number; pending: LocalPendingMessage };

/**
 * Union of the delivered stream, durable rejections, session-local blocked sends, and optimistic pending
 * sends, sorted by time. Dedupe rules, in precedence order for a shared `clientMessageId`:
 * - delivered message wins over everything (a delivered send's `message.id` IS its clientMessageId);
 * - a local blocked item beats its durable rejection twin (it holds the raw draft text);
 * - a pending item is dropped once a delivered, blocked, or rejection item covers the same send — the
 *   caller also prunes its pending state, but merging defensively here keeps races flicker-free.
 * Sort is stable, so delivered messages keep their S2 (seqNum) order among equal timestamps while local
 * items interleave by `createdAt`.
 */
export function mergeThreadItems(
	messages: VerifiedChatMessage[],
	rejections: ChatMessageRejection[],
	localBlocked: LocalBlockedMessage[],
	localPending: LocalPendingMessage[] = [],
): ThreadItem[] {
	const localClientIds = new Set(localBlocked.map((b) => b.clientMessageId).filter(Boolean));
	const settledClientIds = new Set<string>(localClientIds);
	const items: ThreadItem[] = [];
	for (const message of messages) {
		items.push({ kind: "message", key: message.id, timestamp: message.timestamp, message });
		settledClientIds.add(message.id);
	}
	for (const rejection of rejections) {
		if (rejection.clientMessageId) settledClientIds.add(rejection.clientMessageId);
		if (rejection.clientMessageId && localClientIds.has(rejection.clientMessageId)) continue;
		items.push({ kind: "rejection", key: rejection.id, timestamp: Date.parse(rejection.createdAt), rejection });
	}
	for (const blocked of localBlocked) {
		items.push({ kind: "blocked", key: blocked.localId, timestamp: Date.parse(blocked.createdAt), blocked });
	}
	for (const pending of localPending) {
		if (settledClientIds.has(pending.clientMessageId)) continue;
		items.push({
			kind: "pending",
			key: `pending-${pending.clientMessageId}`,
			timestamp: Date.parse(pending.createdAt),
			pending,
		});
	}
	return items.sort((a, b) => a.timestamp - b.timestamp);
}

/** Presentational shape shared by durable and session-local blocked items. */
export type BlockedView = {
	content: string;
	reason: ChatMessageRejectionReason;
	categories: PiiCategory[];
	createdAt: string;
	/** Ids into the permission requests from `useChatPermissions`, for live approval status. */
	requestIds: string[];
	/** Masked previews of the requested values, when the item is session-local. */
	previews: string[];
	detail: string | null;
	/** True for a session-local item that still carries the raw draft (resend-eligible). */
	isLocal: boolean;
};

export function toBlockedView(item: LocalBlockedMessage | ChatMessageRejection): BlockedView {
	if ("localId" in item) {
		return {
			content: item.content,
			reason: item.reason,
			categories: item.categories,
			createdAt: item.createdAt,
			requestIds: (item.requests ?? []).map((r) => r.id),
			previews: (item.requests ?? []).map((r) => r.preview),
			detail: item.detail ?? null,
			isLocal: true,
		};
	}
	return {
		content: item.redactedContent,
		reason: item.reason,
		categories: item.categories,
		createdAt: item.createdAt,
		requestIds: item.permissionRequestIds,
		previews: [],
		detail: item.detail,
		isLocal: false,
	};
}

function categoryNames(categories: PiiCategory[]): string {
	if (categories.length === 0) return "sensitive data";
	return categories.map((c) => CATEGORY_LABELS[c]).join(", ");
}

type ApprovalStatus = "pending" | "approved" | "denied" | "unknown";

function approvalStatus(requestIds: string[], requests: ChatPermissionRequest[]): ApprovalStatus {
	const matched = requests.filter((r) => requestIds.includes(r.id));
	if (matched.length === 0) return "unknown";
	if (matched.some((r) => r.status === "pending")) return "pending";
	if (matched.some((r) => r.status === "approved")) return "approved";
	return "denied";
}

/**
 * A sender-only "Blocked — not delivered" thread item. Rendered right-aligned like the sender's own
 * bubbles but with a dashed danger-tinted surface so it can never be mistaken for a delivered message.
 * The recipient never receives these — the server keeps rejected sends out of the shared stream.
 */
export function ChatBlockedMessage({
	view,
	requests,
	onReview,
	onResend,
}: {
	view: BlockedView;
	requests: ChatPermissionRequest[];
	onReview?: () => void;
	onResend?: () => void;
}) {
	const status = view.reason === "permission_required" ? approvalStatus(view.requestIds, requests) : "unknown";
	const canResend = view.isLocal && view.reason === "permission_required" && !!onResend;

	return (
		<article className="group/message grid grid-cols-[minmax(0,1fr)_2rem] gap-3">
			<div className="col-start-1 row-start-1 w-full max-w-[min(42rem,85%)] min-w-0 justify-self-end">
				<div className="mb-1 flex items-center justify-end gap-2 px-1 text-xs text-muted-foreground">
					<span className="truncate font-medium text-destructive">Blocked — not delivered</span>
					<time dateTime={view.createdAt}>
						{new Date(view.createdAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
					</time>
				</div>
				<div className="rounded-lg border border-dashed border-destructive/50 bg-destructive/5 px-4 py-3 text-sm leading-relaxed text-foreground">
					<div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-destructive">
						<ShieldXIcon className="size-3.5" aria-hidden="true" />
						Not delivered
					</div>
					<p className="whitespace-pre-wrap wrap-break-word">
						<RedactedText text={view.content} />
					</p>
					<ReasonLine detail={view} status={status} />
					{(canResend || (view.reason === "permission_required" && status !== "denied" && onReview)) && (
						<div className="mt-2 flex flex-wrap justify-end gap-2">
							{view.reason === "permission_required" && status !== "denied" && onReview && (
								<Button onClick={onReview} size="sm" type="button" variant="outline">
									Review
								</Button>
							)}
							{canResend && (
								<Button onClick={onResend} size="sm" type="button" variant="secondary">
									<RotateCcwIcon data-icon="inline-start" />
									Resend
								</Button>
							)}
						</div>
					)}
				</div>
			</div>
			<div aria-hidden="true" className="col-start-2 row-start-1" />
		</article>
	);
}

function ReasonLine({ detail, status }: { detail: BlockedView; status: ApprovalStatus }) {
	const base = "mt-2 text-xs text-muted-foreground";
	switch (detail.reason) {
		case "permission_denied":
			return <p className={base}>Contains {categoryNames(detail.categories)} your sharing policy doesn't allow.</p>;
		case "permission_required": {
			const names = detail.previews.length > 0 ? detail.previews.join(", ") : categoryNames(detail.categories);
			return (
				<p className={base}>
					Needs approval to share {names}.{status === "pending" && " Waiting for approval."}
					{status === "approved" && " Approved — resend to deliver."}
					{status === "denied" && " Approval denied."}
				</p>
			);
		}
		case "policy_rejected":
			return <p className={base}>Blocked by conversation policy{detail.detail ? `: ${detail.detail}` : "."}</p>;
		case "empty_after_sanitization":
			return <p className={base}>Nothing was left to send after redaction.</p>;
		default:
			return null;
	}
}
