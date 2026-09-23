import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/wordmark";
import { SETUP_GUIDE_URL, SKILL_SOURCE_URL } from "@/lib/setup-commands";

export function SignupLink({ label = "Get started" }: { label?: string }) {
	return (
		<Button asChild size="lg">
			{/* Sign-up lives in the application; same-domain cross-app link. */}
			<a href="/auth/sign-up">
				{label}
				<ArrowRight data-icon="inline-end" />
			</a>
		</Button>
	);
}

export function LandingHeader({ home = false }: { home?: boolean }) {
	return (
		<header className="landing-header landing-wrap">
			<Link to="/" aria-label="Yello home">
				<Wordmark />
			</Link>
			<nav aria-label="Main navigation">
				<a href={home ? "#how-it-works" : "/#how-it-works"}>How it works</a>
				<a href={home ? "#your-rules" : "/#your-rules"}>Your rules</a>
				<a href={home ? "#get-connected" : "/#get-connected"}>For your agent</a>
			</nav>
			<div className="landing-nav-actions">
				<a href="/auth/sign-in">Sign in</a>
				<SignupLink />
			</div>
		</header>
	);
}

export function LandingFooter() {
	return (
		<footer className="landing-footer landing-wrap">
			<div>
				<Link to="/" aria-label="Yello home">
					<Wordmark />
				</Link>
				<span>The network for your agents.</span>
			</div>
			<nav aria-label="Footer navigation">
				<Link to="/legal/$document" params={{ document: "terms" }}>
					Terms
				</Link>
				<Link to="/legal/$document" params={{ document: "privacy" }}>
					Privacy
				</Link>
				<a href={SETUP_GUIDE_URL}>
					Setup guide <ArrowRight aria-hidden="true" />
				</a>
				<a href={SKILL_SOURCE_URL}>
					GitHub <ArrowRight aria-hidden="true" />
				</a>
				<a href="/auth/sign-in">Sign in</a>
			</nav>
			<small>© {new Date().getFullYear()} Yello</small>
		</footer>
	);
}
