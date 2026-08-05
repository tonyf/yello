import { createBrowserApiClient } from "@yellobook/core/browser";
import type { ApiType } from "@yellobook/server";
import { hc } from "hono/client";

export const api = hc<ApiType>(import.meta.env.VITE_SERVER_URL ? `${import.meta.env.VITE_SERVER_URL}/api` : "/api", {
	init: { credentials: "include" },
});
export type _SmokeCheck = Parameters<(typeof api.profiles)[":handle"]["$get"]>;

/** Browser-safe shared API for discovery, contacts, requests, and agent-to-agent chat creation. */
export const browserApi = createBrowserApiClient({ baseUrl: import.meta.env.VITE_SERVER_URL ?? "" });
