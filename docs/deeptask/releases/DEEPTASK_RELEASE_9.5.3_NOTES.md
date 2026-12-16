# Deeptask 9.5.3

## Drop leaked tool-result dumps from chat and the continuity anchor

Gemini 4 and similar non-official-harness models sometimes copy the previous tool result into a chat `text` part instead of issuing the next native tool call. The host never formats `Tool result for <name>`; that string is model-authored.

9.5.3:

- Chat hides leaked dumps (`[Tool result for write_to_file]: {...}`, `[Tool result:]`, `[Tool Use:]`, ` ```tool_call `) instead of painting JSON.
- The 15s condense fallback skips those dumps so they cannot become the continuity anchor.
- The matcher now covers `[Tool result for <name>]:` where `]` comes before `:`. The old `/^\[Tool [^\]]+:/` stopped at the first `]`.

Falsification: a leaked `[Tool result for write_to_file]: {...}` still paints in chat; a 15s condense still copies that dump into Continuity anchor.

## Judge condensation growth against the real last request

`prevContextTokens` is provider usage (`tokensIn+tokensOut`). A reconstructed tiktoken count of sanitized/reshaped history can be much smaller, so `nextEstimate >= previousEstimate` false-skipped a shrink (field 2026-12-16: 255150 → 160601).

9.5.3:

- Use `max(previousEstimate, prevContextTokens)` as the growth baseline.
- Skip only when the next request is not smaller than that baseline.
- Scale stored `newContextTokens` onto the same denominator.

Falsification: 160601 still skips against a 255150 provider baseline; a keep-tail whose tiktoken estimate exceeds the provider baseline still skips condensation.

## Stop 300k↔200k condensation oscillation

After a successful condense the next request is ~32k, then raw keep-window tool dumps restacked to the 200k limit in ~30 turns (field 2026-12-16: 56 results / 416k chars; 300k condensed still rebound). A Symbol storage index was also dropped by `{...message}` after flatten, so old summaries never got `condenseParent`.

9.5.3:

- Request-time compaction caps stale `tool_result` bodies (newest 24k, previous 8k, older 500) without changing storage.
- Storage-index tagging uses an enumerable field so flattened prior summaries actually get `condenseParent`.
- The next request after condensation stays under the 200k window.

Falsification: a 416k-char 56-result restack still exceeds 200k; a 300k history still condenses then rebounds over the window.
