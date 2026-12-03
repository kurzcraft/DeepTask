# Deeptask 9.4.4

## Condensation inherits focus work, not historical prompts

9.4.3 still recopied stacked user prompts into host snapshots as `Newest user instruction`. After condensation the model treated those completed EXTRA/task rows as live targets and reopened finished work.

9.4.4:

- Host snapshots no longer recopy historical user prompts. The EXTRA/task checklist is the remaining-requirements record.
- Completed `[x]` rows stay facts, not live targets.
- Condensation inherits the continuity anchor plus unfinished checklist rows.
- Display transcripts keep user prompts and reasoning verbatim (historical and live tail skip the 120-char preview). The first stored row is `say:"task"`; a legacy leading `say:"text"` prompt also stays full after it leaves the 64-row tail. Command/tool payloads still take the cheap preview.
- Storage and model I/O stay full.

## Same-provider conversation switch is not 5xx

Aborting the previous stream is not a server error. Switching chats on the same provider keeps the live handler; parked continuation stays on the conversation that owns the wait. Infinite retry is unchanged.

## Refresh keeps the composer and language

Hidden recycle no longer blanks the panel. The composer draft is restored, and boot language stays one locale instead of dual-rendering Chinese and English.

## Prompts match the live tools

Parallel tool calls are allowed. Subagents inherit the parent provider by default. `bind_task_progress` requires `path` (no `omit`).

Falsification: a stacked prompt that matches a completed checklist row is still named the live instruction after condensation; abort still surfaces as 5xx; refresh still clears the input; the catalog still says one tool per turn.
