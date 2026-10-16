import { createHash, timingSafeEqual } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { Webhook } from "standardwebhooks";
import { z } from "zod";
import { requestPublicHttps } from "./public-https";

export const HOSTED_EVENT_NAME = "yello.event.available";

export const HostedEventArguments = z.strictObject({ subscription_id: z.uuid() });

export const HostedEventData = z.strictObject({
	agent_id: z.uuid(),
	subscription_id: z.uuid(),
	delivery_id: z.uuid(),
	context_delivery_id: z
		.string()
		.regex(/^evt_[a-f0-9]{64}$/)
		.optional(),
	binding_id: z.uuid().optional(),
});

export const HostedEventDefinition = {
	name: HOSTED_EVENT_NAME,
	description:
		"A new owner-routed event is available for this agent's existing subscription. Use read_event with data.delivery_id to retrieve the record. Webhook receipt does not acknowledge the native inbox.",
	delivery: ["webhook"],
	inputSchema: z.json().parse(z.toJSONSchema(HostedEventArguments)),
	payloadSchema: z.json().parse(z.toJSONSchema(HostedEventData)),
};

const callbackUrl = z
	.url()
	.max(2048)
	.refine((value) => {
		const url = new URL(value);

		return url.protocol === "https:" && !url.username && !url.password && !url.hash;
	}, "A public HTTPS callback without credentials or a fragment is required")
	.transform((value) => new URL(value).href);

export const SigningSecret = z
	.string()
	.max(94)
	.regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
	.refine((value) => {
		const encoded = value.slice(6);
		const bytes = Buffer.from(encoded, "base64");

		return bytes.length >= 24 && bytes.length <= 64 && bytes.toString("base64") === encoded;
	}, "Signing keys must be canonical base64 encoding of 24–64 bytes");

export const HostedEventSubscribe = z.strictObject({
	name: z.literal(HOSTED_EVENT_NAME),
	arguments: HostedEventArguments,
	delivery: z.strictObject({ mode: z.literal("webhook"), url: callbackUrl, secret: SigningSecret }),
	cursor: z.null().optional(),
	ttlMs: z.number().int().positive().nullable().optional(),
});

export const HostedEventUnsubscribe = z.strictObject({
	name: z.literal(HOSTED_EVENT_NAME),
	arguments: HostedEventArguments,
	delivery: z.strictObject({ mode: z.literal("webhook"), url: callbackUrl }),
});

export class HostedEventError extends Error {
	constructor(
		readonly code: number,
		message: string,
		readonly reason: string,
	) {
		super(message);
	}
}

/** Identity includes the immutable owner-approved grant and canonical filter, never caller metadata. */
export function hostedSubscriptionId(grantId: string, resource: string, input: z.infer<typeof HostedEventUnsubscribe>) {
	return `sub_${createHash("sha256")
		.update(
			JSON.stringify([
				grantId,
				resource,
				input.delivery.url,
				input.name,
				{ subscription_id: input.arguments.subscription_id },
			]),
		)
		.digest("hex")}`;
}

export function hostedDeliveryId(subscriptionId: string, deliveryId: string) {
	return `evt_${createHash("sha256")
		.update(JSON.stringify([subscriptionId, deliveryId]))
		.digest("hex")}`;
}

export function createWebhookSecretStore(encryptionKey: string) {
	z.string().min(32).max(4096).parse(encryptionKey);

	return {
		seal: (id: string, secret: string) =>
			symmetricEncrypt({ key: encryptionKey, data: JSON.stringify({ id, secret: SigningSecret.parse(secret) }) }),
		open: async (id: string, ciphertext: string) => {
			const value = z
				.strictObject({ id: z.literal(id), secret: SigningSecret })
				.parse(JSON.parse(await symmetricDecrypt({ key: encryptionKey, data: ciphertext })));

			return value.secret;
		},
	};
}

export function createHostedWebhookTransport(transport: typeof requestPublicHttps = requestPublicHttps) {
	const send = (
		subscription: { id: string; callbackUrl: string },
		eventId: string,
		body: string,
		secrets: readonly string[],
		signal: AbortSignal,
	) => {
		if (Buffer.byteLength(body) > 262_144)
			throw new HostedEventError(-32603, "Event body exceeds 256 KiB", "payload_too_large");
		const signedAt = new Date();

		return transport(
			new Request(subscription.callbackUrl, {
				method: "POST",
				redirect: "error",
				signal,
				headers: {
					"content-type": "application/json",
					"webhook-id": eventId,
					"webhook-timestamp": String(Math.floor(signedAt.getTime() / 1000)),
					"webhook-signature": secrets
						.map((secret) => new Webhook(secret).sign(eventId, signedAt, body))
						.join(" "),
					"X-MCP-Subscription-Id": subscription.id,
				},
				body,
			}),
			{ methods: ["POST"], requestBytes: 262_144, responseBytes: 4096, timeoutMs: 5000 },
		);
	};

	return {
		send,
		verify: async (subscription: { id: string; callbackUrl: string }, secret: string, signal: AbortSignal) => {
			const challenge = crypto.randomUUID();
			const body = JSON.stringify({ type: "verification", challenge });
			const deadline = Date.now() + 5000;

			try {
				const response = await send(
					subscription,
					`msg_verification_${crypto.randomUUID()}`,
					body,
					[secret],
					signal,
				);

				const value = z.strictObject({ challenge: z.string().max(100) }).parse(await response.json());

				const returned = Buffer.from(value.challenge),
					expected = Buffer.from(challenge);

				if (
					!response.ok ||
					Date.now() >= deadline ||
					returned.length !== expected.length ||
					!timingSafeEqual(returned, expected)
				)
					throw new Error("challenge_failed");
			} catch (error) {
				signal.throwIfAborted();
				throw new HostedEventError(
					-32015,
					"Callback verification failed",
					error instanceof Error && error.message === "public_https_deadline_exceeded"
						? "timeout"
						: "challenge_failed",
				);
			}
		},
	};
}
