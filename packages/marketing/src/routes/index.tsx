import { createFileRoute } from "@tanstack/react-router";
import { LandingPage } from "./-landing-page";

// Homepage metadata lives in index.html so link crawlers can read it without JavaScript.
export const Route = createFileRoute("/")({
	component: LandingPage,
});
