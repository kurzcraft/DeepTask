# Deeptask 9.5.0

## Infinite auto-retry is the recovery path

A transport AbortError, first-chunk failure, mid-stream cut, or empty assistant output used to land as `user_cancelled` (grey X) or `ask("api_req_failed")`. That stopped retry and left the chat with no Continue.

9.5.0:

- First-chunk and mid-stream transport/provider failures auto-retry forever with exponential backoff (`backoffAndAnnounce`).
- Only a deliberate cancel/replace (`this.abort` / `abortReason === "user_cancelled"`) is non-retryable.
- The host no longer asks `api_req_failed` as the recovery path.
- Resume/Continue is a fallback after the task loop has already stopped on a cancelled or delayed API row. A live countdown does not steal Resume.

Falsification: a transport abort still paints a grey X with no retry; a live countdown still steals Resume; a settled cancelled `api_req_started` still leaves only typing and no Continue.
