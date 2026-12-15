# Deeptask 9.5.3

## Drop leaked tool-result dumps from chat and the continuity anchor

Gemini 4 and similar non-official-harness models sometimes copy the previous tool result into a chat `text` part instead of issuing the next native tool call. The host never formats `Tool result for <name>`; that string is model-authored.

9.5.3:

- Chat hides leaked dumps (`[Tool result for write_to_file]: {...}`, `[Tool result:]`, `[Tool Use:]`, ` ```tool_call `) instead of painting JSON.
- The 15s condense fallback skips those dumps so they cannot become the continuity anchor.
- The matcher now covers `[Tool result for <name>]:` where `]` comes before `:`. The old `/^\[Tool [^\]]+:/` stopped at the first `]`.

Falsification: a leaked `[Tool result for write_to_file]: {...}` still paints in chat; a 15s condense still copies that dump into Continuity anchor.
