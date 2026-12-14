#!/usr/bin/env bun
// Build-time fetch of the ACP agent registry into the single-source bundled
// snapshot: apps/desktop/resources/acp-registry/{registry.json,icons/*.svg}
// (imported by the desktop bundledAcpRegistry test and resolved at runtime by
// acpRegistryService; commit the refreshed snapshot so packaged/offline builds
// ship it).
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { ACP_CURATED_AGENT_RECORDS } from '../packages/acp-runtime/src/config/acpCuratedAgents.ts'

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
// Anchor on the script location so the output lands in the tracked
// single-source path regardless of the caller's cwd.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT_DIR = path.join(REPO_ROOT, 'apps', 'desktop', 'resources', 'acp-registry')
const OUTPUT_PATH = path.join(OUTPUT_DIR, 'registry.json')
const ICON_OUTPUT_DIR = path.join(OUTPUT_DIR, 'icons')
const ICON_TMP_DIR = path.join(OUTPUT_DIR, '.icons-tmp')
const ACP_REGISTRY_ICON_PREFIX = 'https://cdn.agentclientprotocol.com/registry/'
const SAFE_ICON_ID_PATTERN = /^[A-Za-z0-9._-]+$/

const getCacheableIconAgents = (parsed: any) =>
  Array.isArray(parsed.agents)
    ? parsed.agents.filter((agent: any) => agent?.id && isCacheableRegistryIcon(agent.icon))
    : []

const hasLocalSnapshot = async (): Promise<boolean> => {
  try {
    const parsed = JSON.parse(await Bun.file(OUTPUT_PATH).text())
    const expectedIcons = getCacheableIconAgents(parsed).map((agent: any) => `${sanitizeAgentId(agent.id)}.svg`)
    const localIcons = new Set(await fs.readdir(ICON_OUTPUT_DIR))

    return expectedIcons.every((iconName: string) => localIcons.has(iconName))
  } catch {
    return false
  }
}

const isCacheableRegistryIcon = (icon: any) =>
  typeof icon === 'string' &&
  icon.startsWith(ACP_REGISTRY_ICON_PREFIX) &&
  icon.endsWith('.svg')

const sanitizeAgentId = (agentId: unknown) => {
  const normalized = typeof agentId === 'string' ? agentId.trim() : ''
  if (!normalized || !SAFE_ICON_ID_PATTERN.test(normalized)) {
    throw new Error(`Unsafe ACP agent id for icon cache: ${agentId}`)
  }
  return normalized
}

const writeManifest = async (parsed: any) => {
  const tmpPath = `${OUTPUT_PATH}.tmp`
  await fs.mkdir(OUTPUT_DIR, { recursive: true })
  await Bun.write(tmpPath, JSON.stringify(parsed, null, 2) + '\n')
  await fs.rename(tmpPath, OUTPUT_PATH)
}

const stageIcons = async (parsed: any) => {
  const iconAgents = getCacheableIconAgents(parsed)
  await fs.rm(ICON_TMP_DIR, { recursive: true, force: true })
  await fs.mkdir(ICON_TMP_DIR, { recursive: true })

  await Promise.all(
    iconAgents.map(async (agent: any) => {
      const safeAgentId = sanitizeAgentId(agent.id)
      const response = await fetch(agent.icon)
      if (!response.ok) {
        throw new Error(`Failed to fetch ACP icon ${agent.id}: ${response.status} ${response.statusText}`)
      }

      const text = await response.text()
      await Bun.write(path.join(ICON_TMP_DIR, `${safeAgentId}.svg`), text)
    })
  )

  // Curated agents that upstream doesn't list yet ship a hand-added icon in the
  // bundled snapshot; carry it over so a refresh doesn't delete it.
  const upstreamIds = new Set(iconAgents.map((agent: any) => agent.id))
  let preserved = 0
  for (const record of ACP_CURATED_AGENT_RECORDS) {
    if (upstreamIds.has(record.id)) {
      continue
    }
    const iconName = `${sanitizeAgentId(record.id)}.svg`
    try {
      await fs.copyFile(path.join(ICON_OUTPUT_DIR, iconName), path.join(ICON_TMP_DIR, iconName))
      preserved += 1
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        throw error
      }
    }
  }

  return iconAgents.length + preserved
}

const commitStagedIcons = async () => {
  await fs.rm(ICON_OUTPUT_DIR, { recursive: true, force: true })
  await fs.rename(ICON_TMP_DIR, ICON_OUTPUT_DIR)
}

const main = async () => {
  const response = await fetch(REGISTRY_URL)
  if (!response.ok) {
    throw new Error(`Failed to fetch ACP registry: ${response.status} ${response.statusText}`)
  }

  const text = await response.text()
  const parsed = JSON.parse(text)

  const iconCount = await stageIcons(parsed)
  await writeManifest(parsed)
  await commitStagedIcons()

  console.log(`[fetch-acp-registry] wrote ${OUTPUT_PATH}`)
  console.log(`[fetch-acp-registry] wrote ${iconCount} icons to ${ICON_OUTPUT_DIR}`)
}

main().catch((error: unknown) => {
  fs.rm(ICON_TMP_DIR, { recursive: true, force: true }).catch(() => undefined)
  hasLocalSnapshot()
    .then((cached) => {
      if (cached) {
        console.warn('[fetch-acp-registry] failed:', error)
        console.warn('[fetch-acp-registry] using existing local snapshot')
        return
      }

      console.error('[fetch-acp-registry] failed:', error)
      process.exitCode = 1
    })
    .catch(() => {
      console.error('[fetch-acp-registry] failed:', error)
      process.exitCode = 1
    })
})
