# Repository architecture

This repository is an npm workspace monorepo. Each investigation has a separate
package boundary, while the root React/Vercel application composes the packages
into one product.

| Workspace | Responsibility |
| --- | --- |
| `@dln/notation` | Authored DLN documents, parsing, validation, catalog models, and trace playback |
| `@dln/simulator` | Immutable engine protocol, Web Worker bridge, and real `ocgcore` interaction |
| `@dln/algebra` | Pure resource expressions and algebraic combo derivation research |
| `@dln/ocgcore` | Reproducible native-to-WASM build of the pinned Project Ignis core |
| root application | React UI, API routes, persistence, deck fixtures, and package integration |

## Dependency direction

```text
root application -> notation
root application -> simulator -> notation
algebra
simulator -> ocgcore runtime assets
```

`@dln/algebra` intentionally begins without a dependency on notation or the
simulator. Algebraic rules should be capable of deriving a proof independently.
DLN can later render that proof, and the simulator can verify it against the
authoritative rules engine.
