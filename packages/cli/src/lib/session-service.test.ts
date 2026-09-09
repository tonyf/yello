import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { generateKeypair } from "@auth/agent";
import { FileAgentStorage } from "./agent-storage";
import * as runtimeModule from "./runtime";
import { selectSession } from "./session-service";

const originalConfig = process.env.YELLO_CONFIG_DIR;
const roots: string[] = [];
afterEach(() => {
	if (originalConfig === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = originalConfig;
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
for (const replacement of ["runtime-B", "runtime-A"]) {
	test(`selection rejects credentials replaced after validation (${replacement})`, async () => {
		const root = mkdtempSync("/tmp/yello-selection-race-");
		roots.push(root);
		process.env.YELLO_CONFIG_DIR = root;
		const storage = new FileAgentStorage(join(root, "agent-auth-v2", "state.json"));
		const serverUrl = "https://example.test";
		for (const agentId of ["runtime-A", "runtime-B"])
			await storage.setAgentConnection(agentId, {
				agentId,
				hostId: "host",
				providerName: "Yello",
				issuer: `${serverUrl}/api/auth`,
				mode: "delegated",
				agentKeypair: await generateKeypair(),
				capabilityGrants: [],
				createdAt: Date.now(),
			});
		storage.setIdentity("alice/worker", "runtime-A", serverUrl, { profileId: "profile" });
		const validatedIdentity = storage.getIdentity("alice/worker", serverUrl)!;
		const before = storage.assignSession("explicit:review", null, validatedIdentity);
		const destroy = () => {};
		const stub = spyOn(runtimeModule, "requireNamedAgentRuntime").mockResolvedValue({
			serverUrl,
			agent: { id: "profile", handle: "alice/worker" },
			authAgentId: "runtime-A",
			validatedIdentity,
			auth: { destroy },
			assertCurrent() {
				// A concurrent process replaces the binding immediately after the runtime check.
				storage.setIdentity("alice/worker", replacement, serverUrl, { profileId: "profile" });
			},
		} as runtimeModule.AgentRuntime);
		try {
			await expect(selectSession("alice/worker", "review")).rejects.toMatchObject({ code: "identity_mismatch" });
			expect(storage.getAssignment("explicit:review")).toEqual(before);
		} finally {
			stub.mockRestore();
		}
	});
}
