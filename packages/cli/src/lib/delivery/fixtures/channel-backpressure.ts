import { existsSync, writeFileSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RUNTIME_TEST_POLL_MS } from "../constants";

// Hold the real transport promise across engine cancellation, as a blocked stdout drain would.
const send = StdioServerTransport.prototype.send;
StdioServerTransport.prototype.send = async function (message) {
	const gate = process.env.YELLO_TEST_WRITE_GATE;
	if (gate && "method" in message && message.method === "notifications/claude/channel") {
		writeFileSync(`${gate}.pending`, "pending");
		await new Promise<void>((resolve) => {
			const timer = setInterval(() => {
				if (!existsSync(gate)) return;
				clearInterval(timer);
				resolve();
			}, RUNTIME_TEST_POLL_MS);
			timer.unref();
		});
	}
	await send.call(this, message);
};
