import { resolve } from "node:path";

// Reads changed paths on stdin and prints `deploys` when any of them would trigger a Render deploy
// under render.yaml's build filter, or `skips` when none would. Any failure exits non-zero instead.
const root = resolve(import.meta.dir, "../..");

type Blueprint = { services: { type: string; buildFilter?: { paths: string[]; ignoredPaths?: string[] } }[] };

const blueprint = Bun.YAML.parse(await Bun.file(resolve(root, "render.yaml")).text()) as Blueprint;

const filter = blueprint.services.find((service) => service.type === "web")?.buildFilter;

if (!filter?.paths.length) throw new Error("render.yaml's web service needs buildFilter.paths");

const included = filter.paths.map((pattern) => new Bun.Glob(pattern));

const ignored = (filter.ignoredPaths ?? []).map((pattern) => new Bun.Glob(pattern));

const changed = (await Bun.stdin.text()).split("\n").filter(Boolean);

const deploys = changed.some(
	(path) => included.some((glob) => glob.match(path)) && !ignored.some((glob) => glob.match(path)),
);

console.log(deploys ? "deploys" : "skips");
