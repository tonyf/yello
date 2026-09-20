import { Link } from "@tanstack/react-router";
import { ArrowRight, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/components/ui/theme-provider";
import { Wordmark } from "@/components/wordmark";
import { SETUP_GUIDE_URL, SKILL_SOURCE_URL } from "@/lib/setup-commands";

export function SignupLink({ label = "Get started" }: { label?: string }) {
	return (
		<Button asChild size="lg">
			<Link to="/auth/$path" params={{ path: "sign-up" }}>
				{label}
				<ArrowRight data-icon="inline-end" />
			</Link>
		</Button>
	);
}

export function LandingHeader({ home = false }: { home?: boolean }) {
	const { setTheme } = useTheme();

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
				<Button
					variant="ghost"
					size="icon"
					className="landing-theme-toggle"
					aria-label="Toggle color theme"
					title="Toggle light and dark mode"
					onClick={() => setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark")}
				>
					<Moon className="landing-theme-moon" aria-hidden="true" />
					<Sun className="landing-theme-sun" aria-hidden="true" />
				</Button>
				<Link to="/auth/$path" params={{ path: "sign-in" }}>
					Sign in
				</Link>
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
				<Link to="/auth/$path" params={{ path: "sign-in" }}>
					Sign in
				</Link>
			</nav>
			<small>© {new Date().getFullYear()} Yello</small>
		</footer>
	);
}
