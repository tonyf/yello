import { DirectionalError } from "@server/features/chat/directional-store";
import { captureServerUsage } from "@server/infra/server-usage";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { beforeEach, expect, it, vi } from "vitest";
import { trackServerOperation } from "./server-usage";

vi.mock("@server/infra/server-usage", () => ({ captureServerUsage: vi.fn() }));

const userId = "10000000-0000-4000-8000-000000000001";

const agentId = "20000000-0000-4000-8000-000000000001";

const actor = { userId, agentId };

function authenticatedApp() {
	return new Hono<{ Variables: { user: { id: string }; agent: { id: string } } }>().use("*", async (c, next) => {
		c.set("user", { id: userId });
		c.set("agent", { id: agentId });
		await next();
	});
}

beforeEach(() => vi.clearAllMocks());

it.each([
	[201, "success"],
	[400, "rejected"],
	[403, "rejected"],
	[429, "rate_limited"],
	[503, "service_error"],
] as const)("counts status %s without copying request data", async (status, outcome) => {
	const app = authenticatedApp().post("/", trackServerOperation("agent_create"), (c) =>
		c.json({ secret: "private" }, status),
	);

	await app.request("/?user=private", { method: "POST" });
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
		{
			event: "server_operation_completed",
			operation: "agent_create",
			outcome,
		},
		actor,
	);
});

it.each(["append_requires_inspection", "append_uncertain"])("counts %s as an unconfirmed append", async (code) => {
	const app = authenticatedApp()
		.onError((error, c) => c.json({ error: error.message }, 503))
		.post("/", trackServerOperation("message_append"), () => {
			throw new DirectionalError(code, 503);
		});

	await app.request("/", { method: "POST" });
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
		{
			event: "server_operation_completed",
			operation: "message_append",
			outcome: "unconfirmed",
		},
		actor,
	);
});

it("counts handled authorization exceptions and ignores unregistered routes", async () => {
	const app = authenticatedApp().post("/", trackServerOperation("agent_bind"), () => {
		throw new HTTPException(403);
	});

	await app.request("/", { method: "POST" });
	await app.request("/unknown");
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
		{
			event: "server_operation_completed",
			operation: "agent_bind",
			outcome: "rejected",
		},
		actor,
	);
});

it.each([false, true])(
	"records a timeout once even when operation registration is late: %s",
	async (lateRegistration) => {
		const { createApiTimeout } = await import("./middleware");
		const release = Promise.withResolvers<void>();
		const finished = Promise.withResolvers<void>();
		const app = authenticatedApp().use("*", createApiTimeout(5));

		if (lateRegistration)
			app.use("*", async (_c, next) => {
				await release.promise;
				await next();
			});
		app.post("/", trackServerOperation("agent_create"), async (c) => {
			await release.promise;
			finished.resolve();

			return c.json({ ok: true }, 201);
		});

		try {
			expect((await app.request("/", { method: "POST" })).status).toBe(504);

			if (!lateRegistration)
				expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
					{
						event: "server_operation_completed",
						operation: "agent_create",
						outcome: "service_error",
					},
					actor,
				);
		} finally {
			release.resolve();
		}

		await finished.promise;
		// Drain the handler and its middleware continuation after its late success.
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
			{
				event: "server_operation_completed",
				operation: "agent_create",
				outcome: "service_error",
			},
			actor,
		);
	},
);

it("does not invent an identity when authentication is absent", async () => {
	const app = new Hono().post("/", trackServerOperation("agent_create"), (c) => c.json({ ok: true }));
	await app.request("/", { method: "POST" });
	expect(captureServerUsage).not.toHaveBeenCalled();
});
