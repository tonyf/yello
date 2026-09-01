import { useCallback, useRef } from "react";
import type { ChatStreamStatus } from "@/lib/chat-stream";

/**
 * Transform/opacity only (never height/margin/padding — layout animation fights the message
 * scroller's positioning): a subtle rise from the live edge. `duration-300` and `ease-out`
 * feed the `animate-in` shorthand via `--tw-duration` / `--tw-ease`; reduced motion disables
 * the animation entirely.
 */
const ENTRANCE_CLASS = "animate-in fade-in-0 slide-in-from-bottom-2 duration-300 ease-out motion-reduce:animate-none";

/**
 * Entrance styling for messages that arrive over the live follow (never for backfilled or
 * prepended history). Returns a class-name resolver for a row's sequence number.
 *
 * On the first render where the stream has left "backfilling", the highest seqNum known at
 * that moment latches as the threshold; only rows above it ever animate. Backfilled rows and
 * prepended older pages sit at or below the threshold, so they render without animation.
 * The latch is an idempotent render-phase ref write (safe under StrictMode's double render)
 * and never moves afterwards — deliveries after a reconnect animate, which is acceptable.
 * A terminal error also latches; the stream delivers nothing after it, so no row qualifies.
 * The thread remounts per chat (`key={chat.id}`), resetting the latch.
 */
export function useLiveMessageEntrance(
	status: ChatStreamStatus,
	latestSeqNum: number | null,
): (seqNum: number) => string | undefined {
	const thresholdRef = useRef<number | null>(null);
	if (thresholdRef.current === null && status !== "backfilling") {
		thresholdRef.current = latestSeqNum ?? -1;
	}
	const threshold = thresholdRef.current;

	return useCallback(
		(seqNum: number) => (threshold !== null && seqNum > threshold ? ENTRANCE_CLASS : undefined),
		[threshold],
	);
}
