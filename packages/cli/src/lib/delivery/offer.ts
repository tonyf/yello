import type { DeliveryFailure } from "./errors";

export type PresentedMessage = { at: string; content: string };

export type NativePresentation =
	| ({ content: string; receiverId: string; batchId: string } & (
			| {
					kind: "message";
					chatId: string;
					/** The context-bound receipt handle the agent acknowledges with. */
					receipt: string;
					peerId: string;
					messages: PresentedMessage[];
					/** The exact CLI acknowledgment for this batch, including its environment and identity. */
					ack: string;
			  }
			| {
					kind: "event";
					/** The context-bound receipt handle the agent acknowledges with. */
					receipt: string;
					/** One line per event; `payload` is the event's JSON. */
					events: {
						at: string;
						type: string;
						key: string;
						subscriptionId: string;
						/** The subscription's instruction this event matched, if it has one. */
						instruction: string | null;
						payload: string;
					}[];
					/** The exact CLI acknowledgment for this batch. */
					ack: string;
			  }
			| { kind: "probe"; connectionGeneration: string }
	  ))
	| { kind: "notice"; content: string; noticeId: string; contextKey: string; chatId?: string };

export type PresentationResult =
	| { kind: "success"; turnId?: string }
	| { kind: "uncertain" }
	| { kind: "rejected"; failure?: DeliveryFailure };

export type NativeCallOptions = {
	signal?: AbortSignal;
	deadline?: number;
	/** Revalidate authority after preparation, immediately before writing native input. */
	beforeWrite?: () => Promise<void>;
};

export interface NativeAdapter {
	readonly via: "codex" | "claude" | "pi";
	ready(maxAgeMs?: number, options?: NativeCallOptions): Promise<boolean>;
	/** Advisory invalidation; callers still validate readiness and authority before native writes. */
	onReadinessChange?(changed: () => void): () => void;
	submit(presentation: NativePresentation, options?: NativeCallOptions): Promise<PresentationResult>;
	close(): Promise<void>;
}
