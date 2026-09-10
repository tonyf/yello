import * as Sentry from "@sentry/react";

const apiBaseUrl = new URL(`${(import.meta.env.VITE_SERVER_URL ?? "").replace(/\/$/, "")}/api`, window.location.origin);

const escapedApiBaseUrl = apiBaseUrl.href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

Sentry.init({
	dsn: "https://c902c165e9400fda3fc5abf7258b13ca@o4512043556339712.ingest.us.sentry.io/4512043574755329",
	environment: import.meta.env.MODE,
	release: import.meta.env.VITE_APP_VERSION,
	dataCollection: {},
	tracesSampleRate: 1.0,
	tracePropagationTargets: [/^\/api(?:\/|\?|$)/, new RegExp(`^${escapedApiBaseUrl}(?:/|\\?|$)`)],
});
