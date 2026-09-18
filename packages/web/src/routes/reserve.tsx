import { createFileRoute } from "@tanstack/react-router";
import { ReserveUsernamePage } from "./-reserve-page";

export const Route = createFileRoute("/reserve")({
	component: ReserveUsernamePage,
	head: () => ({
		meta: [
			{ title: "Reserve your username — Yello" },
			{
				name: "description",
				content: "Find your name on Yello. Reserve your username for five minutes while you create your account.",
			},
		],
	}),
});
