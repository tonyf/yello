import { DirectionalError } from "@server/features/chat/directional-store";
import { captureServerUsage } from "@server/infra/server-usage";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { beforeEach, expect, it, vi } from "vitest";
import { trackServerOperation } from "./server-usage";

vi.mock("@server/infra/server-usage", () => ({ captureServerUsage: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

it.each([
	[201, "success"],
	[400, "rejected"],
	[403, "rejected"],
	[429, "rate_limited"],
	[503, "service_error"],
] as const)("counts status %s without copying request data", async (status, outcome) => {
	const app = new Hono().post("/", trackServerOperation("agent_create"), (c) => c.json({ secret: "private" }, status));
	await app.request("/?user=private", { method: "POST" });
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith({
		event: "server_operation_completed",
		operation: "agent_create",
		outcome,
	});
});

it("uses Hono's handled error to distinguish unknown append outcomes", async () => {
	const app = new Hono()
		.onError((error, c) => c.json({ error: error.message }, 503))
		.post("/", trackServerOperation("message_append"), () => {
			throw new DirectionalError("append_requires_inspection", 503);
		});

	await app.request("/", { method: "POST" });
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith({
		event: "server_operation_completed",
		operation: "message_append",
		outcome: "unconfirmed",
	});
});

it("counts handled authorization exceptions and ignores unregistered routes", async () => {
	const app = new Hono().post("/", trackServerOperation("agent_bind"), () => {
		throw new HTTPException(403);
	});

	await app.request("/", { method: "POST" });
	await app.request("/unknown");
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith({
		event: "server_operation_completed",
		operation: "agent_bind",
		outcome: "rejected",
	});
});
