import { PostHog } from "posthog-js";

export { PostHogProvider } from "@posthog/react";

export function createPostHog(token: string, host: string, userId: string, isSignedIn: () => boolean) {
	const client = new PostHog();
	client.init(token, {
		api_host: host,
		defaults: "2026-05-30",
		// Seed identity before even the first automatic pageview or flags request.
		bootstrap: { distinctID: userId, isIdentifiedID: true },
		// No anonymous ID survives logout or carries over to another account.
		persistence: "memory",
		before_send: (event) => (isSignedIn() ? event : null),
	});

	return client;
}

export function stopPostHog(client: PostHog) {
	// reset() alone starts an anonymous identity and can reload feature flags.
	// Disable capture and flags first, including after reset clears consent.
	client.set_config({
		autocapture: false,
		capture_pageview: false,
		capture_pageleave: false,
		disable_session_recording: true,
		disable_external_dependency_loading: true,
		advanced_disable_flags: true,
		opt_out_capturing_by_default: true,
	});
	client.opt_out_capturing();
	client.reset(true);
	void client.shutdown();
}
