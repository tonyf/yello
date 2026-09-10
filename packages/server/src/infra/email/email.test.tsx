import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock("resend", () => ({
	Resend: class {
		emails = { send: mocks.send };
	},
}));

import {
	sendChangeEmailConfirmationEmail,
	sendConnectionRequestEmail,
	sendDeleteAccountVerificationEmail,
	sendEmail,
	sendExistingAccountEmail,
	sendOrganizationInvitationEmail,
	sendPasswordChangedEmail,
	sendResetPasswordEmail,
	sendVerificationEmail,
} from "./index";

const email = "alex@example.com";

const url = "https://yello.example/verify-email?token=example-token&callbackURL=%2Fauth%2Fsign-in";

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv("RESEND_API_KEY", "test-key");
	vi.stubEnv("RESEND_FROM_EMAIL", "Old Product Name <hello@example.com>");
	mocks.send.mockResolvedValue({ data: { id: "test" }, error: null });
});

afterEach(() => vi.unstubAllEnvs());

const cases = [
	["verification", () => sendVerificationEmail(email, url)],
	["password reset", () => sendResetPasswordEmail(email, url)],
	["email change", () => sendChangeEmailConfirmationEmail(email, { newEmail: "new@example.com", url })],
	["account deletion", () => sendDeleteAccountVerificationEmail(email, url)],
	["password changed", () => sendPasswordChangedEmail(email, url)],
	[
		"organization invitation",
		() =>
			sendOrganizationInvitationEmail(email, {
				inviterName: "Alex",
				inviterEmail: "inviter@example.com",
				organizationName: "Acme",
				role: "member",
				url,
			}),
	],
	["existing account", () => sendExistingAccountEmail(email, url)],
	[
		"connection request",
		() =>
			sendConnectionRequestEmail(email, {
				sourcePersonName: "Alex",
				targetPersonName: "Sam",
				proposingAgentName: null,
				dashboardUrl: url,
				kind: "incoming",
			}),
	],
	[
		"connection approval",
		() =>
			sendConnectionRequestEmail(email, {
				sourcePersonName: "Alex",
				targetPersonName: "Sam",
				proposingAgentName: "Scout",
				dashboardUrl: url,
				kind: "send-approval",
			}),
	],
] as const;

describe("Yello outgoing emails", () => {
	it.each(cases)("renders %s with the shared brand, action, fallback, and plain text", async (_name, send) => {
		await send();
		const message = mocks.send.mock.calls[0][0];
		expect(message.from).toBe("Yello <hello@example.com>");
		expect(message.to).toEqual([email]);
		expect(message.html).toContain("Sent by Yello");
		expect(message.html).toContain("#f5e000");

		for (const theme of ["light", "dark"]) {
			const contentId = `yello-wordmark-${theme}`;
			expect(message.html).toContain(`src="cid:${contentId}"`);
			const attachment = message.attachments.find((image: { contentId: string }) => image.contentId === contentId);
			expect(attachment.contentType).toBe("image/png");
			const image = Buffer.from(attachment.content, "base64");
			expect(image.subarray(1, 4).toString()).toBe("PNG");
			expect(image.readUInt32BE(16)).toBeGreaterThan(200);
		}

		expect(message.html).not.toContain("Powered by");
		expect(message.html).not.toMatch(/yellobook/i);
		expect(
			message.html.match(
				/href="https:\/\/yello.example\/verify-email\?token=example-token&amp;callbackURL=%2Fauth%2Fsign-in"/g,
			),
		).toHaveLength(2);
		expect(message.text).toContain(url);
		expect(message.text).toContain("Yello");
	});
	it("also brands generic text messages", async () => {
		await sendEmail(email, "A Yello update", "First paragraph.\n\nSecond paragraph.");
		const message = mocks.send.mock.calls[0][0];
		expect(message.html).toContain("email-card");
		expect(message.text).toContain("First paragraph.");
		expect(message.text).toContain("Second paragraph.");
	});
	it("preserves the mailbox when a sender display name is not configured", async () => {
		vi.stubEnv("RESEND_FROM_EMAIL", "hello@example.com");
		await sendVerificationEmail(email, url);
		expect(mocks.send.mock.calls[0][0].from).toBe("Yello <hello@example.com>");
	});
	it("escapes names and organization details instead of injecting markup", async () => {
		await sendOrganizationInvitationEmail(email, {
			inviterName: '<script>alert("x")</script>',
			inviterEmail: "inviter@example.com",
			organizationName: "Research <Lab>",
			role: "member",
			url,
		});
		const html = mocks.send.mock.calls[0][0].html;
		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;");
		expect(html).toContain("Research &lt;Lab&gt;");
	});
	it("retains idempotency keys for connection notifications", async () => {
		await sendConnectionRequestEmail(
			email,
			{
				sourcePersonName: "Alex",
				targetPersonName: "Sam",
				proposingAgentName: null,
				dashboardUrl: url,
				kind: "incoming",
			},
			{ idempotencyKey: "connection-123" },
		);
		expect(mocks.send.mock.calls[0][1]).toEqual({ idempotencyKey: "connection-123" });
	});
	it("propagates delivery errors so failed messages can be retried", async () => {
		mocks.send.mockResolvedValueOnce({ error: { message: "Temporary delivery failure" } });
		await expect(sendVerificationEmail(email, url)).rejects.toThrow("Temporary delivery failure");
	});
});
