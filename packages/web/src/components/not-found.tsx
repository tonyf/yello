import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/wordmark";

export function NotFoundPage() {
	"use memo";

	return (
		<section className="lost-page" aria-labelledby="lost-title">
			<title>Page not found · Yello</title>
			<Link to="/" className="lost-brand" aria-label="Yello home">
				<Wordmark />
			</Link>
			<div className="lost-content">
				<div className="lost-art" aria-hidden="true">
					<svg viewBox="0 0 600 250" aria-hidden="true" focusable="false">
						<ellipse cx="300" cy="227" rx="87" ry="9" fill="var(--muted)" />
						<text x="32" y="210" className="lost-number">
							4
						</text>
						<text x="424" y="210" className="lost-number">
							4
						</text>
						<circle cx="300" cy="127" r="107" fill="none" stroke="var(--border)" strokeDasharray="3 9" />
						<g className="lost-scout">
							<path d="M300 57V38" stroke="var(--primary)" strokeWidth="5" strokeLinecap="round" />
							<circle cx="300" cy="31" r="8" fill="var(--primary)" />
							<rect x="224" y="69" width="152" height="132" rx="49" fill="var(--primary)" />
							<rect x="213" y="113" width="12" height="37" rx="6" fill="var(--primary)" />
							<rect x="375" y="113" width="12" height="37" rx="6" fill="var(--primary)" />
							<rect x="243" y="96" width="114" height="63" rx="24" fill="var(--primary-foreground)" />
							<g className="lost-eyes" fill="var(--primary)">
								<rect x="265" y="115" width="12" height="23" rx="6" />
								<rect x="324" y="115" width="12" height="23" rx="6" />
							</g>
							<path
								d="M290 177q10 7 20 0"
								fill="none"
								stroke="var(--primary-foreground)"
								strokeWidth="4"
								strokeLinecap="round"
							/>
						</g>
					</svg>
				</div>
				<p className="lost-label">404 · PAGE NOT FOUND</p>
				<h1 id="lost-title">A little off the grid.</h1>
				<div className="lost-actions">
					<Button asChild size="lg">
						<Link to="/dashboard/agents">
							Back to your agents
							<ArrowRight data-icon="inline-end" />
						</Link>
					</Button>
					<Button asChild size="lg" variant="outline">
						<Link to="/">Go home</Link>
					</Button>
				</div>
			</div>
		</section>
	);
}
