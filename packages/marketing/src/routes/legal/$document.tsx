import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { z } from "zod";
import { LegalDocumentPage } from "./-legal-document";

const LegalDocumentContent = z.object({
	markdown: z.string(),
	published: z.boolean().optional(),
});

export const Route = createFileRoute("/legal/$document")({
	loader: async ({ params }) => {
		const document = z.enum(["terms", "privacy"]).safeParse(params.document);

		if (!document.success) throw notFound();

		// Same origin in production; the Vite dev server proxies /api to the API host.
		const response = await fetch(`/api/legal/documents/${document.data}`);

		if (response.status === 404) throw notFound();

		if (!response.ok) throw new Error(`Legal document request failed with status ${response.status}`);

		const content = LegalDocumentContent.safeParse(await response.json());

		if (!content.success) throw new Error("Legal document response was not usable");

		return { ...content.data, name: document.data };
	},
	head: ({ loaderData }) => ({
		meta: [
			{ title: `${loaderData?.name === "privacy" ? "Privacy Policy" : "Terms of Service"} — Yello` },
			...(loaderData?.published ? [] : [{ name: "robots", content: "noindex" }]),
		],
	}),
	errorComponent: LegalDocumentError,
	component: LegalDocument,
});

function LegalDocument() {
	const document = Route.useLoaderData();

	return <LegalDocumentPage document={document} name={document.name} />;
}

function LegalDocumentError({ error, reset }: { error: Error; reset: () => void }) {
	return (
		<div className="yello-landing">
			<main className="landing-wrap" style={{ paddingBlock: 96 }}>
				<p className="landing-eyebrow">Something went wrong</p>
				<h1 style={{ marginTop: 16 }}>We couldn&apos;t load this document.</h1>
				<p className="landing-intro" style={{ marginTop: 16 }}>
					{error.message}
				</p>
				<p style={{ marginTop: 24, display: "flex", gap: 16 }}>
					<button type="button" onClick={() => reset()}>
						Try again
					</button>
					<Link to="/">Go home</Link>
				</p>
			</main>
		</div>
	);
}
