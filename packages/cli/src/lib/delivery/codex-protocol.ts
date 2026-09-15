import { z } from "zod";

export const SOURCE_KINDS = [
	"cli",
	"vscode",
	"exec",
	"appServer",
	"subAgent",
	"subAgentReview",
	"subAgentCompact",
	"subAgentThreadSpawn",
	"subAgentOther",
	"unknown",
] as const;

export const SUBAGENT_SOURCES = [
	"subAgent",
	"subAgentReview",
	"subAgentCompact",
	"subAgentThreadSpawn",
	"subAgentOther",
] as const;

export const SUBAGENT_REFUSAL = "direct app-server input is not allowed for multi-agent v2 sub-agents";

export const Thread = z.object({
	id: z.string().min(1),
	name: z.string().nullable().optional(),
	status: z
		.object({ type: z.string(), activeFlags: z.array(z.string()).optional() })
		.refine(({ type, activeFlags }) => type !== "active" || activeFlags !== undefined, {
			message: "Active thread status requires activeFlags.",
		}),
	parentThreadId: z.string().nullable().optional(),
	canAcceptDirectInput: z.boolean().nullable().optional(),
	source: z.union([z.string(), z.object({ subAgent: z.unknown() }).passthrough()]).optional(),
});

export const RpcError = z.object({ code: z.number().int(), message: z.string(), data: z.unknown().optional() });

export const RpcMessage = z.object({
	id: z.union([z.number().int(), z.string()]).optional(),
	method: z.string().optional(),
	params: z.unknown().optional(),
	result: z.unknown().optional(),
	error: RpcError.optional(),
});

export const Notification = z.discriminatedUnion("method", [
	z.object({
		method: z.literal("thread/name/updated"),
		params: z.object({ threadId: z.string(), threadName: z.string().nullable().optional() }),
	}),
	z.object({ method: z.literal("thread/archived"), params: z.object({ threadId: z.string() }) }),
	z.object({ method: z.literal("thread/closed"), params: z.object({ threadId: z.string() }) }),
	z.object({
		method: z.literal("thread/status/changed"),
		params: z.object({ threadId: z.string(), status: Thread.shape.status }),
	}),
]);

export const Results = {
	initialize: z.object({ userAgent: z.string() }),
	"thread/list": z.object({ data: z.array(Thread), nextCursor: z.string().nullable() }),
	"thread/read": z.object({ thread: Thread }),
	"turn/start": z.object({ turn: z.object({ id: z.string().min(1), status: z.string() }) }),
};

export const Requests = {
	initialize: z.object({
		clientInfo: z.object({ name: z.literal("yello"), title: z.literal("Yello"), version: z.string() }),
		capabilities: z.object({ experimentalApi: z.literal(true) }),
	}),
	initialized: z.object({ method: z.literal("initialized") }),
	"thread/list": z.object({
		archived: z.literal(false),
		sourceKinds: z.array(z.enum(SOURCE_KINDS)),
		limit: z.number().int(),
		cursor: z.string().nullable(),
	}),
	"thread/read": z.object({ threadId: z.string(), includeTurns: z.literal(false) }),
	"turn/start": z.object({
		threadId: z.string(),
		input: z.array(z.never()),
		toolOutput: z.object({ name: z.literal("yello_events"), namespace: z.literal("yello"), output: z.string() }),
	}),
};

export type Method = keyof typeof Results;

export type Params<M extends Method> = z.input<(typeof Requests)[M]>;

export type Result<M extends Method> = z.infer<(typeof Results)[M]>;

export type Notify = (notification: z.infer<typeof Notification>) => void;
