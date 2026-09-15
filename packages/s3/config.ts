export const S3_APP_NAME = "s3.yello.dev";

export const S3_BUCKET = "yello-dev";

/** S3_* takes precedence over inherited AWS_* credentials in Bun. */
export function localS3Environment(endpoint: string) {
	return {
		S3_ENDPOINT: endpoint,
		S3_BUCKET,
		S3_REGION: "us-east-1",
		S3_ACCESS_KEY_ID: "yello-local",
		S3_SECRET_ACCESS_KEY: "yello-local-secret",
		S3_SESSION_TOKEN: "",
		AWS_SESSION_TOKEN: "",
	};
}
