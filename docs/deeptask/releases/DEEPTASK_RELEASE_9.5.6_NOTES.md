# Deeptask 9.5.6

## Explorer `html` apps folder

The Explorer sidebar now shows an `html` folder above the workspace file tree (`order: -100`). Every workspace `*.html` file is listed as an app (basename, excluding `node_modules` / `.git` / `dist` / `out` / `build` / `EXTRA/output`). Clicking opens Simple Browser in the editor; if that command is missing (typical on VSCodium), a script-enabled webview panel loads the file and rewrites relative `src`/`href` onto the webview origin.

## Verify

- `src/activate/__tests__/htmlAppsExplorer.spec.ts` — labels, sorted listing, Simple Browser open, Simple Browser fallback, editor webview fallback, relative resource rewrite, tree-item click wiring
