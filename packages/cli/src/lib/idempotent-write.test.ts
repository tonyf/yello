import { expect, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { idempotentWrite } from "./idempotent-write";

test("retains an automatically generated key after the response is lost", async () => {
	let sent = "";
	try {
		await idempotentWrite(undefined, async (key) => {
			sent = key;
			throw new Error("lost");
		});
		throw new Error("Expected error");
	} catch (error) {
		expect(error).toBeInstanceOf(CliError);
		expect((error as CliError).details).toEqual({ idempotencyKey: sent });
		expect(sent).toMatch(/^[0-9a-f-]{36}$/);
		expect(await idempotentWrite(sent, async (key) => ({ receipt: key }))).toEqual({
			receipt: sent,
			idempotencyKey: sent,
		});
	}
});
test("preserves structured failures and distinguishes conflicting content", async () => {
	await expect(
		idempotentWrite("same", async () => {
			throw new CliError("Already used", "operation_conflict", 409, { requests: ["request"] });
		}),
	).rejects.toMatchObject({
		message: expect.stringContaining("Use a new"),
		details: { requests: ["request"], idempotencyKey: "same" },
	});
});
