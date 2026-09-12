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
