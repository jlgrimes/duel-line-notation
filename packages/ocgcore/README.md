# @dln/ocgcore

Isolated Emscripten build package for the real Project Ignis/EDOPro duel engine.

## Commands

```sh
npm run ocgcore:doctor
npm run ocgcore:fetch
npm run ocgcore:build
npm run ocgcore:smoke
```

`engine.lock.json` pins the exact upstream core revision. `fetch` checks out that detached commit beneath `vendor/ocgcore` and initializes its pinned Lua submodule. Generated sources and binaries are intentionally ignored.

`mitsurugi-data.lock.json` separately pins the Project Ignis CardScripts and
BabelCDB revisions used by the browser data bundle. To reproduce that bundle
from checkouts at those exact revisions:

```sh
CARD_SCRIPTS_ROOT=/path/to/CardScripts \
BABEL_CDB_ROOT=/path/to/BabelCDB \
npm --prefix packages/ocgcore run bundle:mitsurugi
```

The build contract is:

```text
packages/ocgcore/dist/ocgcore.js
packages/ocgcore/dist/ocgcore.wasm
```

The browser worker will consume only those two artifacts. Upstream source layout, Emscripten flags, Lua callbacks, card readers, and duel APIs stay private to this package.

## Exported bridge

The generated module exports a handle-based duel API plus in-memory registries
for card data and Lua scripts:

- `dln_ocg_set_card_data`
- `dln_ocg_set_card_setcodes`
- `dln_ocg_set_script`
- `dln_ocg_load_script`
- `dln_ocg_get_log`
- `dln_ocg_create`
- `dln_ocg_destroy`
- `dln_ocg_start`
- `dln_ocg_process`
- `dln_ocg_get_message`
- `dln_ocg_set_response`
- `dln_ocg_version_major`
- `dln_ocg_version_minor`

The card reader owns setcode storage, the script reader resolves
`Duel.LoadScript` and `c<code>.lua` requests without a virtual filesystem, and
the log buffer exposes Lua/core errors to the worker.

## Smoke test

`npm run ocgcore:smoke` loads the generated ES module in Node.js, registers the
pinned Mitsurugi card/script bundle, loads the Project Ignis base scripts,
verifies ocgcore API version 11.0, and completes a deterministic Normal Summon
of Mitsurugi no Mikoto, Aramasa.

GitHub Actions runs the build and smoke test on pull requests and `main`.
Browser assets are published only from `main`; pull requests receive the
verified JS/WASM pair as a workflow artifact.
