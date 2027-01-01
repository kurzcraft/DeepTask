const SNAPSHOT_NODE_PATTERN = /^\s*uid=(\S+)\s+([A-Za-z][A-Za-z0-9]*)\s+"((?:[^"\\]|\\.)*)"/gm

function decodeSnapshotName(value) {
  try {
    return JSON.parse(`"${value}"`)
  } catch {
    return value
  }
}

export function findUploadTarget(snapshotText, accessibleName) {
  const expectedName = String(accessibleName || "").trim()
  if (!expectedName) {
    throw new Error("upload requires a non-empty accessibility name")
  }

  const matches = []
  for (const match of String(snapshotText || "").matchAll(SNAPSHOT_NODE_PATTERN)) {
    const [, uid, role, encodedName] = match
    const name = decodeSnapshotName(encodedName)
    if (role === "button" && name === expectedName) {
      matches.push({ uid, role, name })
    }
  }

  if (matches.length === 0) {
    throw new Error(`No upload button has accessibility name: ${expectedName}`)
  }
  if (matches.length > 1) {
    const candidates = matches.map(({ uid, role }) => `${uid} (${role})`).join(", ")
    throw new Error(
      `Accessibility name is ambiguous: ${expectedName}; matching nodes: ${candidates}`,
    )
  }

  return matches[0]
}
