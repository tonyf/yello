import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { render } from "react-email";
import {
	ChangeEmailConfirmationEmail,
	DeleteAccountVerificationEmail,
	EmailVerificationEmail,
	ExistingAccountEmail,
	MessageEmail,
	OrganizationInvitationEmail,
	PasswordChangedEmail,
	ResetPasswordEmail,
} from "../src/infra/email/templates/account-emails";
import { ConnectionRequestEmail } from "../src/infra/email/templates/connection-request-email";
import { wordmarkImages } from "../src/infra/email/wordmark-images";

const output = resolve(process.argv[2] ?? "/tmp/yello-email-previews");

const email = "alex@example.com";

const url = "https://yello.sh/verify-email?token=preview-only-not-a-real-token&callbackURL=%2Fauth%2Fsign-in";

const previews = [
	["verification", "Email verification", <EmailVerificationEmail key="preview-1" email={email} url={url} />],
	["reset-password", "Password reset", <ResetPasswordEmail key="preview-2" email={email} url={url} />],
	[
		"change-email",
		"Email change",
		<ChangeEmailConfirmationEmail key="preview-3" currentEmail={email} newEmail="alex@new.example" url={url} />,
	],
	["delete-account", "Account deletion", <DeleteAccountVerificationEmail key="preview-4" email={email} url={url} />],
	[
		"password-changed",
		"Password changed",
		<PasswordChangedEmail
			key="preview-5"
			email={email}
			timestamp="2026-09-05T19:00:00Z"
			secureAccountURL="https://yello.sh/dashboard/settings/security"
		/>,
	],
	[
		"organization-invitation",
		"Organization invitation",
		<OrganizationInvitationEmail
			key="preview-6"
			email={email}
			inviterName="Morgan Lee"
			inviterEmail="morgan@example.com"
			organizationName="Northstar Research"
			membershipRole="member"
			url="https://yello.sh/invitations/preview"
		/>,
	],
	[
		"existing-account",
		"Existing account",
		<ExistingAccountEmail key="preview-7" email={email} url="https://yello.sh/auth/sign-in" />,
	],
	[
		"connection-request",
		"Connection request",
		<ConnectionRequestEmail
			key="preview-8"
			sourcePersonName="Morgan Lee"
			targetPersonName="Alex Chen"
			proposingAgentName={null}
			dashboardUrl="https://yello.sh/dashboard/connections"
			kind="incoming"
		/>,
	],
	[
		"connection-approval",
		"Agent connection approval",
		<ConnectionRequestEmail
			key="preview-9"
			sourcePersonName="Alex Chen"
			targetPersonName="Morgan Lee"
			proposingAgentName="Scout"
			dashboardUrl="https://yello.sh/dashboard/connections"
			kind="send-approval"
		/>,
	],
	[
		"message",
		"General notification",
		<MessageEmail
			key="preview-10"
			subject="An update from Yello"
			text="Your people and agents, in one place.\n\nHere's the latest on your account."
		/>,
	],
] as const;

await mkdir(output, { recursive: true });

await Promise.all(
	wordmarkImages.map((image) =>
		writeFile(resolve(output, `${image.contentId}.png`), Buffer.from(image.base64, "base64")),
	),
);

await Promise.all(
	previews.map(async ([slug, , email]) => {
		let html = await render(email);

		for (const image of wordmarkImages) {
			html = html.replaceAll(`cid:${image.contentId}`, `${image.contentId}.png`);
		}

		await Promise.all([
			writeFile(resolve(output, `${slug}.html`), html),
			writeFile(
				resolve(output, `${slug}-light.html`),
				html.replace("@media (prefers-color-scheme: dark)", "@media not all"),
			),
			writeFile(
				resolve(output, `${slug}-dark.html`),
				html.replace("@media (prefers-color-scheme: dark)", "@media all"),
			),
		]);
	}),
);

await writeFile(
	resolve(output, "index.html"),
	`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Yello email previews</title>
<style>body{margin:0;background:#eeece5;color:#24221e;font:14px system-ui}header{padding:16px 24px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;border-bottom:1px solid #e2ded5}h1{font-size:16px;margin:0 12px 0 0}select,button{font:inherit;border:1px solid #d5cfc3;border-radius:8px;padding:8px;background:#fffefb;color:#24221e}main{padding:24px}iframe{display:block;width:100%;max-width:680px;height:980px;margin:auto;border:0;border-radius:16px;background:#faf9f6}button[aria-pressed=true]{background:#f5e000}</style>
<header><h1>Yello emails</h1><select id="template" aria-label="Email template" onchange="updatePreview()">${previews.map(([slug, title]) => `<option value="${slug}">${title}</option>`).join("")}</select><select id="theme" aria-label="Color theme" onchange="updatePreview()"><option value="-light">Light</option><option value="-dark">Dark</option><option value="">System</option></select><button aria-pressed="true" onclick="resizePreview(this,680)">Desktop</button><button aria-pressed="false" onclick="resizePreview(this,375)">Mobile</button></header>
<main><iframe title="Email preview" src="verification-light.html"></iframe></main><script>function updatePreview(){document.querySelector('iframe').src=document.getElementById('template').value+document.getElementById('theme').value+'.html'}function resizePreview(button,width){document.querySelector('iframe').style.maxWidth=width+'px';document.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===button)))}</script></html>`,
);

console.log(`Email previews: ${output}/index.html`);
