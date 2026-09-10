import { getAuthLinkURL, getSafeRedirectTo } from "@better-auth-ui/core";

/** Verification establishes email ownership; sign-in establishes the session. */
export function verificationSignInURL(callbackURL: string | undefined, origin: string) {
	const target = getSafeRedirectTo(callbackURL, origin);
	const url = new URL(target, origin);

	if (url.pathname === "/" || url.pathname === "/verify-email") return "/auth/sign-in";

	if (url.pathname === "/auth/sign-in" || url.pathname === "/sign-in") {
		const destination = getSafeRedirectTo(
			url.searchParams.get("redirectTo") ?? url.searchParams.get("redirect"),
			origin,
		);

		return destination === "/" ? "/auth/sign-in" : getAuthLinkURL("/auth/sign-in", destination);
	}

	return getAuthLinkURL("/auth/sign-in", target);
}
