// Tests of the portable gate settings (FU-0186): they round-trip with their u64 fields exact, only the documented members are written, every refusal is exercised, and the published schema names the members the code writes.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GATE_SETTINGS_SCHEMA, GateSettingsFormatError, gateSettingsToJson, parseGateSettingsJson } from '../src/export.js'
import type { OwnedGate } from '../src/types.js'

/** An id from one byte. */
const id = (b: string): string => `0x${b.repeat(32)}`
/** A gate with every field set, including a u64 above 2^53 and a locked commission. */
const gate: OwnedGate = {
  gateId: id('ab'),
  adminCapId: id('cd'),
  priceMist: 18_446_744_073_709_551_615n,
  paymentRecipient: id('01'),
  defaultUses: 10n,
  soulbound: true,
  autoBurnAtZero: false,
  paused: false,
  frozen: true,
  nftName: 'Relay pass',
  nftImageUrl: 'https://example.org/p.png',
  nftDescription: '',
  policy: { freezeRequiresUnpaused: true, lockCommissionOnFreeze: true, pauseBlocksDecryption: false, pauseBlocksAccess: true },
  lockedCommission: { bps: 20n, minMist: 1000n },
  freeFeePaid: false,
}
/** The export time. */
const at = new Date('2026-12-17T10:00:00.000Z')
/** Whether `fn` throws a format error whose message contains `part`. */
const refuses = (fn: () => unknown, part: string): void => {
  expect(fn).toThrow(GateSettingsFormatError)
  expect(fn).toThrow(part)
}

describe('gate settings export', () => {
  // Round trip, with the largest u64 intact and the null commission case too.
  it('round-trips with exact u64 values', () => {
    const back = parseGateSettingsJson(gateSettingsToJson(gate, { network: 'testnet', exportedAt: at }))
    expect(back).toEqual({ ...gate, network: 'testnet', exportedAt: at.toISOString() })
    expect(back.priceMist).toBe(18_446_744_073_709_551_615n)
    const free = { ...gate, priceMist: 0n, lockedCommission: null }
    expect(parseGateSettingsJson(gateSettingsToJson(free, { exportedAt: at }))).toEqual({ ...free, exportedAt: at.toISOString() })
  })

  // A member added to the object later, or a secret attached by mistake, is not written.
  it('writes only documented members', () => {
    const text = gateSettingsToJson({ ...gate, secret: 'SECRET' } as OwnedGate, { exportedAt: at })
    expect(text).not.toContain('SECRET')
    expect(text.endsWith('}\n')).toBe(true)
    expect(Object.keys(JSON.parse(text))[0]).toBe('schema')
  })

  // Every refusal.
  it('refuses a file that is not exactly this format', () => {
    const edit = (f: (d: Record<string, unknown>) => void): string => {
      const d = JSON.parse(gateSettingsToJson(gate, { exportedAt: at })) as Record<string, unknown>
      f(d)
      return JSON.stringify(d)
    }
    refuses(() => parseGateSettingsJson('{'), 'not JSON')
    refuses(() => parseGateSettingsJson('[]'), 'not gate settings')
    refuses(() => parseGateSettingsJson('x'.repeat(100_001)), 'larger')
    refuses(() => parseGateSettingsJson(edit((d) => (d.schema = 'meddleware.access-gate-settings/2'))), GATE_SETTINGS_SCHEMA)
    refuses(() => parseGateSettingsJson(edit((d) => (d.gateId = '0x2'))), 'gateId')
    refuses(() => parseGateSettingsJson(edit((d) => (d.priceMist = 5))), 'priceMist')
    refuses(() => parseGateSettingsJson(edit((d) => (d.priceMist = '-1'))), 'priceMist')
    refuses(() => parseGateSettingsJson(edit((d) => (d.priceMist = '18446744073709551616'))), 'larger than a u64')
    refuses(() => parseGateSettingsJson(edit((d) => (d.defaultUses = '01'))), 'defaultUses')
    refuses(() => parseGateSettingsJson(edit((d) => (d.paused = 'no'))), 'paused')
    refuses(() => parseGateSettingsJson(edit((d) => (d.nftName = 'x'.repeat(4097)))), 'nftName')
    refuses(() => parseGateSettingsJson(edit((d) => delete d.policy)), 'policy')
    refuses(() => parseGateSettingsJson(edit((d) => ((d.policy as Record<string, unknown>).pauseBlocksAccess = 1))), 'pauseBlocksAccess')
    refuses(() => parseGateSettingsJson(edit((d) => (d.lockedCommission = { bps: '20' }))), 'minMist')
    refuses(() => parseGateSettingsJson(edit((d) => delete d.lockedCommission)), 'lockedCommission')
    refuses(() => parseGateSettingsJson(edit((d) => (d.network = 'Test Net'))), 'network')
    refuses(() => parseGateSettingsJson(edit((d) => (d.exportedAt = 'yesterday'))), 'exportedAt')
  })

  // The published schema names exactly the members the code writes.
  it('is described by the published schema', () => {
    const schema = JSON.parse(readFileSync(new URL('../schemas/access-gate-settings.schema.json', import.meta.url), 'utf8')) as {
      required: string[]
      properties: Record<string, { const?: string }>
    }
    const doc = JSON.parse(gateSettingsToJson(gate, { network: 'testnet', exportedAt: at })) as Record<string, unknown>
    expect(schema.properties.schema?.const).toBe(GATE_SETTINGS_SCHEMA)
    expect(Object.keys(doc).sort()).toEqual(Object.keys(schema.properties).sort())
    expect(Object.keys(JSON.parse(gateSettingsToJson(gate, { exportedAt: at }))).sort()).toEqual([...schema.required].sort())
  })
})
