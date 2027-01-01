import assert from "node:assert/strict"
import test from "node:test"

import { findUploadTarget } from "./upload-target.mjs"

test("finds one node by exact accessibility name", () => {
  const snapshot = `
uid=1_0 RootWebArea "Upload"
  uid=1_1 button "Choose file"
  uid=1_2 button "Submit"
`

  assert.deepEqual(findUploadTarget(snapshot, "Choose file"), {
    uid: "1_1",
    role: "button",
    name: "Choose file",
  })
})

test("decodes escaped accessibility names", () => {
  const snapshot = String.raw`uid=2_4 button "Choose \"release\" file"`

  assert.equal(findUploadTarget(snapshot, 'Choose "release" file').uid, "2_4")
})

test("rejects a missing accessibility name", () => {
  assert.throws(
    () => findUploadTarget('uid=1_1 button "Choose file"', "Other file"),
    /No upload button has accessibility name: Other file/,
  )
})

test("ignores a same-name static label", () => {
  const snapshot = `
uid=1_1 StaticText "Choose file"
uid=1_2 button "Choose file"
`

  assert.equal(findUploadTarget(snapshot, "Choose file").uid, "1_2")
})

test("rejects ambiguous exact button matches", () => {
  const snapshot = `
uid=1_1 button "Choose file"
uid=1_2 button "Choose file"
`

  assert.throws(
    () => findUploadTarget(snapshot, "Choose file"),
    /Accessibility name is ambiguous.*1_1 \(button\).*1_2 \(button\)/,
  )
})

test("rejects an empty accessibility name", () => {
  assert.throws(
    () => findUploadTarget('uid=1_1 button "Choose file"', "  "),
    /requires a non-empty accessibility name/,
  )
})
