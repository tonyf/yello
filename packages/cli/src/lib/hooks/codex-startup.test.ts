import { expect, test } from "bun:test";
import { CodexAdapter } from "@/lib/delivery/codex";
import { fakeCodexServer } from "@/lib/delivery/fixtures/fake-codex-server";
import { prepareCodexStartup } from "./codex-startup";

test("late thread listing signals connector readiness without a status notification", async () => {
	const server = fakeCodexServer();
	server.state.pages = [{ data: [], nextCursor: null }];
	const adapter = CodexAdapter.forSocket("one", server.path);
	const changed = Promise.withResolvers<void>();
	let failures = 0;

	const startup = await prepareCodexStartup(
		adapter,
		() => {
			failures++;
		},
		() => changed.resolve(),
	);

	try {
		expect(startup.ready()).toBe(false);
		server.state.pages = undefined;
		await changed.promise;
		expect(startup.ready()).toBe(true);
		expect(failures).toBe(0);
	} finally {
		await startup.close();
		await adapter.close();
		server.close();
	}
});
