#!/usr/bin/env bun
// Build-time fetch of Provider DB (aggregated all.json) into the single-source
// bundled catalog: apps/desktop/resources/model-db/providers.json
// (daemon build.ts copies it next to the daemon binary; commit the refreshed
// snapshot so packaged/offline builds ship it).

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
// Relative import: root scripts can't resolve the @argos/shared workspace
// subpath, but bun runs the shared TS source directly.
import { ProviderAggregateSchema } from '../packages/shared/src/types/model-db.ts'

const DEFAULT_URL =
  'https://raw.githubusercontent.com/ThinkInAIXYZ/PublicProviderConf/refs/heads/dev/dist/all.json'

const log = (...args: any[]) => console.log('[fetch-provider-db]', ...args)
const warn = (...args: any[]) => console.warn('[fetch-provider-db]', ...args)
const error = (...args: any[]) => console.error('[fetch-provider-db]', ...args)

async function ensureDir(dir: string) {
  await fsp.mkdir(dir, { recursive: true })
}

const PROVIDER_ID_REGEX = /^[a-z0-9][a-z0-9-_]*$/
const MODEL_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9\-_.:/]*$/
const REASONING_EFFORT_VALUES = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']
const VERBOSITY_VALUES = ['low', 'medium', 'high']
const REASONING_MODE_VALUES = ['budget', 'effort', 'level', 'fixed', 'mixed']
const REASONING_VISIBILITY_VALUES = ['hidden', 'summary', 'full', 'mixed']
const isValidLowercaseProviderId = (id: any) =>
  typeof id === 'string' && id === id.toLowerCase() && PROVIDER_ID_REGEX.test(id)
const isValidModelId = (id: any) =>
  typeof id === 'string' && MODEL_ID_REGEX.test(id)

const sanitizeStringArray = (value: any) => {
  if (typeof value === 'string') {
    const normalized = value.trim()
    return normalized ? [normalized] : undefined
  }
  if (!Array.isArray(value)) return undefined
  const values = value.filter((item: any) => typeof item === 'string' && item.trim())
  return values.length ? values : undefined
}

const sanitizeReasoningBudget = (value: any) => {
  if (!value || typeof value !== 'object') return undefined
  const budget: Record<string, any> = {}
  if (typeof value.default === 'number' && Number.isFinite(value.default)) budget.default = value.default
  if (typeof value.min === 'number' && Number.isFinite(value.min)) budget.min = value.min
  if (typeof value.max === 'number' && Number.isFinite(value.max)) budget.max = value.max
  if (typeof value.auto === 'number' && Number.isFinite(value.auto)) budget.auto = value.auto
  if (typeof value.off === 'number' && Number.isFinite(value.off)) budget.off = value.off
  if (typeof value.unit === 'string') budget.unit = value.unit
  return Object.keys(budget).length ? budget : undefined
}

const sanitizeReasoningOptions = (value: any, allowedValues: string[]) => {
  if (!Array.isArray(value)) return undefined
  const values = value.filter((item: any) => typeof item === 'string' && allowedValues.includes(item))
  return values.length ? values : undefined
}

const sanitizeExtraReasoning = (value: any) => {
  if (!value || typeof value !== 'object') return undefined
  const reasoning: Record<string, any> = {}
  if (typeof value.supported === 'boolean') reasoning.supported = value.supported
  if (typeof value.default_enabled === 'boolean') reasoning.default_enabled = value.default_enabled
  if (typeof value.mode === 'string' && REASONING_MODE_VALUES.includes(value.mode)) {
    reasoning.mode = value.mode
  }
  const budget = sanitizeReasoningBudget(value.budget)
  if (budget) reasoning.budget = budget
  if (typeof value.effort === 'string' && REASONING_EFFORT_VALUES.includes(value.effort)) {
    reasoning.effort = value.effort
  }
  const effortOptions = sanitizeReasoningOptions(value.effort_options, REASONING_EFFORT_VALUES)
  if (effortOptions) reasoning.effort_options = effortOptions
  if (typeof value.verbosity === 'string' && VERBOSITY_VALUES.includes(value.verbosity)) {
    reasoning.verbosity = value.verbosity
  }
  const verbosityOptions = sanitizeReasoningOptions(value.verbosity_options, VERBOSITY_VALUES)
  if (verbosityOptions) reasoning.verbosity_options = verbosityOptions
  if (typeof value.level === 'string') reasoning.level = value.level
  const levelOptions = sanitizeStringArray(value.level_options)
  if (levelOptions) reasoning.level_options = levelOptions
  if (typeof value.interleaved === 'boolean') reasoning.interleaved = value.interleaved
  if (typeof value.summaries === 'boolean') reasoning.summaries = value.summaries
  if (typeof value.visibility === 'string' && REASONING_VISIBILITY_VALUES.includes(value.visibility)) {
    reasoning.visibility = value.visibility
  }
  const continuation = sanitizeStringArray(value.continuation)
  if (continuation) reasoning.continuation = continuation
  const notes = sanitizeStringArray(value.notes)
  if (notes) reasoning.notes = notes
  return Object.keys(reasoning).length ? reasoning : undefined
}

function sanitizeAggregateJson(json: any) {
  if (!json || typeof json !== 'object') return null
  const providers = json.providers as Record<string, any>
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return null
  const out = { providers: {} as Record<string, any> }
  for (const [key, p] of Object.entries(providers)) {
    if (!p || typeof p !== 'object') continue
    const pid = p.id ?? key
    if (!isValidLowercaseProviderId(pid)) continue
    if (pid !== key) continue
    const models = Array.isArray(p.models) ? p.models : []
    const sanitizedModels = []
    for (const m of models) {
      if (!m || typeof m !== 'object') continue
      const mid = m.id
      if (!isValidModelId(mid)) continue
      const rlimit = m.limit
      let limit
      if (rlimit && typeof rlimit === 'object') {
        const l: Record<string, any> = {}
        if (typeof rlimit.context === 'number' && Number.isFinite(rlimit.context) && rlimit.context >= 0)
          l.context = rlimit.context
        if (typeof rlimit.output === 'number' && Number.isFinite(rlimit.output) && rlimit.output >= 0)
          l.output = rlimit.output
        if (Object.keys(l).length) limit = l
      }
      let modalities
      const rmods = m.modalities
      if (rmods && typeof rmods === 'object') {
        const inp = Array.isArray(rmods.input) ? rmods.input.filter((v: any) => typeof v === 'string') : undefined
        const outArr = Array.isArray(rmods.output) ? rmods.output.filter((v: any) => typeof v === 'string') : undefined
        if (inp || outArr) modalities = { input: inp, output: outArr }
      }
      // reasoning (object in new schema; boolean legacy)
      let reasoning
      const r = m.reasoning
      if (typeof r === 'boolean') {
        reasoning = { supported: r }
      } else if (r && typeof r === 'object') {
        const rs: Record<string, any> = {}
        if (typeof r.supported === 'boolean') rs.supported = r.supported
        if (typeof r.default === 'boolean') rs.default = r.default
        if (r.budget && typeof r.budget === 'object') {
          const bd: Record<string, any> = {}
          if (typeof r.budget.default === 'number' && Number.isFinite(r.budget.default))
            bd.default = r.budget.default
          if (typeof r.budget.min === 'number' && Number.isFinite(r.budget.min))
            bd.min = r.budget.min
          if (typeof r.budget.max === 'number' && Number.isFinite(r.budget.max))
            bd.max = r.budget.max
          if (Object.keys(bd).length) rs.budget = bd
        }
        // effort / verbosity are nested under reasoning in upstream schema
        const effort = r.effort
        if (typeof effort === 'string' && REASONING_EFFORT_VALUES.includes(effort)) {
          rs.effort = effort
        }
        const verbosity = r.verbosity
        if (typeof verbosity === 'string' && ['low', 'medium', 'high'].includes(verbosity)) {
          rs.verbosity = verbosity
        }
        if (Object.keys(rs).length) reasoning = rs
      }

      let extra_capabilities
      const extraReasoning = sanitizeExtraReasoning(m.extra_capabilities?.reasoning)
      if (extraReasoning) {
        extra_capabilities = { reasoning: extraReasoning }
      }

      // search (new schema)
      let search
      const s = m.search
      if (s && typeof s === 'object') {
        const so: Record<string, any> = {}
        if (typeof s.supported === 'boolean') so.supported = s.supported
        if (typeof s.default === 'boolean') so.default = s.default
        if (typeof s.forced_search === 'boolean') so.forced_search = s.forced_search
        if (typeof s.search_strategy === 'string') so.search_strategy = s.search_strategy
        if (Object.keys(so).length) search = so
      }

      // type (model type: chat, embedding, rerank, imageGeneration)
      // Normalize type values to handle variants like image_generation, image-generation, etc.
      let modelType
      const t = m.type
      if (typeof t === 'string') {
        const normalized = t.toLowerCase().replace(/[_-]/g, '')
        // Map normalized variants to standard format
        if (normalized === 'chat') {
          modelType = 'chat'
        } else if (normalized === 'embedding') {
          modelType = 'embedding'
        } else if (normalized === 'rerank') {
          modelType = 'rerank'
        } else if (normalized === 'imagegeneration' || normalized === 'imagegen') {
          modelType = 'imageGeneration'
        }
      }

      sanitizedModels.push({
        id: mid,
        name: typeof m.name === 'string' ? m.name : undefined,
        display_name: typeof m.display_name === 'string' ? m.display_name : undefined,
        modalities,
        limit,
        temperature: typeof m.temperature === 'boolean' ? m.temperature : undefined,
        tool_call: typeof m.tool_call === 'boolean' ? m.tool_call : undefined,
        reasoning,
        extra_capabilities,
        search,
        attachment: typeof m.attachment === 'boolean' ? m.attachment : undefined,
        open_weights: typeof m.open_weights === 'boolean' ? m.open_weights : undefined,
        knowledge: typeof m.knowledge === 'string' ? m.knowledge : undefined,
        release_date: typeof m.release_date === 'string' ? m.release_date : undefined,
        last_updated: typeof m.last_updated === 'string' ? m.last_updated : undefined,
        cost: typeof m.cost === 'object' ? m.cost : undefined,
        type: modelType
      })
    }
    if (!sanitizedModels.length) continue
    const envArr = Array.isArray(p.env) ? p.env.filter((v: any) => typeof v === 'string') : undefined
    out.providers[pid] = {
      id: pid,
      name: typeof p.name === 'string' ? p.name : undefined,
      display_name: typeof p.display_name === 'string' ? p.display_name : undefined,
      api: typeof p.api === 'string' ? p.api : undefined,
      doc: typeof p.doc === 'string' ? p.doc : undefined,
      env: envArr,
      models: sanitizedModels
    }
  }
  if (Object.keys(out.providers).length === 0) return null
  return out
}

async function main() {
  const url = process.env.PROVIDER_DB_URL || DEFAULT_URL
  // Anchor on the script location so the output lands in the tracked
  // single-source path regardless of the caller's cwd.
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const outDir = path.join(repoRoot, 'apps', 'desktop', 'resources', 'model-db')
  const outFile = path.join(outDir, 'providers.json')
  const tmpFile = outFile + '.tmp'

  await ensureDir(outDir)

  let text
  try {
    log('Fetching', url)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20000)
    const res = await fetch(url, { signal: controller.signal })
    clearTimeout(timeout)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    text = await res.text()
  } catch (e: any) {
    warn('Fetch failed:', e?.message || e)
    if (fs.existsSync(outFile)) {
      warn('Using existing providers.json snapshot')
      return
    }
    error('No existing snapshot found. Failing the build step.')
    process.exit(1)
  }

  if (text.length > 25 * 1024 * 1024) {
    error('Downloaded file too large (>25MB). Aborting.')
    if (!fs.existsSync(outFile)) process.exit(1)
    return
  }

  let json
  try {
    json = JSON.parse(text)
  } catch (e: any) {
    error('Invalid JSON:', e?.message || e)
    if (!fs.existsSync(outFile)) process.exit(1)
    return
  }

  const sanitized = sanitizeAggregateJson(json)
  if (!sanitized) {
    error('No valid providers after sanitization.')
    if (!fs.existsSync(outFile)) process.exit(1)
    return
  }

  // Validate against the runtime contract BEFORE writing: upstream schema
  // drift (e.g. new cost shapes) must fail at refresh — keeping the last good
  // snapshot — instead of producing a catalog the daemon rejects at load
  // (docs/issues/provider-catalog-refresh).
  const validated = ProviderAggregateSchema.safeParse(sanitized)
  if (!validated.success) {
    error('Sanitized catalog failed schema validation:')
    for (const issue of validated.error.issues.slice(0, 5)) {
      error(`  - ${issue.path.join('.')}: ${issue.message}`)
    }
    if (!fs.existsSync(outFile)) process.exit(1)
    warn('Keeping existing providers.json snapshot')
    return
  }

  try {
    await Bun.write(tmpFile, JSON.stringify(sanitized, null, 2))
    try {
      await fsp.rename(tmpFile, outFile)
    } catch (e: any) {
      // Cross-platform replace fallback
      await fsp.rm(outFile, { force: true })
      await fsp.rename(tmpFile, outFile)
    }
    log('Saved to', outFile)
  } catch (e: any) {
    error('Write failed:', e?.message || e)
    if (!fs.existsSync(outFile)) process.exit(1)
  }
}

main().catch((e: any) => {
  error('Unexpected error:', e)
  process.exit(1)
})
