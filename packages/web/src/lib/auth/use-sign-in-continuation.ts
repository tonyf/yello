"use client";

import { useAuth } from "@better-auth-ui/react";
import { useCallback } from "react";
import { z } from "zod";
import { needsProfile, onboardingURL } from "./profile-onboarding";
import {
	isTwoFactorRedirect,
	parseTwoFactorMethods,
	storeTwoFactorMethods,
	TWO_FACTOR_PLUGIN_ID,
} from "./two-factor-methods";

/**
 * Resolve what happens after a sign-in request succeeds.
 *
 * Better Auth withholds the session when a second factor is required and
 * answers with `{ twoFactorRedirect: true, twoFactorMethods }` instead, so no
 * sign-in strategy may navigate to `redirectTo` unconditionally. This hook is
 * the single place that decision lives — every password-based form calls it
 * from `onSuccess`.
 *
 * The enabled methods are stashed in session storage (names only, never a
 * code or token) and `redirectTo` rides along in the query string so the
 * challenge view can finish the original navigation.
 *
 * The two-factor plugin is looked up by its stable id, so sign-in forms stay
 * installable without either the two-factor components or a matching release
 * of `@better-auth-ui/core`.
 *
 * @returns A callback taking the resolved data of a sign-in mutation.
 */
export const SignInResult = z
	.looseObject({
		twoFactorRedirect: z.boolean().optional(),
		twoFactorMethods: z
			.array(z.enum(["totp", "otp"]))
			.optional()
			.catch(undefined),
		user: z
			.looseObject({ name: z.string().optional(), username: z.string().nullable().optional() })
			.optional()
			.catch(undefined),
	})
	.catch({});

export function useSignInContinuation() {
	const { basePaths, navigate, plugins, redirectTo } = useAuth();

	const twoFactorPath = plugins.find((plugin) => plugin.id === TWO_FACTOR_PLUGIN_ID)?.viewPaths?.auth?.twoFactor;

	return useCallback(
		(result: unknown) => {
			const data = SignInResult.parse(result);
			if (twoFactorPath && isTwoFactorRedirect(data)) {
				storeTwoFactorMethods(parseTwoFactorMethods(data.twoFactorMethods));

				navigate({
					to: `${basePaths.auth}/${twoFactorPath}?redirectTo=${encodeURIComponent(redirectTo)}`,
				});

				return;
			}

			const incomplete = data.user?.name !== undefined && needsProfile({ ...data.user, name: data.user.name });

			navigate({ to: incomplete ? onboardingURL(redirectTo) : redirectTo });
		},
		[basePaths.auth, navigate, redirectTo, twoFactorPath],
	);
}
