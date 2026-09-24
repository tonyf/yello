import { createFileRoute, notFound } from "@tanstack/react-router";
import { useEffect } from "react";
import { z } from "zod";
import { publicSiteUrl } from "@/lib/public-site-url";

export const Route = createFileRoute("/legal/$document")({
	loader: ({ params }) => {
		const name = z.enum(["terms", "privacy"]).safeParse(params.document);

		if (!name.success) throw notFound();

		return name.data;
	},
	component: PublicLegalRedirect,
});

function PublicLegalRedirect() {
	const name = Route.useLoaderData();

	useEffect(() => window.location.replace(publicSiteUrl(`/legal/${name}`)), [name]);

	return <p>Opening Yello’s {name === "terms" ? "Terms" : "Privacy Policy"}…</p>;
}
