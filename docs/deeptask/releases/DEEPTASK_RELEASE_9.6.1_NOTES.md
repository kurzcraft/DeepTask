# Deeptask 9.6.1

## Paperclip screenshot and comment

The paperclip `@` menu now includes **Screenshot and comment** next to Add Image. Choosing it captures a screen region (`gnome-screenshot -a` / ImageMagick `import` on Linux, `screencapture -i` on macOS, Snipping Tool clipboard on Windows), then asks for an optional comment.

The captured PNG is appended as a composer image attachment. A non-empty comment is appended to the current input instead of replacing it.

Falsification: the paperclip list has no screenshot item; the captured image never becomes an attachment; a typed comment overwrites existing composer text.

## Cancel/pause and left-rail titles

Cancel/pause no longer re-injects the last already-persisted user turn. Rehydration stays on `resume_task` instead of painting a duplicate user message and restarting inference.

Left-rail session and conversation titles only reserve button padding on hover, or when a cancelled row keeps Resume visible. Idle titles fill the row.

Background command rows keep relative path + pid as the label, with the `purpose` JSON string as the tooltip.

## Verify

- `src/integrations/misc/__tests__/capture-screenshot.spec.ts`
- `webview-ui/src/utils/__tests__/context-mentions.spec.ts`
- `src/core/kilocode/parallel/__tests__/lastNewConversation.spec.ts`
- `src/core/task/__tests__/Task.spec.ts` (`does not auto-continue a parked last user turn on pause restoration`)
- `webview-ui/src/components/kilocode/parallel/__tests__/ParallelRail.spec.tsx` (`reserves title padding only when hover or cancelled buttons occupy the row`)
