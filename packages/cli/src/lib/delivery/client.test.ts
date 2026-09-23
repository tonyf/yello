import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "@/lib/json-output";
import { localDeliveryRequest } from "./client";

function fixture(code: string, rejected = false) {
	const directory = mkdtempSync(join(tmpdir(), "yld-client-"));
	const socket = join(directory, "ipc");
	const previousSocket = process.env.YELLO_DELIVERY_SOCKET;
	const previousToken = process.env.YELLO_DELIVERY_TOKEN;
	let stale = false;
	let committed = 0;

	const server = Bun.serve({
		unix: socket,
		fetch() {
			stale = true;

			if (rejected)
				return Response.json({ error: "privacy_not_ready", message: "Model is missing" }, { status: 409 });
			committed++;

			return Response.json({ committed: true });
		},
	});

	process.env.YELLO_DELIVERY_SOCKET = socket;
	process.env.YELLO_DELIVERY_TOKEN = "test-token";

	const runtime = {
		serverUrl: "https://example.com",
		authAgentId: "runtime-1",
		agent: { id: "profile-1", handle: "alice/test" },
		assertCurrent() {
			if (stale) throw new CliError("Binding changed", code);
		},
	};

	return {
		runtime,
		committed: () => committed,
		invalidate() {
			stale = true;
		},
		close() {
			server.stop(true);

			if (previousSocket === undefined) delete process.env.YELLO_DELIVERY_SOCKET;
			else process.env.YELLO_DELIVERY_SOCKET = previousSocket;

			if (previousToken === undefined) delete process.env.YELLO_DELIVERY_TOKEN;
			else process.env.YELLO_DELIVERY_TOKEN = previousToken;
			rmSync(directory, { recursive: true, force: true });
		},
	};
}

test.each(["session_changed", "native_binding_mismatch"])(
	"post-response %s is uncertain for send and acknowledgment",
	async (code) => {
		for (const action of ["send", "ack"]) {
			const f = fixture(code);

			try {
				await expect(localDeliveryRequest(action, { chat: "chat-1" }, f.runtime)).rejects.toMatchObject({
					code: "delivery_outcome_unknown",
					details: { cause: code },
				});
				expect(f.committed()).toBe(1);
			} finally {
				f.close();
			}
		}
	},
);

test("a stale binding before dispatch remains a definite rejection", async () => {
	const f = fixture("session_changed");

	try {
		f.invalidate();
		await expect(localDeliveryRequest("send", { chat: "chat-1" }, f.runtime)).rejects.toMatchObject({
			code: "session_changed",
		});
		expect(f.committed()).toBe(0);
	} finally {
		f.close();
	}
});

test("a structured coordinator rejection remains definite after a binding change", async () => {
	const f = fixture("session_changed", true);

	try {
		await expect(localDeliveryRequest("send", { chat: "chat-1" }, f.runtime)).rejects.toMatchObject({
			code: "privacy_not_ready",
		});
		expect(f.committed()).toBe(0);
	} finally {
		f.close();
	}
});

test("a read after a binding change remains an ordinary binding error", async () => {
	const f = fixture("session_changed");

	try {
		await expect(localDeliveryRequest("read", { chat: "chat-1" }, f.runtime)).rejects.toMatchObject({
			code: "session_changed",
		});
	} finally {
		f.close();
	}
});
