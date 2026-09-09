import { expect, spyOn, test } from "bun:test";
import { CliError, OutputClosedError } from "@/lib/json-output";
import * as runtimeModule from "@/lib/runtime";
import read from "./read";

for (const closeConsumer of [false, true]) {
	test(`follow waits for stdout before consuming another event (closed: ${closeConsumer})`, async () => {
		let advanced = false;
		const blocked = Promise.withResolvers<void>();
		const runtime = {
			api: {
				messages: async () => ({ data: [], hasMore: false, liveCursor: "start" }),
				async *stream() {
					yield { cursor: "after-message", entry: { record: { type: "chat.message" } } };
					advanced = true;
					throw new CliError("End fixture", "end_fixture");
				},
			},
		} as unknown as runtimeModule.AgentRuntime;
		const run = spyOn(runtimeModule, "withAgentRuntime").mockImplementation(async (callback) => callback(runtime));
		let writes = 0;
		const output = spyOn(process.stdout, "write").mockImplementation(() => {
			if (++writes === 2) {
				blocked.resolve();
				return false;
			}
			return true;
		});
		const result = Promise.resolve(read.run!({ values: { chat: "chat", limit: 100, follow: true } } as never)).then(
			() => null,
			(error: unknown) => error,
		);
		try {
			await blocked.promise;
			await Bun.sleep(5);
			expect(advanced).toBe(false);
			process.stdout.emit(closeConsumer ? "close" : "drain");
			const error = await result;
			if (closeConsumer) {
				expect(error).toBeInstanceOf(OutputClosedError);
				expect(advanced).toBe(false);
			} else {
				expect(error).toMatchObject({ code: "end_fixture" });
				expect(advanced).toBe(true);
			}
		} finally {
			process.stdout.emit("drain");
			await result;
			output.mockRestore();
			run.mockRestore();
		}
	});
}
