import { createFileRoute, notFound } from "@tanstack/react-router";
import { z } from "zod";
import { api, parseApiResponse } from "@/lib/api-client";
import { LegalDocumentPage } from "./-legal-document";

export const Route = createFileRoute("/legal/$document")({
	loader: async ({ params }) => {
		const document = z.enum(["terms", "privacy"]).safeParse(params.document);

		if (!document.success) throw notFound();

		const content = await parseApiResponse(
			api.legal.documents[":document"].$get({ param: { document: document.data } }),
		);

		return { ...content, name: document.data };
	},
	head: ({ loaderData }) => ({
		meta: [
			{ title: `${loaderData?.name === "privacy" ? "Privacy Policy" : "Terms of Service"} — Yello` },
			...(!loaderData?.published ? [{ name: "robots", content: "noindex" }] : []),
		],
	}),
	component: LegalDocument,
});

function LegalDocument() {
	const document = Route.useLoaderData();

	return <LegalDocumentPage document={document} name={document.name} />;
}
