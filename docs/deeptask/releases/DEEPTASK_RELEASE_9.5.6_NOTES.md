# Deeptask 9.5.6

## Left-rail `html` apps folder

Each ParallelRail folder now has an expandable `html` folder at the same level as workspaces. Root-level `*.html` files from the VS Code workspace **and** parallel folders are listed by filename. The list is pushed again on `webviewDidLaunch`; empty scans do not wipe a prior list; unmatched files hang under the current folder. Clicking a row posts `openHtmlApp` and opens Simple Browser in the editor; if that command is missing (typical on VSCodium), a script-enabled webview panel loads the file and rewrites relative `src`/`href` onto the webview origin.

Homemade visual software assets — status-control panels, dashboards, self-wake switches, and other tools — open inside the plugin. The standalone Explorer TreeView contribution (`deeptask.htmlApps`) is removed.

## Typed send after a command exits

After the shell has already exited, the next typed send is an `askResponse` continuation for the model, not terminal stdin. A leftover `terminalProcess` with `hasCompleted` no longer intercepts chat; live commands still consume input.

## Verify

- `src/activate/__tests__/htmlAppsExplorer.spec.ts` — filename labels, sorted listing, Simple Browser open, Simple Browser fallback, editor webview fallback, relative resource rewrite, webview `htmlAppsUpdated` posting
- `webview-ui/src/components/kilocode/parallel/__tests__/ParallelRail.spec.tsx` — per-folder html folder beside workspaces, filename rows, click posts `openHtmlApp`
- `webview-ui/src/components/chat/__tests__/ChatView.spec.tsx` — typed send after `exited` is `askResponse`, not `terminalOperation`
- `src/core/webview/__tests__/webviewMessageHandler.spec.ts` — leftover completed `terminalProcess` is not live stdin
