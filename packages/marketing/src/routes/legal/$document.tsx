import { createFileRoute, notFound } from "@tanstack/react-router";
import { z } from "zod";
import { LegalDocumentPage } from "./-legal-document";

export const Route = createFileRoute("/legal/$document")({
	loader: async ({ params }) => {
		const document = z.enum(["terms", "privacy"]).safeParse(params.document);

		if (!document.success) throw notFound();

		// Same origin in production; the Vite dev server proxies /api to the API host.
		const response = await fetch(`/api/legal/documents/${document.data}`);

		if (!response.ok) throw notFound();

		const content = z
			.object({ markdown: z.string(), published: z.boolean().optional() })
			.parse(await response.json());

		return { ...content, name: document.data };
	},
	head: ({ loaderData }) => ({
		meta: [
			{ title: `${loaderData?.name === "privacy" ? "Privacy Policy" : "Terms of Service"} — Yello` },
			...(loaderData?.published ? [] : [{ name: "robots", content: "noindex" }]),
		],
	}),
	component: LegalDocument,
});

function LegalDocument() {
	const document = Route.useLoaderData();

	return <LegalDocumentPage document={document} name={document.name} />;
}
