import { z } from "zod";
import { Thread } from "./codex-protocol";

// Desktop IPC is length-prefixed JSON, not the app-server WebSocket protocol.
// These method versions were verified against ChatGPT Desktop 26.908.70816.
export const DESKTOP_STREAM_VERSION = 11;

export const DESKTOP_MAX_FRAME_BYTES = 256 * 1024 * 1024;

export const DESKTOP_REQUEST_VERSIONS = {
	initialize: 0,
	"thread-owner-discovery": 1,
	// Supplying an envelope hostId increments follower request versions by one.
	"thread-follower-start-turn": 3,
	"thread-follower-steer-turn": 2,
} as const;

export type DesktopMethod = keyof typeof DESKTOP_REQUEST_VERSIONS;

export type DesktopOutgoing =
	| {
			type: "request";
			requestId: string;
			sourceClientId: string;
			method: DesktopMethod;
			version: number;
			params: z.infer<ReturnType<typeof z.json>>;
			targetClientId?: string;
			hostId?: string;
			timeoutMs: number;
	  }
	| {
			type: "broadcast";
			method: "thread-stream-following-changed";
			version: 1;
			sourceClientId: string;
			targetClientIds: string[];
			params: { conversationId: string; hostId: "local"; following: boolean };
	  }
	| { type: "client-discovery-response"; requestId: string; response: { canHandle: false } };

export const DesktopMessage = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("response"),
		requestId: z.string(),
		resultType: z.enum(["success", "error"]),
		method: z.string().optional(),
		handledByClientId: z.string().optional(),
		result: z.unknown().optional(),
		error: z.string().optional(),
	}),
	z.object({
		type: z.literal("broadcast"),
		method: z.string(),
		sourceClientId: z.string(),
		targetClientIds: z.array(z.string()).optional(),
		version: z.number().int().optional(),
		params: z.unknown(),
	}),
	z.object({ type: z.literal("client-discovery-request"), requestId: z.string() }),
]);

export type DesktopBroadcast = Extract<z.infer<typeof DesktopMessage>, { type: "broadcast" }>;

export type DesktopResponse = Extract<z.infer<typeof DesktopMessage>, { type: "response" }>;

export const DesktopOwner = z.object({ supportsUntrustedAppInput: z.literal(true) });

export const DesktopInitialized = z.object({ clientId: z.string().min(1) });

export const DesktopStarted = z.object({ result: z.object({ turn: z.object({ id: z.string().min(1) }) }) });

export const DesktopSteered = z.object({ result: z.object({ turnId: z.string().min(1) }) });

// Retain only delivery and profile fields. A conversation's history may be very large.
export const DesktopState = z.object({
	id: z.string().min(1),
	title: z.string().nullable().optional(),
	hostId: z.string().min(1),
	// New top-level tasks omit the parent; reloaded tasks may send null.
	parentThreadId: Thread.shape.parentThreadId,
	source: Thread.shape.source,
	threadSource: Thread.shape.source,
	canAcceptDirectInput: z.boolean().nullable().optional(),
	threadRuntimeStatus: Thread.shape.status,
	cwd: z.string().nullable(),
	unconfirmedTurnSubmissions: z.array(z.json()).optional(),
});

export const DesktopChange = z.object({
	conversationId: z.string(),
	hostId: z.string(),
	change: z.discriminatedUnion("type", [
		z.object({
			type: z.literal("snapshot"),
			revision: z.number().int().nonnegative(),
			conversationState: DesktopState,
		}),
		z.object({
			type: z.literal("patches"),
			baseRevision: z.number().int().nonnegative(),
			revision: z.number().int().nonnegative(),
			patches: z.array(
				z.object({
					op: z.enum(["add", "replace", "remove"]),
					path: z.array(z.union([z.string(), z.number().int().nonnegative()])),
					value: z.unknown().optional(),
				}),
			),
		}),
	]),
});

export const DesktopTask = z.object({ conversationId: z.string(), hostId: z.string() });

export const DesktopClientStatus = z.object({ clientId: z.string(), status: z.enum(["connected", "disconnected"]) });
