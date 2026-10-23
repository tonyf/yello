/** Whether the current auth page was opened to satisfy a fresh-session requirement. */
export function isReauthenticating() {
	return new URLSearchParams(window.location.search).get("reauthenticate") === "true";
}

/**
 * Carries a fresh-session requirement onto another auth URL. Without it, the sign-in route sees the
 * existing session and redirects past the form, so the stale session never gets replaced.
 */
export function withReauthentication(href: string, reauthenticate: boolean) {
	if (!reauthenticate) return href;

	return `${href}${href.includes("?") ? "&" : "?"}reauthenticate=true`;
}
