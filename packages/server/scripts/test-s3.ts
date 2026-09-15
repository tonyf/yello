import { resolve } from "node:path";
import { localS3Environment } from "dev-s3/config";
import { startS3 } from "dev-s3/server";

const s3 = await startS3({ port: 0 });

try {
	const tests = Bun.spawn([process.execPath, "test", "./integration/avatars.test.ts"], {
		cwd: resolve(import.meta.dir, ".."),
		env: { ...process.env, ...localS3Environment(s3.url.origin), NODE_ENV: "test", WEB_URL: "http://yello.test" },
		stdout: "inherit",
		stderr: "inherit",
	});

	process.exitCode = await tests.exited;
} finally {
	await s3.stop(true);
}
