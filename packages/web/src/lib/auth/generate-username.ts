const adjectives = [
	"bright",
	"calm",
	"clever",
	"cozy",
	"curious",
	"gentle",
	"happy",
	"kind",
	"lively",
	"lucky",
	"mellow",
	"nimble",
	"quiet",
	"sunny",
	"vivid",
	"witty",
];
const nouns = [
	"badger",
	"comet",
	"finch",
	"fox",
	"heron",
	"maple",
	"otter",
	"panda",
	"robin",
	"sparrow",
	"willow",
	"wren",
];

/** A readable suggestion; the server still checks availability when saving. */
export function generateUsername(previous = "") {
	const random = crypto.getRandomValues(new Uint32Array(3));
	const stem = `${adjectives[random[0] % adjectives.length]}-${nouns[random[1] % nouns.length]}`;
	const suffix = 10000 + (random[2] % 90000);
	const suggestion = `${stem}-${suffix}`;
	return suggestion === previous ? `${stem}-${suffix === 99999 ? 10000 : suffix + 1}` : suggestion;
}
