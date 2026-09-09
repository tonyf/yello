import { expect, test } from "bun:test";
import { Notification, Requests, Results, RpcError, SOURCE_KINDS, Thread } from "./codex-protocol";

const thread = {
	id: "task",
	status: { type: "active", activeFlags: ["waitingOnApproval"] },
	source: "cli",
	canAcceptDirectInput: true,
	parentThreadId: null,
};
test("checked app-server fixtures cover initialization, attach, read and turn results", () => {
	expect(Results.initialize.parse({ userAgent: "codex-app-server/0.153.4" })).toEqual({
		userAgent: "codex-app-server/0.153.4",
	});
	expect(Requests.initialized.parse({ method: "initialized" })).toEqual({ method: "initialized" });
	expect(Results["thread/list"].parse({ data: [thread], nextCursor: "next" }).data).toEqual([thread]);
	expect(Results["thread/read"].parse({ thread }).thread).toEqual(thread);
	expect(Results["thread/read"].parse({ thread: { ...thread, status: { type: "notLoaded" } } }).thread.status).toEqual(
		{
			type: "notLoaded",
		},
	);
	expect(Results["turn/start"].parse({ turn: { id: "turn", status: "inProgress" } }).turn.id).toBe("turn");
	expect(RpcError.parse({ code: -32001, message: "overloaded" }).code).toBe(-32001);
});

test("schemas reject malformed results and retain optional empirical destination fields", () => {
	expect(Results.initialize.safeParse({}).success).toBe(false);
	expect(Results["thread/list"].safeParse({ data: [], nextCursor: 3 }).success).toBe(false);
	expect(Results["thread/read"].safeParse({ thread: { id: "task", status: "idle" } }).success).toBe(false);
	expect(Results["turn/start"].safeParse({ turn: { status: "inProgress" } }).success).toBe(false);
	expect(RpcError.safeParse({ code: "-32001", message: "overloaded" }).success).toBe(false);
	expect(
		Thread.parse({ ...thread, source: { subAgent: { thread_spawn: { parent_thread_id: "parent" } } } }).source,
	).toEqual({ subAgent: { thread_spawn: { parent_thread_id: "parent" } } });
	expect(SOURCE_KINDS).toEqual([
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
	]);
});

test.each([
	"thread/archived",
	"thread/closed",
] as const)("checked notification %s requires thread attribution", (method) => {
	expect(Notification.parse({ method, params: { threadId: "task" } }).params.threadId).toBe("task");
	expect(Notification.safeParse({ method, params: {} }).success).toBe(false);
});
