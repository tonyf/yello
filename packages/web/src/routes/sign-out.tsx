import { createFileRoute } from "@tanstack/react-router";
import { SignoutPage } from "./-sign-out-page";

export const Route = createFileRoute("/sign-out")({
	component: SignoutPage,
});
