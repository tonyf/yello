import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireOnboardedSession } from "@/lib/auth/require-onboarded-session";
import { DeviceAuthorizePage } from "./-authorize-page";

type AuthorizeSearch = {
	user_code?: string;
};

export const Route = createFileRoute("/device/authorize")({
	validateSearch: (search): AuthorizeSearch => ({
		user_code: z.string().optional().catch(undefined).parse(search.user_code),
	}),
	beforeLoad: async ({ location }) => ({
		session: await requireOnboardedSession(location.href),
	}),
	component: DeviceAuthorizePage,
});
