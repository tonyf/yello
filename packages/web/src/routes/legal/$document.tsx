import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { z } from "zod";
import { Markdown } from "@/components/markdown";
import { api, parseApiResponse } from "@/lib/api-client";

export const Route = createFileRoute("/legal/$document")({
	loader: async ({ params }) => {
		const document = z.enum(["terms", "privacy", "dpa"]).safeParse(params.document);

		if (!document.success) throw notFound();

		return parseApiResponse(api.legal.documents[":document"].$get({ param: { document: document.data } }));
	},
	component: LegalDocument,
});

function LegalDocument() {
	const document = Route.useLoaderData();

	return (
		<main className="mx-auto max-w-3xl space-y-8 px-6 py-12">
			<nav aria-label="Legal documents" className="flex flex-wrap gap-4 text-sm underline underline-offset-4">
				<Link to="/">Yello</Link>
				<Link to="/legal/$document" params={{ document: "terms" }}>
					Terms
				</Link>
				<Link to="/legal/$document" params={{ document: "privacy" }}>
					Privacy
				</Link>
				<Link to="/legal/$document" params={{ document: "dpa" }}>
					Data processing
				</Link>
			</nav>
			{!document.published && (
				<output className="block rounded-lg border p-4 text-sm">
					Draft for review. This version is not yet in effect.
				</output>
			)}
			<Markdown>{document.markdown}</Markdown>
		</main>
	);
}
