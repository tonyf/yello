import { useEffect, useState } from "react";
import { z } from "zod";
import { LandingFooter, LandingHeader } from "@/components/landing/site-chrome";
import { LegalDocumentPage } from "@/legal-document";

const LegalResponse = z.object({ markdown: z.string(), published: z.boolean(), version: z.string() });

type LegalResponse = z.infer<typeof LegalResponse>;

export async function loadLegalDocument(name: "terms" | "privacy", request: typeof fetch = fetch) {
	const response = await request(`/api/legal/documents/${name}`);

	if (!response.ok) throw new Error("The document could not be loaded.");

	const parsed = LegalResponse.safeParse(await response.json());

	if (!parsed.success) throw new Error("The document could not be loaded.");

	return parsed.data;
}

export function LegalPage({ name }: { name: "terms" | "privacy" }) {
	const [result, setResult] = useState<LegalResponse | Error | null>(null);

	useEffect(() => {
		const controller = new AbortController();
		loadLegalDocument(name, (input, init) => fetch(input, { ...init, signal: controller.signal }))
			.then(setResult)
			.catch(() => {
				if (!controller.signal.aborted) setResult(new Error("The document could not be loaded."));
			});
		return () => controller.abort();
	}, [name]);

	useEffect(() => {
		document.title = `${name === "privacy" ? "Privacy Policy" : "Terms of Service"} — Yello`;

		const robots = document.querySelector('meta[name="robots"]') ?? document.createElement("meta");
		robots.setAttribute("name", "robots");
		robots.setAttribute(
			"content",
			result instanceof Error || !result || !result.published ? "noindex" : "index,follow",
		);
		if (!robots.parentElement) document.head.append(robots);
	}, [name, result]);

	if (result && !(result instanceof Error)) return <LegalDocumentPage document={result} name={name} />;

	return (
		<div className="yello-landing yello-legal">
			<LandingHeader />
			<main className="landing-wrap legal-main" aria-live="polite">
				{result instanceof Error ? (
					<>
						<h1>{result.message}</h1>
						<button type="button" onClick={() => window.location.reload()}>
							Try again
						</button>
					</>
				) : (
					<p>Loading document…</p>
				)}
			</main>
			<LandingFooter />
		</div>
	);
}
