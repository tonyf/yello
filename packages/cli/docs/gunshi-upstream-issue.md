# Draft upstream issue for kazupon/gunshi (against v0.37.1)

Title: `usageOptionType` crashes on literal `no-`-prefixed option names; negatable rendering misfires on them

## Summary

A command that declares an option whose name literally starts with `no-` (e.g. `"no-skill"`)
breaks help rendering in two ways:

1. **Crash with `usageOptionType: true`.** `resolveNegatableType` assumes every `no-*` key is an
   auto-generated negation alias and dereferences the stripped base arg, which does not exist:

   ```js
   // lib/src-a-JpaUM5.js
   const resolveNegatableKey = (key) => key.split("no-")[1];
   function resolveNegatableType(key, ctx) {
     return ctx.args[key.startsWith("no-") ? resolveNegatableKey(key) : key].type;
   }
   ```

   `--help` then throws: `undefined is not an object (evaluating 'ctx.args[...].type')`.

2. **Description misrender without `usageOptionType`.** The same `no-*` assumption makes the
   renderer print the stripped remainder ("skill") as the option's description instead of the
   declared `description` string.

## Repro

```js
import { cli, define } from "gunshi";

const cmd = define({
  name: "demo",
  args: {
    "no-skill": { type: "boolean", description: "Skip installing the skill", default: false },
  },
  run: () => {},
});

await cli(["--help"], cmd, { name: "demo", usageOptionType: true }); // throws
```

Remove `usageOptionType` and it renders, but the OPTIONS row shows `--no-skill  skill`.

## Suggested fix

In both code paths, fall back to `ctx.args[key]` when the stripped base key is not a declared
arg (a literal `no-*` name), and only treat the key as a negation alias when the base arg
exists and is `negatable`.

## Related observations (mention, possibly separate issues)

- Boolean options silently ignore inline values: `--flag=false` resolves to `true`
  (`parse` for booleans discards `token.value`). An error or honoring the value would both
  be less surprising than silently inverting intent.
- String options cannot take a dash-leading value in space-separated form: `--message "-1"`
  produces `should be 'string'` plus unknown-option errors for each character; only
  `--message="-1"` works. If intended, worth documenting.
