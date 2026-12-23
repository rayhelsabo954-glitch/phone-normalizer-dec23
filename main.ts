// Entry point. The program itself lives in impl.mjs so Node 22 does
// not pay type-stripping cost on the whole file at every start; this
// one-line main.ts only imports it.
import "./impl.mjs";
