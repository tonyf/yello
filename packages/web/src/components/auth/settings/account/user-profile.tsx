import {
	fieldsWithModelValues,
	getAdditionalFieldDefaultValues,
	getAdditionalFieldSubmitValues,
	validateStringLength,
} from "@better-auth-ui/core";
import type { UsernameAuthClient } from "@better-auth-ui/core/plugins/username";
import { useAuth, useUpdateUser } from "@better-auth-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { Card, CardHeader, CardTitle, CardContent, CardFooter } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient as appAuthClient } from "@/lib/auth-client";
import { queryKeys } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { getAuthAdditionalFieldValidators, isAuthFormFieldInvalid, useAuthForm } from "../../auth-form";
import { ChangeAvatar } from "./change-avatar";

export type UserProfileProps = {
	className?: string;
};

/**
 * Render a profile card that lets the authenticated user view and update their display name, username, and avatar.
 *
 * @param className - Optional additional CSS class names applied to the card container
 * @returns A JSX element containing the profile card with avatar upload and editable name/username fields
 */
export function UserProfile({ className }: UserProfileProps) {
	const { additionalFields, authClient, avatar, localization, profile } = useAuth<UsernameAuthClient>();
	// Use the dashboard session, which includes the live username claims.
	const { data: session } = appAuthClient.useSession();
	const queryClient = useQueryClient();
	const previousModel = useRef<string | null>(null);

	const { mutateAsync: updateUser, isPending } = useUpdateUser(authClient, {
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: queryKeys.profiles.all() });
			toast.success(localization.settings.profileUpdatedSuccess);
		},
	});

	const profileFields = useMemo(
		() => additionalFields?.filter((field) => field.profile !== false) ?? [],
		[additionalFields],
	);
	const hasProfileFields = profile.name || profileFields.some((field) => field.inputType !== "hidden");
	const form = useAuthForm({
		defaultValues: {
			additionalFields: getAdditionalFieldDefaultValues(profileFields),
			name: "",
		},
		onSubmit: async ({ value }) => {
			await updateUser({
				...(profile.name && { name: value.name }),
				...getAdditionalFieldSubmitValues(profileFields, value.additionalFields),
			});
		},
	});

	useEffect(() => {
		if (!session) return;
		const values = {
			additionalFields: getAdditionalFieldDefaultValues(
				fieldsWithModelValues(profileFields, session.user as Record<string, unknown>),
			),
			name: session.user.name,
		};
		const model = JSON.stringify(values);
		if (model === previousModel.current) return;
		previousModel.current = model;
		form.reset(values);
	}, [form, profileFields, session]);

	if (!avatar.enabled && !hasProfileFields) return null;

	return (
		<div>
			<form.AppForm>
				<form.AuthFormRoot>
					<Card className={cn(className)}>
						<CardHeader>
							<CardTitle>
								<h2>{localization.settings.userProfile}</h2>
							</CardTitle>
						</CardHeader>
						<CardContent>
							<FieldGroup>
								<ChangeAvatar />

								{profile.name && (
									<form.AppField
										name="name"
										validators={{
											onChange: ({ value }) =>
												validateStringLength(value, {
													requiredMessage: localization.auth.fieldRequired,
													trim: true,
												}),
										}}
									>
										{(field) => {
											const isInvalid = isAuthFormFieldInvalid(field.state.meta);

											return (
												<Field data-invalid={isInvalid}>
													<FieldLabel htmlFor="name">{localization.auth.name}</FieldLabel>

													{session ? (
														<Input
															id="name"
															name={field.name}
															autoComplete="name"
															placeholder={localization.auth.name}
															disabled={isPending}
															value={field.state.value}
															onBlur={field.handleBlur}
															onChange={(event) => field.handleChange(event.target.value)}
															aria-invalid={isInvalid}
														/>
													) : (
														<Skeleton>
															<Input className="invisible" />
														</Skeleton>
													)}

													<field.AuthFormFieldError />
												</Field>
											);
										}}
									</form.AppField>
								)}

								{profileFields.map((configuredField) => {
									if (!session) {
										if (configuredField.inputType === "hidden") {
											return null;
										}

										return (
											<Skeleton key={configuredField.name}>
												<Input className="invisible" />
											</Skeleton>
										);
									}

									return (
										<form.AppField
											key={configuredField.name}
											name={`additionalFields.${configuredField.name}`}
											validators={getAuthAdditionalFieldValidators(
												configuredField,
												localization.auth.fieldRequired,
											)}
										>
											{(field) => (
												<field.AuthFormAdditionalField field={configuredField} isPending={isPending} />
											)}
										</form.AppField>
									);
								})}
							</FieldGroup>
						</CardContent>

						{hasProfileFields && (
							<CardFooter>
								<form.AuthFormSubmitButton size="sm" disabled={isPending || !session}>
									{localization.settings.saveChanges}
								</form.AuthFormSubmitButton>
							</CardFooter>
						)}
					</Card>
				</form.AuthFormRoot>
			</form.AppForm>
		</div>
	);
}
