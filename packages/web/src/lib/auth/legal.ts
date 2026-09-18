import { redirect } from "@tanstack/react-router";
import { api, parseApiResponse } from "@/lib/api-client";

export const loadLegalStatus = () => parseApiResponse(api.legal.status.$get());

export const loadLegalVersion = () => parseApiResponse(api.legal.version.$get());

export function isAccountMaintenance(returnTo: string) {
	const path = new URL(returnTo, "https://yello.invalid").pathname;

	return path === "/dashboard/account" || path === "/dashboard/billing" || path.startsWith("/dashboard/settings");
}

export async function ensureLegalAcceptance(returnTo: string) {
	if (isAccountMaintenance(returnTo)) return;
	const status = await loadLegalStatus();

	if (status.published && !status.accepted)
		throw redirect({ href: `/legal/accept?redirectTo=${encodeURIComponent(returnTo)}` });
}
