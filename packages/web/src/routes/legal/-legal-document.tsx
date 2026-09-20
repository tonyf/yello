import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { LandingFooter, LandingHeader } from "@/components/landing/site-chrome";
import { Markdown } from "@/components/markdown";

type LegalDocument = { markdown: string; published: boolean };

type Section = { id: string; number: string; title: string; line: number };

function SectionLinks({ sections }: { sections: Section[] }) {
	return (
		<ol className="legal-section-links">
			{sections.map((section) => (
				<li key={section.id}>
					<a href={`#${section.id}`}>
						<span>{section.number.padStart(2, "0")}</span>
						{section.title}
					</a>
				</li>
			))}
		</ol>
	);
}

export function LegalDocumentPage({ document, name }: { document: LegalDocument; name: "terms" | "privacy" }) {
	// The versioned policies use numbered, plain-text level-two headings.
	// Match by source line so each navigation target is attached to that exact Markdown heading.
	const sections = document.markdown.split("\n").flatMap((line, index): Section[] => {
		const match = /^## (\d+)\. (.+)$/.exec(line);

		return match ? [{ id: `section-${match[1]}`, number: match[1], title: match[2], line: index + 1 }] : [];
	});

	return (
		<div className="yello-landing yello-legal">
			<a className="landing-skip" href="#main-content">
				Skip to content
			</a>
			<LandingHeader />
			<main id="main-content" className="landing-wrap legal-main" tabIndex={-1}>
				<div className="legal-bar">
					<p className="landing-eyebrow">
						<span /> Legal
					</p>
					<nav aria-label="Legal documents" className="legal-documents">
						<Link
							to="/legal/$document"
							params={{ document: "terms" }}
							aria-current={name === "terms" ? "page" : undefined}
						>
							Terms of Service
						</Link>
						<Link
							to="/legal/$document"
							params={{ document: "privacy" }}
							aria-current={name === "privacy" ? "page" : undefined}
						>
							Privacy Policy
						</Link>
					</nav>
				</div>
				<div className="legal-layout">
					<aside className="legal-sidebar">
						<nav aria-label="On this page">
							<p className="legal-nav-label">On this page</p>
							<SectionLinks sections={sections} />
						</nav>
						<div className="legal-contact">
							<p>Questions?</p>
							<a href="mailto:support@yello.sh">support@yello.sh</a>
						</div>
					</aside>
					<article className="legal-article" aria-labelledby="document-title">
						{!document.published && (
							<output className="legal-draft">Draft for review. This version is not yet in effect.</output>
						)}
						<details className="legal-mobile-contents">
							<summary>
								On this page <ChevronDown aria-hidden="true" />
							</summary>
							<nav aria-label="Document sections">
								<SectionLinks sections={sections} />
							</nav>
						</details>
						<Markdown
							className="legal-prose"
							headings={{
								h1: ({ children }) => <h1 id="document-title">{children}</h1>,
								h2: ({ children, node }) => (
									<h2 id={sections.find((section) => section.line === node?.position?.start.line)?.id}>
										{children}
									</h2>
								),
							}}
						>
							{document.markdown}
						</Markdown>
						<a className="legal-back-to-top" href="#main-content">
							Back to top ↑
						</a>
					</article>
				</div>
			</main>
			<LandingFooter />
		</div>
	);
}
