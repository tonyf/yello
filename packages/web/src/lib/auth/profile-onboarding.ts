import { getSafeRedirectTo } from "@better-auth-ui/core";

export function needsProfile(user: { name?: string | null; username?: string | null }) {
	return !user.name?.trim() || !user.username?.trim();
}

export function onboardingURL(redirectTo: string) {
	return `/onboarding?redirectTo=${encodeURIComponent(redirectTo)}`;
}

export function profileDestination(redirectTo: string | undefined, origin: string) {
	const target = getSafeRedirectTo(redirectTo, origin);
	const pathname = new URL(target, origin).pathname;

	return pathname === "/" || pathname === "/onboarding" || pathname === "/onboarding/" ? "/dashboard/agents" : target;
}

/** Existing CLI authorization should finish without another installation prompt. */
export function profileNextURL(redirectTo: string, origin: string) {
	const destination = profileDestination(redirectTo, origin);
	let target = new URL(destination, origin);

	if (target.pathname === "/auth/redirect") {
		target = new URL(getSafeRedirectTo(target.searchParams.get("redirectTo"), origin), origin);
	}

	// Device approvals and connect links finish what the person came to do before CLI setup.
	if (target.pathname === "/device/authorize" || target.pathname === "/device/approve") return destination;

	if (target.pathname.startsWith("/c/")) return destination;

	return `${onboardingURL(destination)}&step=cli`;
}
