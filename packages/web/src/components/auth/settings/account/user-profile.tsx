"use client";

import {
	type AdditionalFieldValue,
	type AdditionalField as AdditionalFieldConfig,
	parseAdditionalFieldValue,
} from "@better-auth-ui/core";
import type { UsernameAuthClient } from "@better-auth-ui/core/plugins/username";
import { useAuth, useUpdateUser } from "@better-auth-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import { type SyntheticEvent, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { authClient as appAuthClient } from "@/lib/auth-client";
import { queryKeys } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { AdditionalField } from "../../additional-field";
import { ChangeAvatar } from "./change-avatar";

const AdditionalValue = z.union([z.string(), z.number(), z.boolean(), z.date()]).nullish().catch(undefined);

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
	const { additionalFields, authClient, localization } = useAuth<UsernameAuthClient>();
	// Use the same live session as the dashboard and onboarding, including
	// username claims that may not be in the auth UI's separate query cache.
	const { data: session } = appAuthClient.useSession();
	const queryClient = useQueryClient();

	const { mutate: updateUser, isPending } = useUpdateUser(authClient, {
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: queryKeys.profiles.all() });
			toast.success(localization.settings.profileUpdatedSuccess);
		},
	});

	const [fieldErrors, setFieldErrors] = useState<{
		name?: string;
	}>({});

	async function handleSubmit(e: SyntheticEvent<HTMLFormElement>) {
		e.preventDefault();

		const formData = new FormData(e.currentTarget);
		const name = z.string().parse(formData.get("name"));

		const additionalFieldValues: Record<string, AdditionalFieldValue | null> = {};

		for (const field of additionalFields ?? []) {
			if (field.profile === false || field.readOnly) continue;
			const value = parseAdditionalFieldValue(field, z.string().nullable().parse(formData.get(field.name)));

			if (!(await validateProfileField(field, value))) return;

			// `null` = explicit clear (forward to backend); `undefined` = omitted.
			if (value !== undefined) {
				additionalFieldValues[field.name] = value;
			}
		}

		updateUser({
			name,
			...additionalFieldValues,
		});
	}

	return (
		<div>
			<h2 className="text-sm font-semibold mb-3">{localization.settings.userProfile}</h2>

			<form onSubmit={handleSubmit}>
				<Card className={cn(className)}>
					<CardContent className="flex flex-col gap-4">
						<ChangeAvatar />

						<Field data-invalid={!!fieldErrors.name}>
							<FieldLabel htmlFor="name">{localization.auth.name}</FieldLabel>

							{session ? (
								<Input
									key={session?.user.name}
									id="name"
									name="name"
									autoComplete="name"
									defaultValue={session?.user.name}
									placeholder={localization.auth.name}
									disabled={isPending}
									required
									onChange={() => {
										setFieldErrors((prev) => ({
											...prev,
											name: undefined,
										}));
									}}
									onInvalid={(e) => {
										const inputElement = e.currentTarget;

										e.preventDefault();

										setFieldErrors((prev) => ({
											...prev,
											name: inputElement.validationMessage,
										}));
									}}
									aria-invalid={!!fieldErrors.name}
								/>
							) : (
								<Skeleton>
									<Input className="invisible" />
								</Skeleton>
							)}

							<FieldError>{fieldErrors.name}</FieldError>
						</Field>

						{additionalFields?.map((field) => {
							if (field.profile === false) return null;

							if (!session) {
								if (field.inputType === "hidden") {
									return null;
								}

								return (
									<Skeleton key={field.name}>
										<Input className="invisible" />
									</Skeleton>
								);
							}

							const value = z.object({ [field.name]: AdditionalValue }).parse(session.user)[field.name];

							// Re-mount when the session value loads so the field's
							// uncontrolled `defaultValue` reflects the latest data.
							const key = `${field.name}:${value instanceof Date ? value.toISOString() : String(value ?? "")}`;

							return (
								<AdditionalField
									key={key}
									name={field.name}
									field={{
										...field,
										// `defaultValue` is sign-up-only; on the profile we
										// always seed from the session.
										defaultValue: value,
									}}
									isPending={isPending}
								/>
							);
						})}
					</CardContent>

					<CardFooter>
						<Button type="submit" size="sm" disabled={isPending || !session}>
							{isPending && <Spinner />}

							{localization.settings.saveChanges}
						</Button>
					</CardFooter>
				</Card>
			</form>
		</div>
	);
}

async function validateProfileField(field: AdditionalFieldConfig, value: AdditionalFieldValue | null | undefined) {
	try {
		await field.validate?.(value);

		return true;
	} catch (cause) {
		toast.error(cause instanceof Error ? cause.message : String(cause));

		return false;
	}
}
