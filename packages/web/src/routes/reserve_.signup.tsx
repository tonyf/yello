import { createFileRoute } from "@tanstack/react-router";
import { ReservedSignupPage } from "./-reserved-signup-page";

export const Route = createFileRoute("/reserve_/signup")({
	component: ReservedSignupPage,
	head: () => ({ meta: [{ title: "Claim your username — Yello" }, { name: "robots", content: "noindex" }] }),
});
