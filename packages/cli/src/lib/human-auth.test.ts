import { describe, expect, test } from "bun:test";
import { pollForHumanToken } from "@/lib/human-auth";

describe("pollForHumanToken", () => {
	test("continues through pending and slow-down responses", async () => {
		const sleeps: number[] = [];

		const responses = [
			{ error: { error: "authorization_pending" } },
			{ error: { error: "slow_down" } },
			{ data: { access_token: "human-token", token_type: "Bearer", expires_in: 3600 } },
		];

		const requests: unknown[] = [];

		const token = await pollForHumanToken(
			async (request) => {
				requests.push(request);

				return responses.shift() ?? {};
			},
			"device-code",
			1,
			10_000,
			{
				now: () => 0,
				sleep: async (milliseconds) => {
					sleeps.push(milliseconds);
				},
			},
		);

		expect(token.access_token).toBe("human-token");
		expect(sleeps).toEqual([1000, 1000, 6000]);
		expect(requests).toEqual([
			{
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				device_code: "device-code",
				client_id: "yello-cli",
			},
			{
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				device_code: "device-code",
				client_id: "yello-cli",
			},
			{
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				device_code: "device-code",
				client_id: "yello-cli",
			},
		]);
	});

	test("returns the server's denial", async () => {
		const denial = pollForHumanToken(
			async () => ({ error: { error: "access_denied", error_description: "Authorization denied" } }),
			"device-code",
			0,
			10_000,
			{ now: () => 0, sleep: async () => undefined },
		);

		await expect(denial).rejects.toMatchObject({
			code: "access_denied",
			message: "Authorization denied",
		});
	});

	test("stops once the device code expires", async () => {
		let requested = false;

		const expired = pollForHumanToken(
			async () => {
				requested = true;

				return {};
			},
			"device-code",
			1,
			100,
			{ now: () => 100, sleep: async () => undefined },
		);

		await expect(expired).rejects.toMatchObject({ code: "expired_token" });
		expect(requested).toBe(false);
	});
});
