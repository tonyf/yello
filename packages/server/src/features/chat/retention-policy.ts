import { autumn, billingConfigured, billingCustomerId, type AgentBillingScope } from "@server/features/billing";
import { abortable } from "@server/infra/abort";
import { BILLING_FEATURE_IDS } from "@server/protocol/billing";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

export const FREE_CHAT_RETENTION_SECONDS = 10 * 24 * 60 * 60;

export type ChatRetentionPolicy = { ageSecs: number } | { infinite: Record<string, never> };

/** Both directions belong to one conversation. Either participant's stored
 * billing scope can retain the whole chat, including the free peer's messages.
 */
export async function chatRetentionPolicy(
	scopes: AgentBillingScope[],
	signal = AbortSignal.timeout(5_000),
): Promise<ChatRetentionPolicy> {
	if (!billingConfigured()) {
		if (process.env.NODE_ENV === "production") throw billingUnavailable();

		return { ageSecs: FREE_CHAT_RETENTION_SECONDS };
	}

	const customers = [...new Set(scopes.map(billingCustomerId))];
	const controller = new AbortController();
	const deadline = AbortSignal.any([signal, controller.signal]);
	const grant = Promise.withResolvers<ChatRetentionPolicy>();

	const checks = customers.map(async (id) => {
		const paid = await paidHistory(id, deadline);

		if (paid) grant.resolve({ infinite: {} });

		return paid;
	});

	const settled = Promise.allSettled(checks).then((results): ChatRetentionPolicy => {
		signal.throwIfAborted();

		// An outage must never shorten a paid conversation's retention.
		if (!results.length || results.some((result) => result.status === "rejected")) throw billingUnavailable();

		return { ageSecs: FREE_CHAT_RETENTION_SECONDS };
	});

	try {
		// A verified grant is sufficient; do not wait for an unrelated scope.
		return await Promise.race([grant.promise, settled]);
	} finally {
		controller.abort();
	}
}

async function paidHistory(customerId: string, signal: AbortSignal): Promise<boolean> {
	const featureId = BILLING_FEATURE_IDS.unlimitedChatHistory;
	const options = { signal, timeoutMs: 5_000 };
	const customer = await abortable(autumn.customers.getOrCreate({ customerId }, options), signal);

	if (customer.id !== customerId) throw billingUnavailable();
	const result = await abortable(autumn.check({ customerId, featureId }, options), signal);

	if (
		result.customerId !== customerId ||
		!z.boolean().safeParse(result.allowed).success ||
		(result.allowed && result.flag?.featureId !== featureId)
	)
		throw billingUnavailable();

	return result.allowed;
}

function billingUnavailable() {
	return new HTTPException(503, { message: "Chat retention could not be verified. Please retry." });
}
