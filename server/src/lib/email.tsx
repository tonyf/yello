import { Resend } from "resend";
import { VerificationEmail } from "@/lib/emails/verification-email";

export const resend = new Resend(process.env.RESEND_API_KEY);

export const sendVerificationEmail = async (email: string, url: string) => {
	void resend.emails.send({
		from: process.env.RESEND_FROM_EMAIL!,
		to: [email],
		subject: "Verify your email address",
		react: <VerificationEmail email={email} verificationUrl={url} />,
	});
};

export const sendEmail = async (email: string, subject: string, text: string) => {
	void resend.emails.send({
		from: process.env.RESEND_FROM_EMAIL!,
		to: [email],
		subject: subject,
		text: text,
	});
};
