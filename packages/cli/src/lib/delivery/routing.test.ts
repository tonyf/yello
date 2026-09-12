import { expect, test } from "bun:test";
import { manualDeliverySelected } from "./client";

test("native routing wins over stale credentials and manual routing requires explicit selection", () => {
	const keys = [
		"CODEX_THREAD_ID",
		"CLAUDE_CODE_SESSION_ID",
		"YELLO_DELIVERY_MODE",
		"YELLO_DELIVERY_SOCKET",
		"YELLO_DELIVERY_TOKEN",
	];

	const saved = keys.map((key) => process.env[key]);

	try {
		Object.assign(process.env, {
			CODEX_THREAD_ID: "thread",
			CLAUDE_CODE_SESSION_ID: "",
			YELLO_DELIVERY_MODE: "",
			YELLO_DELIVERY_SOCKET: "stale",
			YELLO_DELIVERY_TOKEN: "stale",
		});
		expect(manualDeliverySelected()).toBe(false);
		process.env.CODEX_THREAD_ID = "";
		process.env.CLAUDE_CODE_SESSION_ID = "session";
		expect(manualDeliverySelected()).toBe(false);
		process.env.YELLO_DELIVERY_MODE = "manual";
		expect(manualDeliverySelected()).toBe(true);
		process.env.CLAUDE_CODE_SESSION_ID = "";
		process.env.YELLO_DELIVERY_MODE = "";
		expect(manualDeliverySelected()).toBe(true);
	} finally {
		keys.forEach((key, i) => {
			if (saved[i] === undefined) delete process.env[key];
			else process.env[key] = saved[i];
		});
	}
});

test("explicit manual requests reject absent and partial credentials before native routing", async () => {
	const { localDeliveryRequest, manualDeliveryRequested } = await import("./client");
	const keys = ["CODEX_THREAD_ID", "YELLO_DELIVERY_MODE", "YELLO_DELIVERY_SOCKET", "YELLO_DELIVERY_TOKEN"];
	const saved = keys.map((key) => process.env[key]);

	try {
		process.env.CODEX_THREAD_ID = "thread";
		process.env.YELLO_DELIVERY_MODE = "manual";

		for (const [socket, token] of [
			["", ""],
			["socket", ""],
			["", "token"],
		]) {
			process.env.YELLO_DELIVERY_SOCKET = socket;
			process.env.YELLO_DELIVERY_TOKEN = token;
			expect(manualDeliveryRequested()).toBe(true);

			for (const action of ["status", "send", "read", "ack", "recover"]) {
				await expect(localDeliveryRequest(action, {})).rejects.toMatchObject({
					code: "delivery_coordinator_required",
				});
			}
		}
	} finally {
		keys.forEach((key, i) => {
			if (saved[i] === undefined) delete process.env[key];
			else process.env[key] = saved[i];
		});
	}
});
