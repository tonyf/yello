import { ConnectionRequestEmail, LinkConnectionEmail } from "@server/infra/email/templates/connection-request-email";
import type { ReactElement } from "react";
import { render, toPlainText } from "react-email";
import { Resend } from "resend";
import { z } from "zod";
import {
	ChangeEmailConfirmationEmail,
	DeleteAccountVerificationEmail,
	EmailVerificationEmail,
	ExistingAccountEmail,
	MagicLinkEmail,
	MessageEmail,
	OrganizationInvitationEmail,
	PasswordChangedEmail,
	ResetPasswordEmail,
} from "./templates/account-emails";
import { wordmarkImages } from "./wordmark-images";

function getResend() {
	const key = process.env.RESEND_API_KEY;

	if (!key) {
		throw new Error("RESEND_API_KEY is not configured");
	}

	return new Resend(key);
}

function getFromEmail() {
	const from = process.env.RESEND_FROM_EMAIL;

	if (!from) {
		throw new Error("RESEND_FROM_EMAIL is not configured");
	}

	const address = from.match(/<([^<>]+)>/)?.[1] ?? from.trim();

	return `Yello <${address}>`;
}

function getResendErrorMessage(cause: unknown) {
	if (!cause) {
		return null;
	}

	if (cause instanceof Error) {
		return cause.message;
	}

	const parsed = z.object({ message: z.string() }).safeParse(cause);

	if (parsed.success) return parsed.data.message;

	return String(cause);
}

async function sendReactEmail(
	email: string,
	subject: string,
	react: ReactElement,
	options?: { idempotencyKey?: string },
) {
	const html = await render(react);

	const { error } = await getResend().emails.send(
		{
			from: getFromEmail(),
			to: [email],
			subject,
			html,
			text: toPlainText(html),
			attachments: wordmarkImages.map((image) => ({
				filename: `${image.contentId}.png`,
				content: image.base64,
				contentType: "image/png",
				contentId: image.contentId,
			})),
		},
		options,
	);

	const errorMessage = getResendErrorMessage(error);

	if (errorMessage) {
		throw new Error(`Failed to send "${subject}" email through Resend: ${errorMessage}`);
	}
}

export const sendVerificationEmail = async (email: string, url: string) => {
	await sendReactEmail(email, "Verify your email address", <EmailVerificationEmail email={email} url={url} />);
};

export const sendMagicLinkEmail = async (email: string, url: string) => {
	await sendReactEmail(email, "Your Yello sign-in link", <MagicLinkEmail email={email} url={url} />);
};

export const sendResetPasswordEmail = async (email: string, resetUrl: string) => {
	await sendReactEmail(email, "Reset your Yello password", <ResetPasswordEmail email={email} url={resetUrl} />);
};

export const sendChangeEmailConfirmationEmail = async (
	currentEmail: string,
	input: { newEmail: string; url: string },
) => {
	await sendReactEmail(
		currentEmail,
		"Approve your Yello email change",
		<ChangeEmailConfirmationEmail currentEmail={currentEmail} newEmail={input.newEmail} url={input.url} />,
	);
};

export const sendDeleteAccountVerificationEmail = async (email: string, url: string) => {
	await sendReactEmail(
		email,
		"Confirm your Yello account deletion",
		<DeleteAccountVerificationEmail email={email} url={url} />,
	);
};

export const sendPasswordChangedEmail = async (email: string, secureAccountURL: string) => {
	await sendReactEmail(
		email,
		"Your Yello password was changed",
		<PasswordChangedEmail email={email} secureAccountURL={secureAccountURL} timestamp={new Date().toISOString()} />,
	);
};

export const sendOrganizationInvitationEmail = async (
	email: string,
	input: {
		inviterName: string;
		inviterEmail: string;
		organizationName: string;
		organizationLogoURL?: string | null;
		role: string;
		url: string;
	},
) => {
	await sendReactEmail(
		email,
		`You're invited to ${input.organizationName}`,
		<OrganizationInvitationEmail
			email={email}
			inviterEmail={input.inviterEmail}
			inviterName={input.inviterName}
			organizationLogoURL={input.organizationLogoURL || undefined}
			organizationName={input.organizationName}
			membershipRole={input.role}
			url={input.url}
		/>,
	);
};

export const sendConnectionRequestEmail = async (
	email: string,
	input: {
		sourcePersonName: string;
		targetPersonName: string;
		proposingAgentName: string | null;
		dashboardUrl: string;
		kind: "incoming" | "send-approval";
	},
	options?: { idempotencyKey?: string },
) => {
	const subject =
		input.kind === "incoming"
			? `${input.sourcePersonName} sent you a connection request`
			: `Approval needed: ${input.proposingAgentName ?? "Your agent"} wants to connect with ${input.targetPersonName}`;

	await sendReactEmail(email, subject, <ConnectionRequestEmail {...input} />, options);
};

export const sendLinkConnectionEmail = async (
	email: string,
	input: { peerName: string; dashboardUrl: string },
	options?: { idempotencyKey?: string },
) => {
	await sendReactEmail(
		email,
		`${input.peerName} connected with you on Yello`,
		<LinkConnectionEmail {...input} />,
		options,
	);
};

export const sendExistingAccountEmail = async (email: string, url: string) => {
	await sendReactEmail(email, "You already have a Yello account", <ExistingAccountEmail email={email} url={url} />);
};

export const sendEmail = async (email: string, subject: string, text: string) => {
	await sendReactEmail(email, subject, <MessageEmail subject={subject} text={text} />);
};
