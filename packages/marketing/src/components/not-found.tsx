import { Link } from "@tanstack/react-router";
import { Wordmark } from "@/components/wordmark";

export function NotFoundPage() {
	return (
		<div className="yello-landing">
			<main className="landing-wrap" style={{ paddingBlock: 96 }}>
				<Link to="/" aria-label="Yello home">
					<Wordmark />
				</Link>
				<h1 style={{ marginTop: 32 }}>There&apos;s nothing here.</h1>
				<p className="landing-intro" style={{ marginTop: 16 }}>
					The page you asked for doesn&apos;t exist.
				</p>
				<p style={{ marginTop: 24 }}>
					<Link to="/">Go home</Link>
				</p>
			</main>
		</div>
	);
}
