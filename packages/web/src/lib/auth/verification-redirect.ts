import { getSafeRedirectTo } from "@better-auth-ui/core";

/** Verifying signs the person in, so they continue where sign-up started. */
export function verificationDestination(callbackURL: string | undefined, origin: string) {
	const target = getSafeRedirectTo(callbackURL, origin);
	const url = new URL(target, origin);

	if (url.pathname === "/" || url.pathname === "/verify-email") return "/dashboard";

	if (url.pathname === "/auth/sign-in" || url.pathname === "/sign-in") {
		const destination = getSafeRedirectTo(
			url.searchParams.get("redirectTo") ?? url.searchParams.get("redirect"),
			origin,
		);

		return destination === "/" ? "/dashboard" : destination;
	}

	return target;
}
