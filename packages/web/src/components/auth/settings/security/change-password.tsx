import { getViewURL, isPasswordCompromisedError } from "@better-auth-ui/core";
import {
	useAuth,
	useChangePassword,
	useFetchOptions,
	useListAccounts,
	useRequestPasswordReset,
	useSession,
} from "@better-auth-ui/react";
import { type SyntheticEvent, useState } from "react";
import { toast } from "sonner";
import { PasswordVisibilityToggle } from "@/components/auth/password-visibility-toggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { OpenEmailButton } from "../../open-email-button";
import { PasswordStrengthMeter } from "../../password-strength-meter";

export type ChangePasswordProps = {
	className?: string;
};

/**
 * Render a card form for changing the authenticated user's password.
 *
 * When the user has a credential account, displays fields for current password,
 * new password, and optionally confirm password. When the user only has social
 * accounts, displays a prompt to set a password via the reset flow.
 *
 * @returns A JSX element containing the change-password or set-password card
 */
export function ChangePassword({ className }: ChangePasswordProps) {
	const { authClient, emailAndPassword, localization } = useAuth();
	const { data: session } = useSession(authClient);
	const { data: accounts, isPending: isAccountsPending } = useListAccounts(authClient);

	const hasCredentialAccount = accounts?.some((account) => account.providerId === "credential");

	if (!isAccountsPending && !hasCredentialAccount) {
		return <SetPassword className={className} />;
	}

	return (
		<ChangePasswordForm
			className={className}
			emailAndPassword={emailAndPassword}
			localization={localization}
			session={isAccountsPending ? undefined : session}
		/>
	);
}

function SetPassword({ className }: { className?: string }) {
	const { authClient, basePaths, baseURL, localization, plugins, viewPaths } = useAuth();
	const { data: session } = useSession(authClient);
	const { fetchOptions, resetFetchOptions } = useFetchOptions();
	const [sentEmail, setSentEmail] = useState("");

	const { mutate: requestPasswordReset, isPending } = useRequestPasswordReset(authClient, {
		onError: () => {
			resetFetchOptions();
		},
		onSuccess: (_data, { email }) => {
			setSentEmail(email);
		},
	});

	const Captcha = plugins.find((plugin) => plugin.captchaComponent)?.captchaComponent;

	const handleSetPassword = () => {
		if (!session) return;

		requestPasswordReset({
			email: session.user.email,
			redirectTo: getViewURL(baseURL, basePaths.auth, viewPaths.auth.resetPassword),
			fetchOptions,
		});
	};

	return (
		<div>
			<h2 className="text-sm font-semibold mb-3">{localization.settings.changePassword}</h2>

			<Card className={cn(className)}>
				<CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
					<div>
						<p className="text-sm font-medium leading-tight">{localization.settings.setPassword}</p>

						<p className="text-muted-foreground text-xs mt-0.5">{localization.settings.setPasswordDescription}</p>
					</div>

					{sentEmail ? (
						<div className="flex flex-col gap-3 items-start sm:items-end">
							<output className="block text-sm">
								{localization.auth.resetLinkSentTo.replace("{{email}}", sentEmail)}
							</output>

							<OpenEmailButton email={sentEmail} className="w-auto" />
						</div>
					) : (
						<div className="flex flex-col gap-3 items-start sm:items-end">
							{Captcha && <div>{Captcha}</div>}

							<Button size="sm" disabled={isPending || !session?.user.email} onClick={handleSetPassword}>
								{isPending && <Spinner />}

								{localization.auth.sendResetLink}
							</Button>
						</div>
					)}
				</CardContent>
			</Card>
		</div>
	);
}

function ChangePasswordForm({
	className,
	emailAndPassword,
	localization,
	session,
}: {
	className?: string;
	emailAndPassword: ReturnType<typeof useAuth>["emailAndPassword"];
	localization: ReturnType<typeof useAuth>["localization"];
	session: ReturnType<typeof useSession>["data"];
}) {
	const { authClient } = useAuth();
	const [currentPassword, setCurrentPassword] = useState("");
	const [newPassword, setNewPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");

	const { mutate: changePassword, isPending } = useChangePassword(authClient, {
		onError: (error) => {
			// The haveIBeenPwned plugin rejects on the password itself, so it
			// belongs against the field rather than in a toast.
			if (isPasswordCompromisedError(error)) {
				setFieldErrors((prev) => ({
					...prev,
					newPassword: localization.auth.passwordCompromised,
				}));
			}

			setCurrentPassword("");
			setNewPassword("");
			setConfirmPassword("");
		},
		onSuccess: () => {
			setCurrentPassword("");
			setNewPassword("");
			setConfirmPassword("");
			toast.success(localization.settings.changePasswordSuccess);
		},
	});

	const [fieldErrors, setFieldErrors] = useState<{
		currentPassword?: string;
		newPassword?: string;
		confirmPassword?: string;
	}>({});

	const handleSubmit = (e: SyntheticEvent<HTMLFormElement>) => {
		e.preventDefault();

		if (emailAndPassword.confirmPassword && newPassword !== confirmPassword) {
			setCurrentPassword("");
			setNewPassword("");
			setConfirmPassword("");
			toast.error(localization.auth.passwordsDoNotMatch);

			return;
		}

		changePassword({
			currentPassword,
			newPassword,
			revokeOtherSessions: true,
		});
	};

	return (
		<div>
			<h2 className="text-sm font-semibold mb-3">{localization.settings.changePassword}</h2>

			<form onSubmit={handleSubmit}>
				<Card className={cn(className)}>
					<CardContent className="flex flex-col gap-4">
						<ChangePasswordInput
							name="currentPassword"
							label={localization.settings.currentPassword}
							placeholder={localization.settings.currentPasswordPlaceholder}
							value={currentPassword}
							error={fieldErrors.currentPassword}
							ready={!!session}
							disabled={isPending}
							autoComplete="current-password"
							showTitle
							onValueChange={(value) => {
								setCurrentPassword(value);
								setFieldErrors((previous) => ({ ...previous, currentPassword: undefined }));
							}}
							onError={(message) => setFieldErrors((previous) => ({ ...previous, currentPassword: message }))}
						/>

						<ChangePasswordInput
							name="newPassword"
							label={localization.auth.newPassword}
							placeholder={localization.auth.newPasswordPlaceholder}
							value={newPassword}
							error={fieldErrors.newPassword}
							ready={!!session}
							disabled={isPending}
							autoComplete="new-password"
							minLength={emailAndPassword.minPasswordLength}
							maxLength={emailAndPassword.maxPasswordLength}
							onValueChange={(value) => {
								setNewPassword(value);
								setFieldErrors((previous) => ({ ...previous, newPassword: undefined }));
							}}
							onError={(message) => setFieldErrors((previous) => ({ ...previous, newPassword: message }))}
						>
							<PasswordStrengthMeter password={newPassword} />
						</ChangePasswordInput>

						{emailAndPassword.confirmPassword && (
							<ChangePasswordInput
								name="confirmPassword"
								label={localization.auth.confirmPassword}
								placeholder={localization.auth.confirmPasswordPlaceholder}
								value={confirmPassword}
								error={fieldErrors.confirmPassword}
								ready={!!session}
								disabled={isPending}
								autoComplete="new-password"
								minLength={emailAndPassword.minPasswordLength}
								maxLength={emailAndPassword.maxPasswordLength}
								onValueChange={(value) => {
									setConfirmPassword(value);
									setFieldErrors((previous) => ({ ...previous, confirmPassword: undefined }));
								}}
								onError={(message) => setFieldErrors((previous) => ({ ...previous, confirmPassword: message }))}
							/>
						)}
					</CardContent>

					<CardFooter>
						<Button type="submit" size="sm" disabled={isPending || !session}>
							{isPending && <Spinner />}

							{localization.settings.updatePassword}
						</Button>
					</CardFooter>
				</Card>
			</form>
		</div>
	);
}

function ChangePasswordInput({
	name,
	label,
	placeholder,
	value,
	error,
	ready,
	disabled,
	autoComplete,
	minLength,
	maxLength,
	onValueChange,
	onError,
	showTitle,
	children,
}: {
	name: string;
	label: string;
	placeholder: string;
	value: string;
	error?: string;
	ready: boolean;
	disabled: boolean;
	autoComplete: string;
	minLength?: number;
	maxLength?: number;
	onValueChange: (value: string) => void;
	onError: (message: string) => void;
	showTitle?: boolean;
	children?: React.ReactNode;
}) {
	const [visible, setVisible] = useState(false);

	return (
		<Field data-invalid={!!error}>
			<FieldLabel htmlFor={name}>{label}</FieldLabel>
			{ready ? (
				<InputGroup>
					<InputGroupInput
						id={name}
						name={name}
						type={visible ? "text" : "password"}
						autoComplete={autoComplete}
						placeholder={placeholder}
						value={value}
						onChange={(event) => onValueChange(event.currentTarget.value)}
						minLength={minLength}
						maxLength={maxLength}
						disabled={disabled}
						required
						onInvalid={(event) => {
							event.preventDefault();
							onError(event.currentTarget.validationMessage);
						}}
						aria-invalid={!!error}
					/>
					<InputGroupAddon align="inline-end">
						<PasswordVisibilityToggle
							visible={visible}
							onToggle={() => setVisible(!visible)}
							showTitle={showTitle}
						/>
					</InputGroupAddon>
				</InputGroup>
			) : (
				<Skeleton>
					<Input className="invisible" />
				</Skeleton>
			)}
			<FieldError>{error}</FieldError>
			{children}
		</Field>
	);
}
