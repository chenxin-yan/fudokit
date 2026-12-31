---
'fudokit': patch
---

When binding a driver, TypeScript checks literal supported control names against the declared controls and narrows each handler's `context.control` to the controls it can receive or `null`. Dynamic lists still use `string | null`.
