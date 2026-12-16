# Deeptask 9.5.3

## Drop leaked tool-result dumps from chat and the continuity anchor

Gemini 4 and similar non-official-harness models sometimes copy the previous tool result into a chat `text` part instead of issuing the next native tool call. The host never formats `Tool result for <name>`; that string is model-authored.

9.5.3:

- Chat hides leaked dumps (`[Tool result for write_to_file]: {...}`, `[Tool result:]`, `[Tool Use:]`, ` ```tool_call `) instead of painting JSON.
- The 15s condense fallback skips those dumps so they cannot become the continuity anchor.
- The matcher now covers `[Tool result for <name>]:` where `]` comes before `:`. The old `/^\[Tool [^\]]+:/` stopped at the first `]`.

Falsification: a leaked `[Tool result for write_to_file]: {...}` still paints in chat; a 15s condense still copies that dump into Continuity anchor.

## Judge condensation growth on one tokenizer

`prevContextTokens` is the last provider usage (`tokensIn+tokensOut`). Comparing it to `tiktoken(system+keep)*1.5` mixed two scales and false-skipped real condensations (field 2026-12-16: 274962 → 1440114).

9.5.3:

- Count the pre-condense effective history and the post-reshape next request with the same tokenizer.
- Skip only when that next request is not smaller.
- Scale stored `newContextTokens` onto the provider-reported baseline.

Falsification: a keep-tail whose tiktoken estimate exceeds the provider baseline still skips condensation.
