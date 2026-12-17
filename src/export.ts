// The portable form of a gate's settings (FU-0186, ADR-0013 commitment 2): a versioned JSON document of what an operator configured on chain, so another tool can read it and a person can keep a record
// of what they set, with a reader that refuses anything it cannot fully check.
//
// Pure functions over plain data: no network, no storage, no clock (the caller passes the export time). Everything in it is public on-chain state of the gate and the NFT's default look: the object ids
// are public, and nothing secret exists in a `Gate` (an `AdminCap` id names the capability, it does not grant it: ownership of the object does). A `u64` is written as a decimal string, because a
// JSON number loses exactness above 2^53.

import type { CommissionTerms, GatePolicy, OwnedGate } from './types.js'

/** The `schema` member of the document; the number is the format's version and changes only with a breaking change. */
export const GATE_SETTINGS_SCHEMA = 'meddleware.access-gate-settings/1'

/** A gate's settings as read back: the on-chain values with their `u64` fields as `bigint`. */
export interface GateSettings {
  /** The shared `Gate` object id. */
  gateId: string
  /** The `AdminCap` object id of the gate (public; possession is by ownership). */
  adminCapId: string
  /** The network the gate lives on, when the exporter knew it. */
  network?: string
  /** Price in MIST charged by `purchase` (0 = free). */
  priceMist: bigint
  /** Address that receives the operator share of each paid `purchase`. */
  paymentRecipient: string
  /** 0 = unlimited passes; N = single-use passes with N uses. */
  defaultUses: bigint
  /** Whether newly minted passes are soulbound. */
  soulbound: boolean
  /** Whether a single-use pass is deleted at zero uses. */
  autoBurnAtZero: boolean
  /** Whether `purchase` is disabled. */
  paused: boolean
  /** Whether the gate was made immutable. */
  frozen: boolean
  /** Default pass display name. */
  nftName: string
  /** Default pass image URL. */
  nftImageUrl: string
  /** Default pass description. */
  nftDescription: string
  /** The restrictions fixed at creation. */
  policy: GatePolicy
  /** The commission snapshotted at freeze, or `null`. */
  lockedCommission: CommissionTerms | null
  /** Whether the free-gate fee has been paid. */
  freeFeePaid: boolean
}

/** What the exporter may add about where the gate is. */
export interface GateSettingsContext {
  /** The network name. */
  network?: string
  /** The export time; supplied by the caller so this module reads no clock. */
  exportedAt: Date
}

/** A file that is not gate settings of this format; the message names the rule it broke and never repeats the file's content. */
export class GateSettingsFormatError extends Error {
  /** @param message What was wrong, in words a person can act on. */
  constructor(message: string) {
    super(message)
    this.name = 'GateSettingsFormatError'
  }
}

/** A Sui object id or address: `0x` and 64 lower-case hex digits. */
const OBJECT_ID = /^0x[0-9a-f]{64}$/
/** A network name as this client spells it. */
const NETWORK = /^[a-z][a-z0-9-]{0,30}$/
/** RFC 3339 in UTC with a `Z`. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/
/** A `u64` written as a decimal string. */
const U64 = /^(0|[1-9]\d{0,19})$/
/** The largest `u64`. */
const U64_MAX = 18_446_744_073_709_551_615n
/** The longest text a reader accepts for a name, an image URL or a description (they are stored on chain in full, but a file this long is not a gate). */
const MAX_TEXT = 4096

/** The JSON text of a gate's settings: two-space indent, members in a fixed order, one trailing newline. */
export function gateSettingsToJson(gate: OwnedGate, ctx: GateSettingsContext): string {
  // Written member by member (not by spreading `gate`), so a field added to the type later is a decision here and nothing leaks by accident.
  const doc = {
    schema: GATE_SETTINGS_SCHEMA,
    exportedAt: ctx.exportedAt.toISOString(),
    ...(ctx.network ? { network: ctx.network } : {}),
    gateId: gate.gateId,
    adminCapId: gate.adminCapId,
    priceMist: gate.priceMist.toString(),
    paymentRecipient: gate.paymentRecipient,
    defaultUses: gate.defaultUses.toString(),
    soulbound: gate.soulbound,
    autoBurnAtZero: gate.autoBurnAtZero,
    paused: gate.paused,
    frozen: gate.frozen,
    nftName: gate.nftName,
    nftImageUrl: gate.nftImageUrl,
    nftDescription: gate.nftDescription,
    policy: {
      freezeRequiresUnpaused: gate.policy.freezeRequiresUnpaused,
      lockCommissionOnFreeze: gate.policy.lockCommissionOnFreeze,
      pauseBlocksDecryption: gate.policy.pauseBlocksDecryption,
      pauseBlocksAccess: gate.policy.pauseBlocksAccess,
    },
    lockedCommission: gate.lockedCommission ? { bps: gate.lockedCommission.bps.toString(), minMist: gate.lockedCommission.minMist.toString() } : null,
    freeFeePaid: gate.freeFeePaid,
  }
  return `${JSON.stringify(doc, null, 2)}\n`
}

/** A member that must be a string matching `re`. */
function text(o: Record<string, unknown>, key: string, re: RegExp, what: string): string {
  const v = o[key]
  if (typeof v !== 'string' || !re.test(v)) throw new GateSettingsFormatError(`${key} is not ${what}`)
  return v
}

/** A member that must be a `u64` written as a decimal string; returned as a `bigint`. */
function u64(o: Record<string, unknown>, key: string): bigint {
  const n = BigInt(text(o, key, U64, 'a whole number written as text'))
  if (n > U64_MAX) throw new GateSettingsFormatError(`${key} is larger than a u64`)
  return n
}

/** A member that must be a boolean. */
function bool(o: Record<string, unknown>, key: string): boolean {
  const v = o[key]
  if (typeof v !== 'boolean') throw new GateSettingsFormatError(`${key} must be true or false`)
  return v
}

/** A member that must be a string of at most {@link MAX_TEXT} characters (it may be empty). */
function words(o: Record<string, unknown>, key: string): string {
  const v = o[key]
  if (typeof v !== 'string' || v.length > MAX_TEXT) throw new GateSettingsFormatError(`${key} must be text of at most ${MAX_TEXT} characters`)
  return v
}

/** A member that must be an object (not null, not a list). */
function obj(o: Record<string, unknown>, key: string): Record<string, unknown> {
  const v = o[key]
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new GateSettingsFormatError(`${key} must be an object`)
  return v as Record<string, unknown>
}

/** Read a gate-settings file. Anything that is not this format, is of another version, or has a bad member throws {@link GateSettingsFormatError}. */
export function parseGateSettingsJson(input: string): GateSettings & { exportedAt: string } {
  if (input.length > 100_000) throw new GateSettingsFormatError('the file is larger than gate settings can be')
  let doc: unknown
  try {
    doc = JSON.parse(input)
  } catch {
    throw new GateSettingsFormatError('the file is not JSON')
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new GateSettingsFormatError('the file is not gate settings')
  const o = doc as Record<string, unknown>
  // A different schema string is refused, so a file of a later version is never half-understood.
  if (o.schema !== GATE_SETTINGS_SCHEMA) throw new GateSettingsFormatError(`the file is not ${GATE_SETTINGS_SCHEMA}`)
  const policy = obj(o, 'policy')
  let lockedCommission: CommissionTerms | null = null
  if (o.lockedCommission !== null) {
    const c = obj(o, 'lockedCommission')
    lockedCommission = { bps: u64(c, 'bps'), minMist: u64(c, 'minMist') }
  }
  const out: GateSettings & { exportedAt: string } = {
    exportedAt: text(o, 'exportedAt', TIMESTAMP, 'a UTC time'),
    gateId: text(o, 'gateId', OBJECT_ID, 'a Sui object id'),
    adminCapId: text(o, 'adminCapId', OBJECT_ID, 'a Sui object id'),
    priceMist: u64(o, 'priceMist'),
    paymentRecipient: text(o, 'paymentRecipient', OBJECT_ID, 'a Sui address'),
    defaultUses: u64(o, 'defaultUses'),
    soulbound: bool(o, 'soulbound'),
    autoBurnAtZero: bool(o, 'autoBurnAtZero'),
    paused: bool(o, 'paused'),
    frozen: bool(o, 'frozen'),
    nftName: words(o, 'nftName'),
    nftImageUrl: words(o, 'nftImageUrl'),
    nftDescription: words(o, 'nftDescription'),
    policy: {
      freezeRequiresUnpaused: bool(policy, 'freezeRequiresUnpaused'),
      lockCommissionOnFreeze: bool(policy, 'lockCommissionOnFreeze'),
      pauseBlocksDecryption: bool(policy, 'pauseBlocksDecryption'),
      pauseBlocksAccess: bool(policy, 'pauseBlocksAccess'),
    },
    lockedCommission,
    freeFeePaid: bool(o, 'freeFeePaid'),
  }
  if (o.network !== undefined) out.network = text(o, 'network', NETWORK, 'a network name')
  return out
}
