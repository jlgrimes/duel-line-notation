# `@dln/algebra`

This package is the isolated investigation into deriving combo outcomes from
pure, directed resource equations.

Its intended model is:

```text
starting expression + deck rewrite laws -> reduced outcome expressions
```

Card effects should be declarative rewrite data interpreted by a generic
reducer, not custom imperative combo implementations. The package starts with
immutable, canonical resource expressions and net-change calculations. It does
not depend on DLN notation or the mutable duel simulator.

Open research areas include guarded and parameterized rules, trigger-event
resources, once-per-turn ledgers, partial commutativity, canonical normal forms,
proof traces, search termination, and starting-hand complexity signatures.
