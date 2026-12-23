# One-Pass Byte E.164 Normalizer

A Node 22 program for the make.fun Fastest Phone Normalizer bounty.
It reads the only `/input/<id>.in` file and writes `/output/<id>.out`,
one answer per input line: the number in E.164 form (`+`, calling
code, national number) or `INVALID`.

## How it works

`main.ts` is a one-line import of `impl.mjs`, so Node's type stripping
at startup touches almost nothing. The implementation reads the whole
input once into a `Buffer` and makes a single byte-level pass:

- Digits of the current line collect in a reused typed array; no
  per-line strings, regexes or allocations.
- The first letter or `#` starts the extension tail, which is checked
  exactly (marker `x` / `ext` / `ext.` / `extension` / `#`, blanks,
  1–6 digits, blanks) and dropped.
- Noise (space, tab, `-`, `.`, `/`, brackets) is skipped wherever it
  stands; a second `+`, a `+` after a digit, or any other character
  settles the line as `INVALID` immediately.
- Prefixes follow the brief's order: `+`, then `00`, then `011`, then
  a bare trunk `0` is `INVALID`, then ten bare digits starting 2–9
  are a North American number, otherwise the digits are read as
  calling code plus national number. Only one prefix is taken.
- The 46 calling codes live in two flat typed arrays indexed by the
  numeric code. Each entry packs the trunk-`0` flag, Italy's
  keep-the-`0` flag, and a bitmask of allowed national lengths
  (Nigeria's 8-or-10 hole included), so a lookup is one array read.
- One trunk `0` after the code is dropped where the table gives one;
  the national number must then have an allowed length, must not
  begin with `0` except under `+39`, and under `+1` must begin 2–9.
- Answers are written as bytes straight into a preallocated output
  buffer (grown only if ever needed) and written with one
  `writeFileSync`.

## Local test

```sh
node main.ts input.in output.out
```

With no arguments it uses `/input/*.in` → `/output/*.out`, as graded.
