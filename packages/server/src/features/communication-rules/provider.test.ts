import { MAX_RULE_MESSAGE_BYTES, type OutboundRule } from "@server/protocol/outbound-rules";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuleClient, evaluateRules, RuleInputTooLarge, RuleValidationUnavailable } from "./provider";

const rule: OutboundRule = {
	id: "d67b6a1c-6cc6-4772-ac0b-76f52b4c0541",
	title: "Pricing",
	instruction: "Do not offer discounts.",
	enabled: true,
};

function answer(choice = "complies", confidence = 0.95) {
	return {
		type: "choice",
		choice,
		confidence,
		probabilities: {
			complies: choice === "complies" ? 0.98 : 0.01,
			violates: choice === "violates" ? 0.98 : 0.01,
			insufficient_context: choice === "insufficient_context" ? 0.98 : 0.01,
		},
	};
}

function provider(answers: object, status = 200) {
	const fetch = vi.fn(async () =>
		Response.json({ model: "jev-test", answers, usage: { input_tokens: 100, output_tokens: 20 } }, { status }),
	);

	return { client: createRuleClient({ apiKey: "synthetic-test-key", fetch }), fetch };
}

afterEach(() => vi.unstubAllEnvs());

describe("TypeSafe rule decisions", () => {
	it("uses the actual SDK to batch independent questions against recipient-visible text", async () => {
		const other = { ...rule, id: crypto.randomUUID(), instruction: "Stay on topic." };
		const { client, fetch } = provider({ [rule.id]: answer(), [other.id]: answer() });
		const result = await evaluateRules("Prepared content", [rule, other], undefined, client);

		expect(result).toMatchObject({ outcome: "allowed", model: "jev-test", inputTokens: 100, outputTokens: 20 });
		expect(fetch).toHaveBeenCalledTimes(1);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		const body = JSON.parse(String(init.body));
		expect(url).toBe("https://api.typesafe.ai/v1/systemone");
		expect(body.state.message.recipientVisibleText).toBe("Prepared content");
		expect(body.state.context).toEqual({ scope: "current_message_only", externalFacts: "not_provided" });
		expect(body.questions[rule.id].instructions.rule).toBe(rule.instruction);
		expect(body.questions[other.id].instructions.rule).toBe(other.instruction);
		expect(body.questions[rule.id].criteria).toHaveProperty("insufficient_context");
		expect(body.state).not.toHaveProperty("rules");
	});

	it.each([
		["complies", 0.95, "allowed", null],
		["violates", 0.95, "rejected", "rule_violated"],
		["violates", 0.5, "uncertain", "low_confidence"],
		["complies", 0.5, "uncertain", "low_confidence"],
		["insufficient_context", 0.95, "uncertain", "insufficient_context"],
	])("maps %s confidence %s to %s", async (choice, confidence, outcome, reasonCode) => {
		const { client } = provider({ [rule.id]: answer(choice, confidence) });
		const result = await evaluateRules("candidate", [rule], undefined, client);

		expect(result.outcome).toBe(outcome);
		expect(result.results[0]).toMatchObject({ id: rule.id, reasonCode });
	});

	it("does not confuse confidence with probability", async () => {
		const { client } = provider({
			[rule.id]: { ...answer(), probabilities: { complies: 0.8, violates: 0.1, insufficient_context: 0.1 } },
		});

		expect((await evaluateRules("candidate", [rule], undefined, client)).outcome).toBe("uncertain");
	});

	it("returns every non-passing rule and gives violations precedence", async () => {
		const uncertain = { ...rule, id: crypto.randomUUID() };
		const { client } = provider({ [rule.id]: answer("violates"), [uncertain.id]: answer("insufficient_context") });
		const result = await evaluateRules("candidate", [rule, uncertain], undefined, client);

		expect(result.outcome).toBe("rejected");
		expect(result.results.map((entry) => entry.outcome)).toEqual(["violates", "uncertain"]);
	});

	it.each([
		{},
		{ other: answer() },
		{ [rule.id]: answer(), extra: answer() },
		{ [rule.id]: { ...answer(), type: "noul" } },
		{ [rule.id]: { ...answer(), confidence: 2 } },
		{ [rule.id]: { ...answer(), probabilities: { complies: 0.9, violates: 0.9, insufficient_context: 0.1 } } },
		{ [rule.id]: { ...answer(), choice: "violates" } },
	])("rejects invalid or incomplete provider answers", async (answers) => {
		const { client } = provider(answers);
		await expect(evaluateRules("candidate", [rule], undefined, client)).rejects.toBeInstanceOf(
			RuleValidationUnavailable,
		);
	});

	it.each([401, 422, 429, 529])("does not retry provider HTTP %s", async (status) => {
		const { client, fetch } = provider({}, status);
		await expect(evaluateRules("candidate", [rule], undefined, client)).rejects.toMatchObject({
			retryable: status === 429 || status === 529,
		});
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("skips disabled rules and does not require a key for an empty set", async () => {
		vi.stubEnv("TYPESAFE_API_KEY", "");
		expect((await evaluateRules("candidate", [{ ...rule, enabled: false }])).outcome).toBe("allowed");
		await expect(evaluateRules("candidate", [rule])).rejects.toMatchObject({
			reason: "configuration",
			retryable: false,
		});
	});

	it("rejects oversized content without truncating or contacting the provider", async () => {
		const { client, fetch } = provider({ [rule.id]: answer() });
		await expect(
			evaluateRules("x".repeat(MAX_RULE_MESSAGE_BYTES + 1), [rule], undefined, client),
		).rejects.toBeInstanceOf(RuleInputTooLarge);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("cancels before dispatch and has explicit privacy and retry configuration", async () => {
		const { client, fetch } = provider({ [rule.id]: answer() });
		const controller = new AbortController();
		controller.abort();
		await expect(evaluateRules("candidate", [rule], controller.signal, client)).rejects.toBeInstanceOf(
			RuleValidationUnavailable,
		);
		expect(fetch).not.toHaveBeenCalled();
		expect(client.logLevel).toBe("off");
		expect(client.retry.maxRetries).toBe(0);
	});
});

it("cancels active requests at the total deadline without retrying", async () => {
	const fetch = vi.fn(
		(_url, init) =>
			new Promise<Response>((_resolve, reject) =>
				init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }),
			),
	);

	const client = createRuleClient({ apiKey: "synthetic-test-key", fetch });
	const start = performance.now();
	await expect(evaluateRules("candidate", [rule], undefined, client)).rejects.toMatchObject({ reason: "provider" });
	expect(performance.now() - start).toBeLessThan(4000);
	expect(fetch).toHaveBeenCalledOnce();
}, 5000);

it("bounds concurrent requests and frees every slot after cancellation", async () => {
	const lifetime = new AbortController();

	const fetch = vi.fn(
		(_url, init) =>
			new Promise<Response>((_resolve, reject) =>
				init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }),
			),
	);

	const client = createRuleClient({ apiKey: "synthetic-test-key", fetch });
	const pending = Array.from({ length: 8 }, () => evaluateRules("candidate", [rule], lifetime.signal, client));
	const done = Promise.allSettled(pending);
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(8));
	await expect(evaluateRules("candidate", [rule], lifetime.signal, client)).rejects.toMatchObject({
		reason: "capacity",
	});
	expect(fetch).toHaveBeenCalledTimes(8);
	lifetime.abort();
	expect((await done).every((result) => result.status === "rejected")).toBe(true);
	const ready = provider({ [rule.id]: answer() });
	expect((await evaluateRules("candidate", [rule], undefined, ready.client)).outcome).toBe("allowed");
});
