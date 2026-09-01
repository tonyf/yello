import { CollaboratorInviteEmail } from "@server/infra/email/templates/collaborator-invite-email";
import { ConnectionRequestEmail } from "@server/infra/email/templates/connection-request-email";
import { ResetPasswordEmail } from "@server/infra/email/templates/reset-password-email";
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
