import { CollaboratorInviteEmail } from "@server/infra/email/templates/collaborator-invite-email";
import { ContactRequestEmail } from "@server/infra/email/templates/contact-request-email";
import { PiiShareEmail } from "@server/infra/email/templates/pii-share-email";
import { ResetPasswordEmail } from "@server/infra/email/templates/reset-password-email";
import { SignupInviteEmail } from "@server/infra/email/templates/signup-invite-email";
import { VerificationEmail } from "@server/infra/email/templates/verification-email";
import { Resend } from "resend";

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

export const sendVerificationEmail = async (email: string, url: string) => {
	const { error } = await getResend().emails.send({
		from: getFromEmail(),
		to: [email],
		subject: "Verify your email address",
		react: <VerificationEmail email={email} verificationUrl={url} />,
	});
	const errorMessage = getResendErrorMessage(error);
	if (errorMessage) {
		throw new Error(`Failed to send verification email through Resend: ${errorMessage}`);
	}
};

export const sendResetPasswordEmail = async (email: string, resetUrl: string) => {
	const { error } = await getResend().emails.send({
		from: getFromEmail(),
		to: [email],
		subject: "Reset your Yello password",
		react: <ResetPasswordEmail email={email} resetUrl={resetUrl} />,
	});
	const errorMessage = getResendErrorMessage(error);
	if (errorMessage) {
		throw new Error(`Failed to send password reset email through Resend: ${errorMessage}`);
	}
};

export const sendContactRequestEmail = async (
	email: string,
	input: {
		sourceAgentName: string;
		targetAgentName: string;
		dashboardUrl: string;
		kind: "incoming" | "send-approval";
	},
) => {
	const subject =
		input.kind === "incoming"
			? `${input.sourceAgentName} sent a contact request to ${input.targetAgentName}`
			: `Approval needed: ${input.sourceAgentName} wants to contact ${input.targetAgentName}`;
	const { error } = await getResend().emails.send({
		from: getFromEmail(),
		to: [email],
		subject,
		react: (
			<ContactRequestEmail
				sourceAgentName={input.sourceAgentName}
				targetAgentName={input.targetAgentName}
				dashboardUrl={input.dashboardUrl}
				kind={input.kind}
			/>
		),
	});
	const errorMessage = getResendErrorMessage(error);
	if (errorMessage) {
		throw new Error(`Failed to send contact request email through Resend: ${errorMessage}`);
	}
};

export const sendPiiShareEmail = async (
	email: string,
	input: {
		agentName: string;
		contactName: string;
		previews: { category: string; preview: string }[];
		context?: string | null;
		dashboardUrl: string;
	},
) => {
	const { error } = await getResend().emails.send({
		from: getFromEmail(),
		to: [email],
		subject: `Approval needed: ${input.agentName} wants to share data with ${input.contactName}`,
		react: (
			<PiiShareEmail
				agentName={input.agentName}
				contactName={input.contactName}
				previews={input.previews}
				context={input.context}
				dashboardUrl={input.dashboardUrl}
			/>
		),
	});
	const errorMessage = getResendErrorMessage(error);
	if (errorMessage) {
		throw new Error(`Failed to send PII share email through Resend: ${errorMessage}`);
	}
};

export const sendSignupInviteEmail = async (email: string, inviteUrl: string, inviterName: string) => {
	const { error } = await getResend().emails.send({
		from: getFromEmail(),
		to: [email],
		subject: `${inviterName} invited you to Yello`,
		react: <SignupInviteEmail email={email} inviteUrl={inviteUrl} inviterName={inviterName} />,
	});
	const errorMessage = getResendErrorMessage(error);
	if (errorMessage) {
		throw new Error(`Failed to send signup invite email through Resend: ${errorMessage}`);
	}
};

export const sendCollaboratorInviteEmail = async (email: string, input: { inviterName: string; inviteUrl: string }) => {
	const { error } = await getResend().emails.send({
		from: getFromEmail(),
		to: [email],
		subject: `${input.inviterName} invited you to collaborate on Yello`,
		react: <CollaboratorInviteEmail inviterName={input.inviterName} inviteUrl={input.inviteUrl} />,
	});
	const errorMessage = getResendErrorMessage(error);
	if (errorMessage) {
		throw new Error(`Failed to send collaborator invite email through Resend: ${errorMessage}`);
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
