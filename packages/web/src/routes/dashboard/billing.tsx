import { createFileRoute } from "@tanstack/react-router";
import { BillingPage } from "./-billing-page";

export const Route = createFileRoute("/dashboard/billing")({
	component: BillingPage,
});
