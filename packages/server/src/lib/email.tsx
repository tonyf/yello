import { Resend } from "resend";
import { VerificationEmail } from "@/lib/emails/verification-email";

export const resend = new Resend(process.env.RESEND_API_KEY);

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
	const { error } = await resend.emails.send({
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

export const sendEmail = async (email: string, subject: string, text: string) => {
	const { error } = await resend.emails.send({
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
