import * as Sentry from "@sentry/react";

const apiBaseUrl = new URL(`${(import.meta.env.VITE_SERVER_URL ?? "").replace(/\/$/, "")}/api`, window.location.origin);

const escapedApiBaseUrl = apiBaseUrl.href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Magic-link and connect-link pages carry live tokens in their URLs; keep them out of Sentry.
const tokenBearingPath = /^\/(?:sign-in-link|c\/)/;

function scrubTokenUrl(url: string | undefined) {
	if (!url) return url;

	const parsed = new URL(url, window.location.origin);

	return tokenBearingPath.test(parsed.pathname)
		? `${parsed.origin}${parsed.pathname.replace(/^\/c\/.*/, "/c/[token]")}`
		: url;
}

Sentry.init({
	dsn: "https://c902c165e9400fda3fc5abf7258b13ca@o4512043556339712.ingest.us.sentry.io/4512043574755329",
	environment: import.meta.env.MODE,
	release: import.meta.env.VITE_APP_VERSION,
	dataCollection: {},
	tracesSampler: () => (tokenBearingPath.test(window.location.pathname) ? 0 : 1),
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
