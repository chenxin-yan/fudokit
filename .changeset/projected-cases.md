---
'fudokit': minor
---

The named `Cases` namespace replaces the free testing functions. Bind an implementation with `Cases.for(projection).driver(adapter)`. Call `.assert({ checker, maxCommands })` for a bounded suite or `.check({ checker, cases })` for selected inputs. A generated suite that exceeds the default 32-case limit stops before setup. Supply a matching instance as the second argument for parameterized models.

Use `Cases.SessionOf` to check setup results. The same projection context also supports generation, history validation and external adapters without a JavaScript session.
