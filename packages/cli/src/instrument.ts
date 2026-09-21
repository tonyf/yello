import * as Sentry from "@sentry/bun";
import { sentrySourceFilename } from "./lib/sentry-frames";
import { CLI_VERSION } from "./lib/version";

Sentry.init({
	// Local-only commands must not export notification or privacy content on error paths.
	enabled: !["privacy", "notifications"].includes(process.argv[2] ?? ""),
	dsn:
		process.env.YELLO_SENTRY_DSN ??
		"https://ddb09c6ef7d6073ed9a0f6be1062c08b@o4512043556339712.ingest.us.sentry.io/4512043571281920",
	environment: process.env.NODE_ENV ?? "production",
	release: `yello-cli@${CLI_VERSION}`,
	integrations: [
		Sentry.rewriteFramesIntegration({
			iteratee: (frame) => {
				if (frame.filename) {
					frame.filename = sentrySourceFilename(frame.filename);

					if (frame.filename.startsWith("app:///packages/")) frame.in_app = true;
				}

				return frame;
			},
		}),
	],
});
