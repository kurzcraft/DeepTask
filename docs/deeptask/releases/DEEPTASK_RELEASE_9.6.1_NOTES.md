# Deeptask 9.6.1

## Command output

Live command output no longer flashes blue or jumps the chat list near the end of a run. The command line stays `txt` (no Shiki language swap), finishing output is pinned to an independent 12rem scroller, and wheel events inside that scroller no longer release sticky follow.

## Built-in Chrome skill

`chrome-devtools-mcp-cli` is now a bundled builtin skill. Machine-local paths, private profiles, and one-off test scripts are stripped. The client resolves Chrome, MCP SDK, and display/X11 from environment variables (`CHROME_BIN`, `CHROME_DEVTOOLS_MCP_ROOT`, `DISPLAY`, `XAUTHORITY`) instead of hardcoded home directories.

## Also in 9.6.1

- Paperclip `@` attach menu: screenshot, multi-select paste, drag-in images and files
- Left-rail titles only reserve button padding on hover, or when a cancelled row keeps Resume visible
