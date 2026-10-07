import "./instrument";
import * as Sentry from "@sentry/react";
import { RouterProvider } from "@tanstack/react-router";
import ReactDOM from "react-dom/client";
import { getRouter } from "./router";
import "@fontsource-variable/archivo/index.css";
import "@fontsource/archivo-black/index.css";
import "@fontsource-variable/geist-mono/index.css";
import "./styles.css";

const router = getRouter();

// Attach tracing once the router exists, before the first render/navigation.
Sentry.addIntegration(Sentry.tanstackRouterBrowserTracingIntegration(router));

const rootElement = document.getElementById("app");

if (!rootElement) {
	throw new Error('Missing required root element with id "app"');
}

if (!rootElement.innerHTML) {
	const root = ReactDOM.createRoot(rootElement, {
		onUncaughtError: Sentry.reactErrorHandler(),
		onCaughtError: Sentry.reactErrorHandler(),
		onRecoverableError: Sentry.reactErrorHandler(),
	});

	root.render(<RouterProvider router={router} />);
}
