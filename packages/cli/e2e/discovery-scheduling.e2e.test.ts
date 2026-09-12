import { afterAll, describe, expect, test } from "bun:test";
import { z } from "zod";
import { exerciseDiscoveryScheduling } from "./support/discovery-scheduling";
import { CliE2EHarness } from "./support/harness";

const liveDescribe = process.env.YELLO_RUN_CLI_E2E === "1" ? describe : describe.skip;

let harness: CliE2EHarness | undefined;

afterAll(async () => {
	await harness?.stop();
});

liveDescribe("live discovery scheduling", () => {
	test("A01/A03/A14 large-account commands and ACK-blocked deletion across server processes", async () => {
		harness = await CliE2EHarness.start();
		const login = harness.alice.spawn(["login", "--headless"]);

		const approval = z
			.object({ data: z.object({ userCode: z.string() }) })
			.parse(
				await login.readJsonLine(
					(value) => z.object({ type: z.literal("login.approval_required") }).safeParse(value).success,
					30000,
				),
			);

		await harness.aliceHuman.approveDevice(approval.data.userCode);
		expect((await login.waitForExit()).exitCode).toBe(0);
		await harness.step("discovery scheduling", () => exerciseDiscoveryScheduling(harness!));
	}, 180000);
});
