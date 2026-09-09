import { expect, spyOn, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import * as runtimeModule from "@/lib/runtime";
import publish from "./publish";

for (const failure of ["assignment_changed", "missing_credentials", "network", "denied"] as const) {
	test(`publication preserves transmission certainty for ${failure}`, async () => {
		let signing = 0;
		let changed = false;
		let publications = 0;
		const expected = failure === "network" ? "publication_outcome_unknown" : failure;
		const guardError = new CliError("Local identity cannot be used", failure);
		const assertCurrent = () => {
			if (changed) throw guardError;
		};
		const auth = {
			signJwt: async () => {
				signing++;
				if (signing === 3 && (failure === "assignment_changed" || failure === "missing_credentials"))
					changed = true;
				return { token: "token" };
			},
		} as unknown as AgentAuthClient;
		const api = new YelloApi(
			"https://example.test",
			auth,
			"runtime",
			(async (_input, init) => {
				if (init?.method === "PUT") {
					publications++;
					if (failure === "network") throw new TypeError("connection lost after dispatch");
					return Response.json({ code: "denied", message: "Denied" }, { status: 403 });
				}
				if (init?.method === "POST")
					return Response.json({
						alreadyPublic: false,
						requestId: crypto.randomUUID(),
						expiresIn: 60,
						interval: 0,
					});
				return Response.json({ status: "approved" });
			}) as typeof fetch,
			assertCurrent,
		);
		const runtime = {
			api,
			assertCurrent,
			serverUrl: api.serverUrl,
			authAgentId: "runtime",
			agent: { id: "profile", handle: "alice/worker" },
		} as runtimeModule.AgentRuntime;
		const run = spyOn(runtimeModule, "withAgentRuntime").mockImplementation(async (callback) => callback(runtime));
		const output = spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await expect(publish.run!({ values: { pretty: false, open: false } } as never)).rejects.toMatchObject({
				code: expected,
			});
			expect(publications).toBe(failure === "network" || failure === "denied" ? 1 : 0);
		} finally {
			run.mockRestore();
			output.mockRestore();
		}
	});
}
