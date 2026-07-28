# `@dln/simulator`

The simulator package owns interaction with an authoritative duel engine:

- immutable engine snapshots and typed prompts
- the Web Worker client
- the browser `ocgcore` runtime adapter
- deterministic smoke-engine fixtures

The lower-level WASM build remains in `@dln/ocgcore`. The simulator may consume
DLN display models, but it does not own the notation grammar or the algebraic
rewrite investigation.
