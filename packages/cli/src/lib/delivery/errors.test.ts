import { expect, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { DeliveryFailure } from "./errors";

test("structured failures preserve unknown server codes, attribution and origin disposition", () => {
	const failure = new DeliveryFailure("Server changed its protocol.", "future_server_code", "retry", 1200, "chat");
	expect(failure).toBeInstanceOf(CliError);
	expect(failure).toMatchObject({
		code: "future_server_code",
		disposition: "retry",
		retryAfterMs: 1200,
		chatId: "chat",
	});
	expect(new DeliveryFailure("Accepted outcome is unknown.", "transport_lost", "uncertain").disposition).toBe(
		"uncertain",
	);
});
