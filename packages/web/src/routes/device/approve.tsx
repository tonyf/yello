import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireOnboardedSession } from "@/lib/auth/require-onboarded-session";
import { DeviceApprovePage } from "./-approve-page";

type ApproveSearch = {
	agent_id?: string;
	code?: string;
	user_code?: string;
	profile?: string;
};

export const Route = createFileRoute("/device/approve")({
	validateSearch: (search): ApproveSearch => ({
		agent_id: z.string().optional().catch(undefined).parse(search.agent_id),
		code: z.string().optional().catch(undefined).parse(search.code),
		user_code: z.string().optional().catch(undefined).parse(search.user_code),
		profile: z.string().optional().catch(undefined).parse(search.profile),
	}),
	beforeLoad: async ({ location }) => ({
		session: await requireOnboardedSession(location.href),
	}),
	component: DeviceApprovePage,
});
