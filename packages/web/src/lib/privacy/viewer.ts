import { authClient } from "@/lib/auth-client";
import { browserPii } from "./client";

const changed = () => new Error("Your session changed. Try again. Nothing was sent.");

/** Long-running model work must not publish a previous viewer's captured draft. */
export const viewerPii = {
	async detect(content: string, viewerId: string) {
		const session = authClient.$store.atoms.session;
		const original = session.get().data;

		if (!original || original.user.id !== viewerId) throw changed();
		const controller = new AbortController();

		const matches = (current: typeof original | null) =>
			current?.user.id === viewerId && current.session.id === original.session.id;

		const unsubscribe = session.subscribe(({ data }) => {
			if (!matches(data)) controller.abort(changed());
		});

		try {
			const report = await browserPii.detect(content, controller.signal);
			controller.signal.throwIfAborted();

			// Another tab can replace the cookie before this tab refreshes its store.
			const current = await authClient.getSession({
				query: { disableCookieCache: true },
				fetchOptions: { signal: controller.signal },
			});

			controller.signal.throwIfAborted();

			if (!matches(current.data) || !matches(session.get().data)) throw changed();

			return report;
		} finally {
			unsubscribe();
		}
	},
};
