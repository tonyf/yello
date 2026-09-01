import { createFileRoute, redirect } from "@tanstack/react-router";
import { authClient } from "@/lib/auth-client";
import { DeviceApprovePage } from "./-approve-page";

type ApproveSearch = {
	agent_id?: string;
	code?: string;
	user_code?: string;
	profile?: string;
};

export const Route = createFileRoute("/device/approve")({
	validateSearch: (search: Record<string, unknown>): ApproveSearch => ({
		agent_id: (search.agent_id as string) ?? undefined,
		code: (search.code as string) ?? undefined,
		user_code: (search.user_code as string) ?? undefined,
		profile: (search.profile as string) ?? undefined,
	}),
	beforeLoad: async ({ search }) => {
		const session = await authClient.getSession();
		if (!session.data) {
			const params = new URLSearchParams();
			if (search.agent_id) params.set("agent_id", String(search.agent_id));
			if (search.code) params.set("code", String(search.code));
			if (search.user_code) params.set("user_code", String(search.user_code));
			if (search.profile) params.set("profile", String(search.profile));
			const returnUrl = `/device/approve${params.size ? `?${params.toString()}` : ""}`;
			throw redirect({ href: `/auth/redirect?redirectTo=${encodeURIComponent(returnUrl)}` });
		}
		return { session: session.data };
	},
	component: DeviceApprovePage,
});
