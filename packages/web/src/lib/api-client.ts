import { createBrowserApiClient } from "@yellobook/core/browser";
import { hc } from "hono/client";

export const api = hc("");

/** Browser-safe shared API for discovery, contacts, requests, and agent-to-agent chat creation. */
export const browserApi = createBrowserApiClient({ baseUrl: import.meta.env.VITE_SERVER_URL ?? "" });
