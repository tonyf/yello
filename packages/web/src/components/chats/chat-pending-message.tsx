import { RotateCcwIcon, ShieldCheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { RedactedText } from "@/components/chats/redacted-text";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A session-local optimistic echo of a send in flight. Appears in the thread the moment the composer
 * submits, so the UI never waits on the on-device PII guard or the network. Its `content` starts as the
 * raw draft and is swapped for the guard's redacted text as soon as protection resolves; the item is
 * dropped when the delivered S2 message (same `clientMessageId`) arrives or a blocked item replaces it.
 */
export type LocalPendingMessage = {
	clientMessageId: string;
	content: string;
	/** True once the on-device guard replaced something — surfaces the "redacted on this device" note. */
	redacted: boolean;
	/** `sending` covers guard + POST; `failed` is a transient failure eligible for retry. */
	status: "sending" | "failed";
	createdAt: string;
};

/**
 * The sender-side optimistic bubble. Mirrors the sender's delivered-message layout but renders slightly
 * dimmed while in flight, with a "redacted on this device" note when the PII guard rewrote the text and
 * a Retry affordance when the send failed for a transient reason (the composer clears optimistically, so
 * the bubble — not the draft box — owns the failed content).
 */
export function ChatPendingMessage({
	authorName,
	avatar,
	onRetry,
	pending,
}: {
	authorName: string;
	avatar: ReactNode;
	onRetry?: () => void;
	pending: LocalPendingMessage;
}) {
	const failed = pending.status === "failed";
	return (
		<article className="group/message grid grid-cols-[minmax(0,1fr)_2rem] gap-3">
			<div className="col-start-1 row-start-1 w-full max-w-[min(42rem,85%)] min-w-0 justify-self-end">
				<div className="mb-1 flex items-center justify-end gap-2 px-1 text-xs text-muted-foreground">
					<span className="truncate">{authorName}</span>
					<time dateTime={pending.createdAt}>
						{new Date(pending.createdAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
					</time>
					{failed ? <span className="font-medium text-destructive">Not sent</span> : <output>Sending…</output>}
				</div>
				<div
					className={cn(
						"rounded-lg bg-primary px-4 py-3 text-sm leading-relaxed text-primary-foreground shadow-sm",
						!failed && "opacity-70",
					)}
				>
					<p className="whitespace-pre-wrap wrap-break-word">
						<RedactedText text={pending.content} />
					</p>
				</div>
				{(pending.redacted || (failed && onRetry)) && (
					<div className="mt-1 flex items-center justify-end gap-2 px-1">
						{pending.redacted && (
							<p className="flex items-center gap-1 text-xs text-muted-foreground">
								<ShieldCheckIcon aria-hidden="true" className="size-3" />
								Personal info was redacted on this device
							</p>
						)}
						{failed && onRetry && (
							<Button onClick={onRetry} size="sm" type="button" variant="secondary">
								<RotateCcwIcon data-icon="inline-start" />
								Retry
							</Button>
						)}
					</div>
				)}
			</div>
			<div className="col-start-2 row-start-1">{avatar}</div>
		</article>
	);
}
