# `@dln/simulator`

The simulator package owns interaction with an authoritative duel engine:

- immutable engine snapshots and typed prompts
- the Web Worker client
- the browser `ocgcore` runtime adapter
- deterministic smoke-engine fixtures

The lower-level WASM build remains in `@dln/ocgcore`. The simulator may consume
DLN display models, but it does not own the notation grammar or the algebraic
rewrite investigation.

When the script-capable bridge is present, the browser runtime validates and
registers `public/ocgcore/mitsurugi-foundation-v1.json`, loads its base Lua
scripts, and boots with Mitsurugi no Mikoto, Aramasa. It falls back to the
scriptless Mystical Elf smoke duel when an older published WASM asset is still
being replaced after a merge.
