import { authMutationKeys, getAuthLinkURL, isPasswordCompromisedError } from "@better-auth-ui/core";
import { AuthPrompts, useAuth, useFetchOptions, useSignUpEmail } from "@better-auth-ui/react";
import { useIsMutating } from "@tanstack/react-query";
import { Eye, EyeOff } from "lucide-react";
import { type SyntheticEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { PasswordStrengthMeter } from "./password-strength-meter";
import { ProviderButtons, type SocialLayout } from "./provider-buttons";

export type SignUpProps = {
	className?: string;
	socialLayout?: SocialLayout;
	socialPosition?: "top" | "bottom";
	/**
	 * Runs instead of the post-sign-up redirect, but only when the sign-up
	 * created an immediately usable session. Email verification still takes
	 * priority, and social sign-ups are unaffected.
	 */
	onSignUpSuccess?: () => void;
};

/** Create credentials; name and username are collected after the first sign-in. */
export function SignUp({ className, socialLayout, socialPosition = "bottom", onSignUpSuccess }: SignUpProps) {
	const {
		authClient,
		basePaths,
		emailAndPassword,
		localization,
		plugins,
		redirectTo,
		socialProviders,
		viewPaths,
		navigate,
		Link,
	} = useAuth();

	const { fetchOptions, resetFetchOptions } = useFetchOptions();

	const [password, setPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");

	const { mutate: signUpEmail, isPending: signUpEmailPending } = useSignUpEmail(authClient, {
		onError: (error) => {
			// The haveIBeenPwned plugin rejects on the password itself,
			// so it belongs against the field rather than in a toast.
			if (isPasswordCompromisedError(error)) {
				setFieldErrors((prev) => ({
					...prev,
					password: localization.auth.passwordCompromised,
				}));
			}

			setPassword("");
			setConfirmPassword("");
			resetFetchOptions();
		},
		onSuccess: (_data, { email }) => {
			if (emailAndPassword?.requireEmailVerification) {
				sessionStorage.setItem("better-auth-ui.verify-email", email);
				navigate({
					to: getAuthLinkURL(`${basePaths.auth}/${viewPaths.auth.verifyEmail}`, redirectTo),
				});
			} else if (onSignUpSuccess) {
				onSignUpSuccess();
			} else {
				navigate({ to: redirectTo });
			}
		},
	});

	const signInMutating = useIsMutating({
		mutationKey: authMutationKeys.signIn.all,
	});
	const signUpMutating = useIsMutating({
		mutationKey: authMutationKeys.signUp.all,
	});
	const isPending = signUpEmailPending || signInMutating + signUpMutating > 0;

	const Captcha = plugins.find((plugin) => plugin.captchaComponent)?.captchaComponent;

	const [isPasswordVisible, setIsPasswordVisible] = useState(false);
	const [isConfirmPasswordVisible, setIsConfirmPasswordVisible] = useState(false);

	const [fieldErrors, setFieldErrors] = useState<{
		email?: string;
		password?: string;
		confirmPassword?: string;
	}>({});

	const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (isPending) return;

		const formData = new FormData(e.currentTarget);
		const email = formData.get("email") as string;

		if (emailAndPassword?.confirmPassword && password !== confirmPassword) {
			setFieldErrors((prev) => ({ ...prev, confirmPassword: localization.auth.passwordsDoNotMatch }));
			e.currentTarget.querySelector<HTMLInputElement>("#confirmPassword")?.focus();
			return;
		}

		signUpEmail({
			name: "",
			callbackURL: redirectTo,
			email,
			password,
			fetchOptions,
		});
	};

	const showSeparator = emailAndPassword?.enabled && socialProviders && socialProviders.length > 0;

	return (
		<Card className={cn("w-full max-w-sm", className)}>
			<AuthPrompts view="signUp" />
			<CardHeader>
				<CardTitle className="text-xl font-semibold">{localization.auth.signUp}</CardTitle>
			</CardHeader>

			<CardContent>
				<div className="flex flex-col gap-6">
					{socialPosition === "top" && (
						<>
							{socialProviders && socialProviders.length > 0 && (
								<ProviderButtons socialLayout={socialLayout} view="signUp" />
							)}

							{showSeparator && (
								<FieldSeparator className="*:data-[slot=field-separator-content]:bg-card flex items-center">
									{localization.auth.or}
								</FieldSeparator>
							)}
						</>
					)}

					{emailAndPassword?.enabled && (
						<form onSubmit={handleSubmit}>
							<FieldGroup>
								<Field data-invalid={!!fieldErrors.email}>
									<FieldLabel htmlFor="email">{localization.auth.email}</FieldLabel>

									<Input
										id="email"
										name="email"
										type="email"
										autoComplete="email"
										placeholder={localization.auth.emailPlaceholder}
										required
										disabled={isPending}
										onChange={() => {
											setFieldErrors((prev) => ({
												...prev,
												email: undefined,
											}));
										}}
										onInvalid={(e) => {
											e.preventDefault();
											if (isPending) return;
											const el = e.target as HTMLInputElement;
											const msg = el.validity.valueMissing
												? localization.auth.fieldRequired
												: localization.auth.invalidEmail;

											setFieldErrors((prev) => ({
												...prev,
												email: msg,
											}));
										}}
										aria-invalid={!!fieldErrors.email}
									/>

									<FieldError>{fieldErrors.email}</FieldError>
								</Field>

								<Field data-invalid={!!fieldErrors.password}>
									<FieldLabel htmlFor="password">{localization.auth.password}</FieldLabel>

									<InputGroup>
										<InputGroupInput
											id="password"
											name="password"
											type={isPasswordVisible ? "text" : "password"}
											autoComplete="new-password"
											value={password}
											onChange={(e) => {
												setPassword(e.target.value);
												setFieldErrors((prev) => ({
													...prev,
													password: undefined,
												}));
											}}
											placeholder={localization.auth.passwordPlaceholder}
											required
											minLength={emailAndPassword?.minPasswordLength}
											maxLength={emailAndPassword?.maxPasswordLength}
											disabled={isPending}
											onInvalid={(e) => {
												e.preventDefault();
												if (isPending) return;
												const el = e.target as HTMLInputElement;
												const min = emailAndPassword?.minPasswordLength;
												const max = emailAndPassword?.maxPasswordLength;
												const msg = el.validity.valueMissing
													? localization.auth.fieldRequired
													: el.validity.tooShort
														? localization.auth.tooShort.replace("{{min}}", String(min))
														: localization.auth.tooLong.replace("{{max}}", String(max));

												setFieldErrors((prev) => ({
													...prev,
													password: msg,
												}));
											}}
											aria-invalid={!!fieldErrors.password}
										/>

										<InputGroupAddon align="inline-end">
											<InputGroupButton
												size="icon-xs"
												aria-label={
													isPasswordVisible
														? localization.auth.hidePassword
														: localization.auth.showPassword
												}
												title={
													isPasswordVisible
														? localization.auth.hidePassword
														: localization.auth.showPassword
												}
												onClick={() => {
													setIsPasswordVisible((visible) => !visible);
												}}
											>
												{isPasswordVisible ? <EyeOff /> : <Eye />}
											</InputGroupButton>
										</InputGroupAddon>
									</InputGroup>

									<FieldError>{fieldErrors.password}</FieldError>

									<PasswordStrengthMeter password={password} />
								</Field>

								{emailAndPassword?.confirmPassword && (
									<Field data-invalid={!!fieldErrors.confirmPassword}>
										<FieldLabel htmlFor="confirmPassword">{localization.auth.confirmPassword}</FieldLabel>

										<InputGroup>
											<InputGroupInput
												id="confirmPassword"
												name="confirmPassword"
												type={isConfirmPasswordVisible ? "text" : "password"}
												autoComplete="new-password"
												value={confirmPassword}
												onChange={(e) => {
													setConfirmPassword(e.target.value);

													setFieldErrors((prev) => ({
														...prev,
														confirmPassword: undefined,
													}));
												}}
												placeholder={localization.auth.confirmPasswordPlaceholder}
												required
												minLength={emailAndPassword?.minPasswordLength}
												maxLength={emailAndPassword?.maxPasswordLength}
												disabled={isPending}
												onInvalid={(e) => {
													e.preventDefault();
													if (isPending) return;
													const el = e.target as HTMLInputElement;
													const min = emailAndPassword?.minPasswordLength;
													const max = emailAndPassword?.maxPasswordLength;
													const msg = el.validity.valueMissing
														? localization.auth.fieldRequired
														: el.validity.tooShort
															? localization.auth.tooShort.replace("{{min}}", String(min))
															: localization.auth.tooLong.replace("{{max}}", String(max));

													setFieldErrors((prev) => ({
														...prev,
														confirmPassword: msg,
													}));
												}}
												aria-invalid={!!fieldErrors.confirmPassword}
											/>

											<InputGroupAddon align="inline-end">
												<InputGroupButton
													size="icon-xs"
													aria-label={
														isConfirmPasswordVisible
															? localization.auth.hidePassword
															: localization.auth.showPassword
													}
													title={
														isConfirmPasswordVisible
															? localization.auth.hidePassword
															: localization.auth.showPassword
													}
													onClick={() => setIsConfirmPasswordVisible((visible) => !visible)}
												>
													{isConfirmPasswordVisible ? <EyeOff /> : <Eye />}
												</InputGroupButton>
											</InputGroupAddon>
										</InputGroup>

										<FieldError>{fieldErrors.confirmPassword}</FieldError>
									</Field>
								)}

								{Captcha && <div className="flex justify-center">{Captcha}</div>}

								<div className="flex flex-col gap-3">
									<Button type="submit" disabled={isPending}>
										{signUpEmailPending && <Spinner />}

										{localization.auth.signUp}
									</Button>

									{plugins.flatMap((plugin) =>
										(plugin.authButtons ?? []).map((AuthButton, index) => (
											<AuthButton key={`${plugin.id}-${index.toString()}`} view="signUp" />
										)),
									)}
								</div>
							</FieldGroup>
						</form>
					)}

					{socialPosition === "bottom" && (
						<>
							{showSeparator && (
								<FieldSeparator className="*:data-[slot=field-separator-content]:bg-card flex items-center">
									{localization.auth.or}
								</FieldSeparator>
							)}

							{socialProviders && socialProviders.length > 0 && (
								<ProviderButtons socialLayout={socialLayout} view="signUp" />
							)}
						</>
					)}
				</div>

				{emailAndPassword?.enabled && (
					<div className="flex flex-col gap-3 items-center w-full mt-4">
						<FieldDescription className="text-center">
							{localization.auth.alreadyHaveAnAccount}{" "}
							<Link
								href={getAuthLinkURL(`${basePaths.auth}/${viewPaths.auth.signIn}`, redirectTo)}
								className="underline underline-offset-4"
							>
								{localization.auth.signIn}
							</Link>
						</FieldDescription>
					</div>
				)}
			</CardContent>
		</Card>
	);
}
