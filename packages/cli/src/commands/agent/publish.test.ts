import { expect, spyOn, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import * as runtimeModule from "@/lib/runtime";
import publish from "./publish";

for (const changeAt of ["status", "approval", "signing"] as const) {
	test(`publication rejects a selection changed during ${changeAt}`, async () => {
		let current = true;
		let requests = 0;

		const assertCurrent = () => {
			if (!current) throw new CliError("Selection changed", "assignment_changed");
		};

		const auth = {
			agentStatus: async () => {
				if (changeAt === "status") current = false;

				return { agent_capability_grants: [] };
			},
			requestCapability: async () => {
				if (changeAt === "approval") current = false;
			},
			signJwt: async () => {
				if (changeAt === "signing") current = false;

				return { token: "token" };
			},
		} as unknown as AgentAuthClient;

		const api = new YelloApi(
			"https://example.test",
			auth,
			"runtime",
			(async () => {
				requests++;

				return Response.json({ visibility: "public" });
			}) as unknown as typeof fetch,
			assertCurrent,
		);

		const runtime = {
			api,
			auth,
			assertCurrent,
			serverUrl: api.serverUrl,
			authAgentId: "runtime",
			agent: { id: "profile", handle: "alice/worker" },
		} as runtimeModule.AgentRuntime;

		const run = spyOn(runtimeModule, "withAgentRuntime").mockImplementation(async (callback) => callback(runtime));

		try {
			await expect(publish.run!({ values: { pretty: false, open: false } } as never)).rejects.toMatchObject({
				code: "assignment_changed",
			});
			expect(requests).toBe(0);
		} finally {
			run.mockRestore();
		}
	});
}
