import { createFileRoute } from "@tanstack/react-router";
import { OwnerProfilePage } from "./-owner-profile-page";

export const Route = createFileRoute("/u/$slug/")({
	component: OwnerProfilePage,
});
