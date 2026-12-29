---
packages:
  "@dimah-agent/server": minor
  "@dimah-agent/usage": minor
---

### Control agent access and price each model step

Use `authorize` on an agent to check chat and job access before reserving credits or connecting tools. A denial returns `403 AGENT_FORBIDDEN`.

- **Output.** `maxOutputTokens` caps every step, including overrides in `prepareStep`.
- **Pricing.** `settle` and `toCredits` receive each completed step's model, provider and usage alongside the turn total.
- **Missing counts.** Successful turns without input and output counts settle at the quoted hold. Set `unreportedUsage: "toCredits"` to supply your own fallback.
- **Types.** `api.generate` checks registered agent names. Use a plugin factory to infer the caller's fields in inline plugins.
