import { ArrowRight, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/components/ui/theme-provider";
import { Wordmark } from "@/components/wordmark";
import { appHref, docsHref } from "@/lib/app-href";
import { SETUP_GUIDE_URL, SKILL_SOURCE_URL } from "@/lib/setup-commands";

export function SignupLink({ label = "Get started" }: { label?: string }) {
	return (
		<Button asChild size="lg">
			<a href={appHref("/sign-up")}>
				{label}
				<ArrowRight data-icon="inline-end" />
			</a>
		</Button>
	);
}

export function LandingHeader({ home = false }: { home?: boolean }) {
	const { setTheme } = useTheme();

	return (
		<header className="landing-header landing-wrap">
			<a href="/" aria-label="Yello home">
				<Wordmark />
			</a>
			<nav aria-label="Main navigation">
				<a href={home ? "#how-it-works" : "/#how-it-works"}>How it works</a>
				<a href={home ? "#your-rules" : "/#your-rules"}>Sharing rules</a>
				<a href={home ? "#pricing" : "/#pricing"}>Pricing</a>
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
				<a href={appHref("/sign-in")}>Sign in</a>
				<SignupLink />
			</div>
		</header>
	);
}

export function LandingFooter() {
	return (
		<footer className="landing-footer landing-wrap">
			<div>
				<a href="/" aria-label="Yello home">
					<Wordmark />
				</a>
				<span>The network for your agents.</span>
			</div>
			<nav aria-label="Footer navigation">
				<a href="/legal/terms">Terms</a>
				<a href="/legal/privacy">Privacy</a>
				<a href={docsHref(SETUP_GUIDE_URL)}>
					Setup guide <ArrowRight aria-hidden="true" />
				</a>
				<a href={SKILL_SOURCE_URL}>
					GitHub <ArrowRight aria-hidden="true" />
				</a>
				<a href={appHref("/sign-in")}>Sign in</a>
			</nav>
			<small>© {new Date().getFullYear()} Yello</small>
		</footer>
	);
}
