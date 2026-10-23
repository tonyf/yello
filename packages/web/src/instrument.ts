import * as Sentry from "@sentry/react";

const apiBaseUrl = new URL(`${(import.meta.env.VITE_SERVER_URL ?? "").replace(/\/$/, "")}/api`, window.location.origin);

const escapedApiBaseUrl = apiBaseUrl.href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Magic-link pages carry a live token in their fragment.
const magicLinkPath = /^\/sign-in-link/;

// Connect-link tokens appear in /c/ pages, in auth redirectTo values that return to them, and in
// the preview and accept API paths. Tokens are 43 base64url characters.
const connectLinkToken = /(\/c\/|%2Fc%2F|\/connect-links\/|\/connect-link-previews\/)[\w-]{43}/gi;

function carriesToken(url: URL) {
	return magicLinkPath.test(url.pathname) || url.href.search(connectLinkToken) !== -1;
}

function scrubTokenUrl(url: string | undefined) {
	if (!url) return url;

	const parsed = new URL(url, window.location.origin);

	if (magicLinkPath.test(parsed.pathname)) return `${parsed.origin}${parsed.pathname}`;

	return parsed.href.replace(connectLinkToken, "$1[token]");
}

Sentry.init({
	dsn: "https://c902c165e9400fda3fc5abf7258b13ca@o4512043556339712.ingest.us.sentry.io/4512043574755329",
	environment: import.meta.env.MODE,
	release: import.meta.env.VITE_APP_VERSION,
	dataCollection: {},
	tracesSampler: () => (carriesToken(new URL(window.location.href)) ? 0 : 1),
	beforeSend: (event) => {
		if (event.request?.url) event.request.url = scrubTokenUrl(event.request.url);

		return event;
	},
	beforeBreadcrumb: (breadcrumb) => {
		if (breadcrumb.data?.to) breadcrumb.data.to = scrubTokenUrl(String(breadcrumb.data.to));

		if (breadcrumb.data?.from) breadcrumb.data.from = scrubTokenUrl(String(breadcrumb.data.from));

		if (breadcrumb.data?.url) breadcrumb.data.url = scrubTokenUrl(String(breadcrumb.data.url));

		return breadcrumb;
	},
	tracePropagationTargets: [/^\/api(?:\/|\?|$)/, new RegExp(`^${escapedApiBaseUrl}(?:/|\\?|$)`)],
});
