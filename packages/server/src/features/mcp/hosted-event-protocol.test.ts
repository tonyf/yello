import { expect, test, vi } from "vitest";
import { createHostedWebhookTransport, createWebhookSecretStore } from "./hosted-event-protocol";
import type { requestPublicHttps } from "./public-https";

const secret = `whsec_${Buffer.alloc(32, 3).toString("base64")}`;

test("encrypted callback secrets reject a substituted subscription or encryption key", async () => {
	const store = createWebhookSecretStore("synthetic-test-encryption-key-alpha");
	const ciphertext = await store.seal("sub-original", secret);

	expect(await store.open("sub-original", ciphertext)).toBe(secret);
	await expect(store.open("sub-substituted", ciphertext)).rejects.toThrow();
	await expect(
		createWebhookSecretStore("synthetic-test-encryption-key-beta").open("sub-original", ciphertext),
	).rejects.toThrow();
});

test("oversized event bytes are rejected before signing or connecting", () => {
	const connect = vi.fn<typeof requestPublicHttps>();
	const transport = createHostedWebhookTransport(connect);

	expect(() =>
		transport.send(
			{ id: "sub-synthetic", callbackUrl: "https://receiver.test/callback" },
			"evt-synthetic",
			"π".repeat(131_073),
			[secret],
			new AbortController().signal,
		),
	).toThrow("256 KiB");
	expect(connect).not.toHaveBeenCalled();
});

test("the bounded transport deadline maps to CallbackEndpointError timeout", async () => {
	const transport = createHostedWebhookTransport(async () => {
		throw new Error("public_https_deadline_exceeded");
	});

	await expect(
		transport.verify(
			{ id: "sub-synthetic", callbackUrl: "https://receiver.test/callback" },
			secret,
			new AbortController().signal,
		),
	).rejects.toMatchObject({ code: -32015, reason: "timeout" });
});
