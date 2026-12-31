# Deeptask 9.6.1

## Paperclip screenshot and comment

The paperclip `@` menu now includes **Screenshot and comment** next to Add Image. Choosing it captures a screen region (`gnome-screenshot -a` / ImageMagick `import` on Linux, `screencapture -i` on macOS, Snipping Tool clipboard on Windows), then asks for an optional comment.

The captured PNG is appended as a composer image attachment. A non-empty comment is appended to the current input instead of replacing it.

Falsification: the paperclip list has no screenshot item; the captured image never becomes an attachment; a typed comment overwrites existing composer text.

## Verify

- `src/integrations/misc/__tests__/capture-screenshot.spec.ts`
- `webview-ui/src/utils/__tests__/context-mentions.spec.ts`
- `src/core/kilocode/parallel/__tests__/lastNewConversation.spec.ts`
