import {
	ChangeEmailConfirmationEmail,
	DeleteAccountVerificationEmail,
	EmailVerificationEmail,
	OrganizationInvitationEmail,
	PasswordChangedEmail,
	ResetPasswordEmail,
} from "@better-auth-ui/react/email";
import { ConnectionRequestEmail } from "@server/infra/email/templates/connection-request-email";
import type { ReactElement } from "react";
import { Resend } from "resend";

const APP_NAME = "Yello";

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
	return from;
}

function getResendErrorMessage(error: unknown) {
	if (!error) {
		return null;
	}
	if (error instanceof Error) {
		return error.message;
	}
	if (typeof error === "object" && "message" in error && typeof error.message === "string") {
		return error.message;
	}
	return String(error);
}

async function sendReactEmail(
	email: string,
	subject: string,
	react: ReactElement,
	options?: { idempotencyKey?: string },
) {
	const { error } = await getResend().emails.send(
		{
			from: getFromEmail(),
			to: [email],
			subject,
			react,
		},
		options,
	);
	const errorMessage = getResendErrorMessage(error);
	if (errorMessage) {
		throw new Error(`Failed to send "${subject}" email through Resend: ${errorMessage}`);
	}
}

export const sendVerificationEmail = async (email: string, url: string) => {
	await sendReactEmail(
		email,
		"Verify your email address",
		<EmailVerificationEmail appName={APP_NAME} email={email} url={url} />,
	);
};

export const sendResetPasswordEmail = async (email: string, resetUrl: string) => {
	await sendReactEmail(
		email,
		"Reset your Yello password",
		<ResetPasswordEmail appName={APP_NAME} email={email} url={resetUrl} />,
	);
};

export const sendChangeEmailConfirmationEmail = async (
	currentEmail: string,
	input: { newEmail: string; url: string },
) => {
	await sendReactEmail(
		currentEmail,
		"Approve your Yello email change",
		<ChangeEmailConfirmationEmail
			appName={APP_NAME}
			currentEmail={currentEmail}
			newEmail={input.newEmail}
			url={input.url}
		/>,
	);
};

export const sendDeleteAccountVerificationEmail = async (email: string, url: string) => {
	await sendReactEmail(
		email,
		"Confirm your Yello account deletion",
		<DeleteAccountVerificationEmail appName={APP_NAME} email={email} url={url} />,
	);
};

export const sendPasswordChangedEmail = async (email: string, secureAccountURL: string) => {
	await sendReactEmail(
		email,
		"Your Yello password was changed",
		<PasswordChangedEmail
			appName={APP_NAME}
			email={email}
			secureAccountURL={secureAccountURL}
			timestamp={new Date().toISOString()}
		/>,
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
			appName={APP_NAME}
			email={email}
			inviterEmail={input.inviterEmail}
			inviterName={input.inviterName}
			organizationLogoURL={input.organizationLogoURL || undefined}
			organizationName={input.organizationName}
			role={input.role}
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
	const { error } = await getResend().emails.send(
		{
			from: getFromEmail(),
			to: [email],
			subject,
			react: (
				<ConnectionRequestEmail
					sourcePersonName={input.sourcePersonName}
					targetPersonName={input.targetPersonName}
					proposingAgentName={input.proposingAgentName}
					dashboardUrl={input.dashboardUrl}
					kind={input.kind}
				/>
			),
		},
		options,
	);
	const errorMessage = getResendErrorMessage(error);
	if (errorMessage) {
		throw new Error(`Failed to send connection request email through Resend: ${errorMessage}`);
	}
};

export const sendEmail = async (email: string, subject: string, text: string) => {
	const { error } = await getResend().emails.send({
		from: getFromEmail(),
		to: [email],
		subject: subject,
		text: text,
	});
	const errorMessage = getResendErrorMessage(error);
	if (errorMessage) {
		throw new Error(`Failed to send email through Resend: ${errorMessage}`);
	}
};
