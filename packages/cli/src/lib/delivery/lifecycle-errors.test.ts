import { expect, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { classifyLifecycleFailure, DeliveryFailure } from "./errors";

test("uncertain mutations never acquire a timer retry from their transport status", () => {
	for (const code of ["delivery_outcome_unknown", "fence_installation_requires_inspection"])
		for (const status of [undefined, 403, 408, 429, 500, 503]) {
			const fault = classifyLifecycleFailure(new CliError("Unknown", code, status), "send", 0);
			expect(fault).toMatchObject({ disposition: "review", evidence: "may-have-committed" });
			expect(fault.retryAt).toBeUndefined();
		}
});

test("typed chat loss is local; generic missing endpoints and identity loss have distinct scopes", () => {
	expect(classifyLifecycleFailure(new CliError("Gone", "chat_not_found", 404), "check", 0)).toMatchObject({
		scope: "chat",
		disposition: "retire",
	});
	expect(classifyLifecycleFailure(new CliError("Unsupported", "not_found", 404), "check", 0)).toMatchObject({
		scope: "operation",
		disposition: "retry",
	});
	expect(classifyLifecycleFailure(new CliError("Expired", "auth_expired", 401), "read", 0)).toMatchObject({
		scope: "session",
		disposition: "stop",
	});
	expect(
		classifyLifecycleFailure(new DeliveryFailure("Bad native protocol", "unsupported", "stop"), "present", 0),
	).toMatchObject({ scope: "session", disposition: "stop" });
});

test("capability denials stop every delivery operation while typed chat denials stay local", () => {
	for (const operation of ["initialize", "check", "read", "present", "send", "ack"] as const) {
		expect(
			classifyLifecycleFailure(new CliError("Requires capability chats:send", "http_403", 403), operation, 0),
		).toEqual({ code: "http_403", scope: "session", disposition: "stop", evidence: "definite-rejection" });

		for (const code of ["forbidden", "chat_access_denied"])
			expect(classifyLifecycleFailure(new CliError("Chat access removed", code, 403), operation, 0)).toEqual({
				code,
				scope: "chat",
				disposition: "retire",
				evidence: "definite-rejection",
			});
	}
});

test.each([
	["ack", "receipt_capacity"],
	["send", "send_request_capacity"],
] as const)("%s capacity exhaustion requires chat review", (operation, code) => {
	expect(classifyLifecycleFailure(new CliError("Review and restart", code), operation, 0)).toEqual({
		code,
		scope: "chat",
		disposition: "review",
		evidence: "definite-rejection",
	});
});
