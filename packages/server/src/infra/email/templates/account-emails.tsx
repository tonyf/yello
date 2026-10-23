import { Img } from "@react-email/components";
import { EmailDetail, EmailText, YelloEmail } from "./yello-email";

type AccountEmailProps = { email: string; url: string };

export function EmailVerificationEmail({ email, url }: AccountEmailProps) {
	return (
		<YelloEmail
			title="Verify your email"
			preview="One more step to make yourself at home on Yello."
			action={{ label: "Verify email", url }}
			notice="If you didn't create a Yello account, you can ignore this email."
		>
			<EmailText>
				Welcome to Yello. Verify <strong>{email}</strong> to finish setting up your account.
			</EmailText>
			<EmailDetail>
				This link expires in 1 hour. After verification, sign in to choose your name and username.
			</EmailDetail>
		</YelloEmail>
	);
}

export function MagicLinkEmail({ email, url }: AccountEmailProps) {
	return (
		<YelloEmail
			title="Sign in to Yello"
			preview="Your sign-in link for Yello."
			action={{ label: "Sign in", url }}
			notice="If you didn't ask to sign in, you can ignore this email."
		>
			<EmailText>
				Use this link to sign in to Yello as <strong>{email}</strong>. If you don't have an account yet, it creates
				one.
			</EmailText>
			<EmailDetail>This link expires in 10 minutes and works once.</EmailDetail>
		</YelloEmail>
	);
}

export function ResetPasswordEmail({ email, url }: AccountEmailProps) {
	return (
		<YelloEmail
			title="Reset your password"
			preview="Choose a new password for your Yello account."
			action={{ label: "Reset password", url }}
			notice="If you didn't request a password reset, you can ignore this email. Your password won't change."
		>
			<EmailText>
				We received a password reset request for your Yello account, <strong>{email}</strong>.
			</EmailText>
			<EmailDetail>Use the link below to choose a new password. It expires in 1 hour.</EmailDetail>
		</YelloEmail>
	);
}

export function ChangeEmailConfirmationEmail({
	currentEmail,
	newEmail,
	url,
}: {
	currentEmail: string;
	newEmail: string;
	url: string;
}) {
	return (
		<YelloEmail
			title="Confirm your email change"
			preview="Approve the new email address for your Yello account."
			action={{ label: "Approve email change", url }}
			notice="If you didn't request this change, ignore this email. Your current email address will stay the same."
		>
			<EmailText>
				You requested to change your Yello email address from <strong>{currentEmail}</strong> to{" "}
				<strong>{newEmail}</strong>.
			</EmailText>
			<EmailText>Approve the change to continue. You'll then verify your new address.</EmailText>
		</YelloEmail>
	);
}

export function DeleteAccountVerificationEmail({ email, url }: AccountEmailProps) {
	return (
		<YelloEmail
			title="Confirm account deletion"
			preview="Confirm the request to permanently delete your Yello account."
			action={{ label: "Confirm account deletion", url }}
			notice="If you didn't request this, don't confirm. Your Yello account will stay active."
		>
			<EmailText>
				We received a request to permanently delete the Yello account for <strong>{email}</strong>.
			</EmailText>
			<EmailText>This action can't be undone. Confirm only if you're ready to delete your account.</EmailText>
			<EmailDetail>This link expires in 24 hours.</EmailDetail>
		</YelloEmail>
	);
}

export function PasswordChangedEmail({
	email,
	secureAccountURL,
	timestamp,
}: {
	email: string;
	secureAccountURL: string;
	timestamp: string;
}) {
	return (
		<YelloEmail
			title="Your password was changed"
			preview="A security update for your Yello account."
			action={{ label: "Review account security", url: secureAccountURL }}
			notice="If you made this change, no action is needed."
		>
			<EmailText>
				The password for your Yello account, <strong>{email}</strong>, was changed.
			</EmailText>
			<EmailDetail>Changed at {new Date(timestamp).toUTCString()}.</EmailDetail>
			<EmailText>If this wasn't you, reset your password right away and review your active sessions.</EmailText>
		</YelloEmail>
	);
}

export function OrganizationInvitationEmail({
	email,
	inviterName,
	inviterEmail,
	organizationName,
	organizationLogoURL,
	membershipRole,
	url,
}: {
	email: string;
	inviterName: string;
	inviterEmail: string;
	organizationName: string;
	organizationLogoURL?: string;
	membershipRole: string;
	url: string;
}) {
	return (
		<YelloEmail
			title={`Join ${organizationName}`}
			preview={`${inviterName} invited you to ${organizationName} on Yello.`}
			action={{ label: "View invitation", url }}
			notice="If you weren't expecting this invitation, you can ignore this email."
		>
			{organizationLogoURL && (
				<Img
					src={organizationLogoURL}
					alt={`${organizationName} logo`}
					width="48"
					height="48"
					style={{ borderRadius: "12px", marginBottom: "20px" }}
				/>
			)}
			<EmailText>
				<strong>{inviterName}</strong> ({inviterEmail}) invited you to join <strong>{organizationName}</strong> on
				Yello as a <strong>{membershipRole}</strong>.
			</EmailText>
			<EmailDetail>This invitation is for {email}. Sign in with this address to review it.</EmailDetail>
		</YelloEmail>
	);
}

export function ExistingAccountEmail({ email, url }: AccountEmailProps) {
	return (
		<YelloEmail
			title="You're already part of Yello"
			preview="Sign in to your existing Yello account."
			action={{ label: "Sign in to Yello", url }}
			notice="If this wasn't you, you can ignore this email. No account details were shared."
		>
			<EmailText>
				Someone tried to create a Yello account with <strong>{email}</strong>, but this address already has an
				account.
			</EmailText>
			<EmailText>
				Sign in to pick up where you left off. If you forgot your password, choose “Forgot your password?” on the
				sign-in page.
			</EmailText>
		</YelloEmail>
	);
}

export function MessageEmail({ subject, text }: { subject: string; text: string }) {
	return (
		<YelloEmail title={subject} preview={subject}>
			<EmailText>
				<span style={{ whiteSpace: "pre-line" }}>{text}</span>
			</EmailText>
		</YelloEmail>
	);
}
