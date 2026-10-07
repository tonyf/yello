import { resolve } from "node:path";
import { downloadVerified, verifyFile } from "../src/lib/privacy/download";
import { PRIVACY_MODELS } from "../src/lib/privacy/manifest";

const destination = resolve(process.argv[2] ?? "/opt/yello/privacy-filter-f16.gguf");

const model = PRIVACY_MODELS.f16;

if (!(await verifyFile(destination, model.sha256, model.bytes)))
	await downloadVerified(model.url, destination, model.sha256, model.bytes);

console.log("Pinned F16 model verified");
