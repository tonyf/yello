import { createFileRoute, Link } from "@tanstack/react-router";

const SERVER = import.meta.env.VITE_SERVER_URL ?? "";

export const Route = createFileRoute("/me")({
	loader: async () => {
		const res = await fetch(`${SERVER}/api/users/me`, {
			credentials: "include",
		});
		if (!res.ok) {
			return { user: null, error: res.status };
		}
		const user = await res.json();
		return { user, error: null };
	},
	component: MePage,
});

function MePage() {
	const { user, error } = Route.useLoaderData();

	return (
		<main className="page-wrap px-4 pb-8 pt-14">
			<section className="island-shell rise-in rounded-[2rem] px-6 py-10 sm:px-10 sm:py-14">
				{error ? (
					<>
						<p className="island-kicker mb-3">Not authenticated</p>
						<h1 className="display-title mb-5 text-4xl font-bold tracking-tight text-[var(--sea-ink)]">
							{error === 401 ? "You need to sign in." : `Something went wrong (${error})`}
						</h1>
						<p className="mb-8 text-base text-[var(--sea-ink-soft)]">
							The <code>/api/users/me</code> endpoint returned <strong>{error}</strong>. Make sure you're
							authenticated.
						</p>
					</>
				) : (
					<>
						<p className="island-kicker mb-3">Authenticated</p>
						<h1 className="display-title mb-5 text-4xl font-bold tracking-tight text-[var(--sea-ink)]">
							Hello, {user.name}
						</h1>
						<div className="mt-6 overflow-x-auto rounded-xl border border-[rgba(23,58,64,0.12)]">
							<table className="w-full text-left text-sm">
								<tbody>
									{Object.entries(user).map(([key, value]) => (
										<tr key={key} className="border-b border-[rgba(23,58,64,0.08)] last:border-0">
											<td className="px-4 py-2.5 font-medium text-[var(--sea-ink)]">{key}</td>
											<td className="px-4 py-2.5 font-mono text-xs text-[var(--sea-ink-soft)]">
												{value == null ? <span className="italic opacity-50">null</span> : String(value)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</>
				)}
				<div className="mt-8">
					<Link
						to="/"
						className="rounded-full border border-[rgba(23,58,64,0.2)] bg-white/50 px-5 py-2.5 text-sm font-semibold text-[var(--sea-ink)] no-underline transition hover:-translate-y-0.5 hover:border-[rgba(23,58,64,0.35)]"
					>
						Back home
					</Link>
				</div>
			</section>
		</main>
	);
}
