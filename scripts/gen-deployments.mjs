#!/usr/bin/env node
// Generate src/deployments.ts from @meddleware/access-gate-sui's deployment records:
//   Published.toml   — per network: published-at (call target) and original-id (types, events)
//   deployments.json — per network: the shared PlatformConfig id
// `--check` fails (exit 1) when the committed file differs from what the records produce.
//
// Why a generator: the ids are facts about a deployment, recorded once by the Move package that was published. Copying them by hand into this client
// is how a client ends up pointing at a superseded package, so the file is produced from the records and CI (`npm run check:deployments`) fails on drift.
//
// Usage:       node scripts/gen-deployments.mjs [--check]     (npm run gen:deployments / check:deployments)
// Reads:       the installed @meddleware/access-gate-sui (a devDependency, pinned exactly): Published.toml, deployments.json, package.json.
// Writes:      src/deployments.ts (without --check only). Nothing else, and nothing outside the repository.
// Exit codes:  0 written or matching; 1 drift under --check; a thrown error (non-zero) when a record is missing or malformed.
// Node built-ins only: this script adds no dependency.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The repository root, found from this file so the script works from any directory.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// The generated file.
const out = join(root, 'src/deployments.ts')
// Resolve the Move package the way Node would from this repository, so the installed (pinned) copy is the one read.
const require = createRequire(join(root, 'package.json'))
const pkgDir = dirname(require.resolve('@meddleware/access-gate-sui/package.json'))
// Its version goes into the generated header, so a reader sees which release the ids come from.
const { version } = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))

/** `[published.<network>]` tables of Published.toml → { network: { key: value } } (values kept as text). */
function parsePublished(toml) {
  // network name → its key/value pairs.
  const nets = {}
  // The table being read, or null outside a `[published.*]` table.
  let current = null
  for (const raw of toml.split('\n')) {
    const line = raw.trim()
    // A `[published.<network>]` header starts a new table.
    const table = /^\[published\.([A-Za-z0-9_-]+)\]$/.exec(line)
    if (table) {
      current = nets[table[1]] = {}
      continue
    }
    // Any other table (for example `[toolchain]`) is not ours: stop collecting until the next `[published.*]`.
    if (line.startsWith('[')) {
      current = null
      continue
    }
    // `key = "value"` or `key = 123` inside a published table (both kept as text); comments, blank lines and other values (such as `build-config = { … }`) are skipped.
    const kv = /^([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|(\d+))$/.exec(line)
    if (current && kv) current[kv[1]] = kv[2] ?? kv[3]
  }
  return nets
}

/** A Sui object or package id as the records spell it: `0x` and exactly 64 lower-case hex digits. */
const HEX_ID = /^0x[0-9a-f]{64}$/
/**
 * Check that `value` is a well-formed id and return it.
 * @param value - what the record holds
 * @param what - which record, for the error message
 * @throws {Error} if `value` is not a `0x` + 64-hex-digit string (a typo must stop the generator, not ship)
 */
function id(value, what) {
  if (typeof value !== 'string' || !HEX_ID.test(value)) {
    throw new Error(`${what}: expected a 0x-prefixed 64-hex-digit id, got ${JSON.stringify(value)}`)
  }
  return value
}

// The two records, read once. `published` maps a network to its package ids; `objects` maps it to the shared object ids.
const published = parsePublished(readFileSync(join(pkgDir, 'Published.toml'), 'utf8'))
const objects = JSON.parse(readFileSync(join(pkgDir, 'deployments.json'), 'utf8'))
// Sorted, so the output does not depend on the order of the records.
const networks = Object.keys(published).sort()
// An empty table would generate a client that knows no deployment; refuse that rather than publish it.
if (networks.length === 0) throw new Error('Published.toml has no [published.<network>] table')

// One object-literal entry per network, every id validated on the way.
const entries = networks.map((net) => {
  const p = published[net]
  // `original-id`: where the types and events are defined (never changes across upgrades).
  const originalId = id(p['original-id'], `${net} original-id`)
  // `published-at`: the latest version, the target of every call.
  const publishedAt = id(p['published-at'], `${net} published-at`)
  // The shared PlatformConfig object, from the other record.
  const platformConfigId = id(objects[net]?.platformConfigId, `${net} platformConfigId (deployments.json)`)
  // `version`: the package's own version on chain (1 at the first publish, one more for each upgrade of the same package id).
  const chainVersion = Number(p.version)
  if (!Number.isInteger(chainVersion) || chainVersion < 1) throw new Error(`${net} version: expected a positive integer, got ${JSON.stringify(p.version)}`)
  // `toolchain-version`: the Sui CLI that built the published bytecode.
  const toolchain = p['toolchain-version']
  if (typeof toolchain !== 'string' || !/^\d+\.\d+\.\d+$/.test(toolchain)) throw new Error(`${net} toolchain-version: expected a version like 1.85.2, got ${JSON.stringify(toolchain)}`)
  // `generation`: which publication of the package this is. A new generation is a republish under a new package id (an upgrade keeps the id and raises `version`).
  // It is 1 unless deployments.json says otherwise for the network.
  const generation = objects[net]?.generation ?? 1
  if (!Number.isInteger(generation) || generation < 1) throw new Error(`${net} generation (deployments.json): expected a positive integer, got ${JSON.stringify(generation)}`)
  return [
    // A network name that is a valid identifier is written bare; any other is quoted.
    `  ${/^[A-Za-z_$][\w$]*$/.test(net) ? net : `'${net}'`}: {`,
    `    originalId: '${originalId}',`,
    `    publishedAt: '${publishedAt}',`,
    `    generation: ${generation},`,
    `    version: ${chainVersion},`,
    `    toolchain: '${toolchain}',`,
    // The list a version selector would read: today only the current generation is recorded; an earlier one is added here when a republish keeps the old package usable.
    `    generations: [{ generation: ${generation}, originalId: '${originalId}', publishedAt: '${publishedAt}', status: 'current' }],`,
    `    platformConfigId: '${platformConfigId}',`,
    `  },`,
  ].join('\n')
})

// The whole generated file. Its comments are written here, because a generated file is documented at its generator.
const source = `// Generated by scripts/gen-deployments.mjs from @meddleware/access-gate-sui@${version} — do not edit.
// Regenerate with \`npm run gen:deployments\` after bumping that package.
//
// Role: the one place this client learns which package and shared objects a network uses. A deployment that is not recorded here is an error, never a
// guess (see \`accessGateDeployment\`). Exported through the \`@meddleware/access-gate-client/deployments\` subpath.

/** One publication of the package: which generation, where it lives and whether it is the one in use. */
export interface DeploymentGeneration {
  /** The generation number (1 for the first publication). */
  generation: number
  /** Package id the types and events are defined at. */
  originalId: string
  /** The call target of that generation. */
  publishedAt: string
  /** \`current\` for the generation the client calls; \`previous\` for one kept only so existing objects can still be read. */
  status: 'current' | 'previous'
}

/** One network's \`access_gate\` deployment. */
export interface AccessGateDeployment {
  /** Package id the types and events are defined at (never changes across upgrades). */
  originalId: string
  /** Latest package version: the call target for transactions. */
  publishedAt: string
  /** Which publication of the package this is (1 for the first; a new generation is a republish under a new package id). */
  generation: number
  /** The package's own version on chain (1 at the first publish, one more for each upgrade of the same package id). */
  version: number
  /** The Sui CLI version that built the published package. */
  toolchain: string
  /** Every recorded generation, newest data last; a version selector reads this. Today it holds the current generation only. */
  generations: readonly DeploymentGeneration[]
  /** The shared \`PlatformConfig\` object. */
  platformConfigId: string
}

/** Every recorded \`access_gate\` deployment, by network. */
export const ACCESS_GATE_DEPLOYMENTS = {
${entries.join('\n')}
} as const satisfies Record<string, AccessGateDeployment>

/** The networks that have a recorded deployment (today: the keys of \`ACCESS_GATE_DEPLOYMENTS\`). */
export type AccessGateNetwork = keyof typeof ACCESS_GATE_DEPLOYMENTS

/**
 * The \`access_gate\` deployment on \`network\`.
 *
 * @throws {Error} if there is no deployment recorded for \`network\`.
 */
export function accessGateDeployment(network: string): AccessGateDeployment {
  // \`Object.hasOwn\` so a name like \`constructor\` or \`__proto__\` is not found on the prototype chain.
  const deployment = Object.hasOwn(ACCESS_GATE_DEPLOYMENTS, network) ? (ACCESS_GATE_DEPLOYMENTS as Record<string, AccessGateDeployment>)[network] : undefined
  if (!deployment) throw new Error(\`no access_gate deployment recorded for \${network}\`)
  return deployment
}
`

// `--check`: compare, do not write (what CI runs).
if (process.argv.includes('--check')) {
  let current = ''
  try {
    current = readFileSync(out, 'utf8')
  } catch {
    // missing file is drift
  }
  // Any difference at all (a changed id, a version bump, a hand edit) is drift.
  if (current !== source) {
    console.error('src/deployments.ts is out of date with @meddleware/access-gate-sui — run `npm run gen:deployments`.')
    process.exit(1)
  }
  console.log(`src/deployments.ts matches @meddleware/access-gate-sui@${version}.`)
} else {
  // The default: write the file.
  writeFileSync(out, source)
  console.log(`Wrote src/deployments.ts from @meddleware/access-gate-sui@${version} (${networks.join(', ')}).`)
}
