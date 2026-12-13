import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { unzipSync } from 'fflate'
import {
  CUA_DARWIN_HELPER_APP_NAME,
  CUA_DARWIN_HELPER_BUNDLE_IDENTIFIER,
  CUA_DARWIN_HELPER_EXECUTABLE_NAME,
  findDisallowedDarwinLoadPaths,
  parseDarwinLinkedLibraries,
  parseDarwinRpaths
} from './cua-macos-contract.ts'
import { signMacHelperForRelease } from './sign-cua-helper.ts'
import { parseCuaToolCatalog } from './cua-tool-catalog-contract.ts'
import { writeCuaRuntimeIntegrityDescriptor } from './package-plugin.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = process.env.ARGOS_ROOT_DIR
  ? path.resolve(process.env.ARGOS_ROOT_DIR)
  : path.resolve(__dirname, '..')
const pluginDir = process.env.ARGOS_CUA_PLUGIN_DIR
  ? path.resolve(process.env.ARGOS_CUA_PLUGIN_DIR)
  : path.join(rootDir, 'plugins', 'cua')
const vendorRoot = process.env.ARGOS_CUA_VENDOR_ROOT
  ? path.resolve(process.env.ARGOS_CUA_VENDOR_ROOT)
  : path.join(pluginDir, 'vendor', 'cua-driver')
const upstreamMetadataPath = path.join(vendorRoot, 'upstream.json')
const helperBinaryName = 'cua-driver'
const upstreamDarwinHelperAppDirName = 'CuaDriver.app'
const upstreamDarwinThemeAuthoringExecutableName = 'cua-cursor-theme'
export const darwinHelperAppDirName = CUA_DARWIN_HELPER_APP_NAME
export const darwinHelperBinaryName = CUA_DARWIN_HELPER_EXECUTABLE_NAME
export const darwinHelperBundleIdentifier = CUA_DARWIN_HELPER_BUNDLE_IDENTIFIER
const darwinHelperBundleName = 'Argos Computer Use'

const targetAssetKeys: Record<string, string> = {
  'darwin/arm64': 'darwin-arm64',
  'darwin/x64': 'darwin-x64',
  'win32/x64': 'windows-x64',
  'win32/arm64': 'windows-arm64',
  'linux/x64': 'linux-x64'
}

const executableByTarget: Record<string, string> = {
  darwin: path.join(darwinHelperAppDirName, 'Contents', 'MacOS', darwinHelperBinaryName),
  win32: `${helperBinaryName}.exe`,
  linux: helperBinaryName
}

function parseArgs(argv: string[]) {
  const args = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!arg.startsWith('--')) {
      continue
    }
    const key = arg.slice(2)
    const next = argv[index + 1]
    if (next && !next.startsWith('--')) {
      args.set(key, next)
      index += 1
    } else {
      args.set(key, 'true')
    }
  }
  return args
}

function run(command: string, args: string[], options: any = {}) {
  console.log(`$ ${command} ${args.join(' ')}`)
  execFileSync(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
    ...options
  })
}

function read(command: string, args: string[], options: any = {}) {
  return execFileSync(command, args, {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options
  }).trim()
}

function ensureTool(command: string, args: string[] = ['--version']) {
  const result = spawnSync(command, args, { stdio: 'ignore' })
  if (result.error) {
    throw new Error(`Required tool is missing: ${command}`)
  }
}

async function pathExists(targetPath: string) {
  try {
    await fs.access(targetPath)
    return true
  } catch {
    return false
  }
}

async function readUpstreamMetadata() {
  let metadata: any
  try {
    metadata = await Bun.file(upstreamMetadataPath).json()
  } catch (error) {
    throw new Error(
      `Unable to read CUA upstream metadata at ${path.relative(rootDir, upstreamMetadataPath)}: ${error instanceof Error ? error.message : error}`
    )
  }

  const requiredFields = [
    'sourceKind',
    'upstreamRepo',
    'tag',
    'commit',
    'version',
    'updatedAt',
    'releaseUrl',
    'checksumsAsset',
    'checksumsSha256'
  ]
  for (const field of requiredFields) {
    if (typeof metadata[field] !== 'string' || metadata[field].length === 0) {
      throw new Error(`CUA upstream metadata is missing required string field: ${field}`)
    }
  }
  if (metadata.sourceKind !== 'upstream-release') {
    throw new Error(`CUA vendor sourceKind must be upstream-release, got ${metadata.sourceKind}`)
  }
  if (!metadata.assets || typeof metadata.assets !== 'object') {
    throw new Error('CUA upstream metadata must declare release assets')
  }
  if (!/^[a-f0-9]{64}$/.test(metadata.checksumsSha256)) {
    throw new Error('CUA upstream metadata has an invalid checksumsSha256')
  }
  for (const [assetKey, asset] of Object.entries(metadata.assets)) {
    if (!asset || typeof asset !== 'object' || !/^[a-f0-9]{64}$/.test((asset as any).sha256 ?? '')) {
      throw new Error(`CUA upstream metadata has an invalid sha256 for ${assetKey}`)
    }
  }
  return metadata
}

function getTarget(platform: string, arch: string, metadata: any) {
  const target = `${platform}/${arch}`
  const assetKey = targetAssetKeys[target]
  if (!assetKey) {
    const unsupported = metadata.unsupportedTargets ?? []
    const reason = unsupported.includes(target) ? 'unsupported' : 'unknown'
    throw new Error(`CUA plugin runtime target ${target} is ${reason}`)
  }

  const asset = metadata.assets[assetKey]
  if (!asset || typeof asset.name !== 'string') {
    throw new Error(`CUA upstream metadata is missing asset mapping for ${target}`)
  }

  return {
    target,
    assetKey,
    assetName: asset.name
  }
}

function downloadUrl(metadata: any, assetName: string) {
  return `https://github.com/trycua/cua/releases/download/${metadata.tag}/${assetName}`
}

async function downloadFile(url: string, outputPath: string) {
  if (await pathExists(outputPath)) {
    return
  }

  try {
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`)
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    await fs.mkdir(path.dirname(outputPath), { recursive: true })
    await Bun.write(outputPath, buffer)
  } catch (error) {
    await fs.rm(outputPath, { force: true })
    throw error
  }
}

async function sha256File(filePath: string) {
  const hash = createHash('sha256')
  hash.update(await Bun.file(filePath).bytes())
  return hash.digest('hex')
}

function parseChecksums(contents: string) {
  const checksums = new Map<string, string>()
  for (const line of contents.split(/\r?\n/)) {
    const match = line.trim().match(/^([a-f0-9]{64})\s+(.+)$/i)
    if (match) {
      checksums.set(match[2].trim(), match[1].toLowerCase())
    }
  }
  return checksums
}

async function verifyChecksum(checksumsPath: string, assetPath: string, assetName: string) {
  const checksums = parseChecksums(await Bun.file(checksumsPath).text())
  const expected = checksums.get(assetName)
  if (!expected) {
    await fs.rm(checksumsPath, { force: true })
    throw new Error(`checksums.txt does not contain ${assetName}`)
  }
  const actual = await sha256File(assetPath)
  if (actual !== expected) {
    await fs.rm(assetPath, { force: true })
    throw new Error(`Checksum mismatch for ${assetName}. Expected ${expected}, got ${actual}`)
  }
}

async function verifyPinnedChecksum(filePath: string, expectedHash: string, label: string) {
  const actual = await sha256File(filePath)
  if (actual !== expectedHash) {
    await fs.rm(filePath, { force: true })
    throw new Error(`Checksum mismatch for ${label}. Expected ${expectedHash}, got ${actual}`)
  }
}

async function extractArchive(archivePath: string, outputDir: string) {
  await fs.rm(outputDir, { recursive: true, force: true })
  await fs.mkdir(outputDir, { recursive: true })
  if (archivePath.endsWith('.zip')) {
    const files = unzipSync(await Bun.file(archivePath).bytes())
    for (const [relativePath, content] of Object.entries(files)) {
      if (relativePath.endsWith('/')) {
        continue
      }
      const normalized = relativePath.replace(/\\/g, '/')
      if (normalized.startsWith('/') || normalized.includes('..') || /^[A-Za-z]:/.test(normalized)) {
        throw new Error(`Unsafe CUA release archive path: ${relativePath}`)
      }
      const outputPath = path.resolve(outputDir, ...normalized.split('/').filter(Boolean))
      const relativeToRoot = path.relative(outputDir, outputPath)
      if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
        throw new Error(`CUA release archive path escapes extraction root: ${relativePath}`)
      }
      await fs.mkdir(path.dirname(outputPath), { recursive: true })
      await Bun.write(outputPath, content)
    }
    return
  }

  ensureTool('tar', ['--version'])
  run('tar', ['-xzf', archivePath, '-C', outputDir])
}

async function collectFiles(dir: string) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(entryPath)))
    } else if (entry.isFile()) {
      files.push(entryPath)
    }
  }
  return files
}

async function findFirst(root: string, predicate: (file: string) => boolean) {
  const files = await collectFiles(root)
  return files.find(predicate)
}

async function findDirectory(root: string, directoryName: string) {
  const entries = await fs.readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name)
    if (entry.isDirectory() && entry.name === directoryName) {
      return entryPath
    }
    if (entry.isDirectory()) {
      const nested = await findDirectory(entryPath, directoryName)
      if (nested) {
        return nested
      }
    }
  }
  return undefined
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function escapeXml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function upsertPlistString(contents: string, key: string, value: string) {
  const escapedKey = escapeRegExp(key)
  const nextEntry = `    <key>${key}</key>\n    <string>${escapeXml(value)}</string>`
  const existingPattern = new RegExp(`(<key>${escapedKey}</key>\\s*)<string>[^<]*</string>`)
  if (existingPattern.test(contents)) {
    return contents.replace(existingPattern, `$1<string>${escapeXml(value)}</string>`)
  }

  const dictCloseIndex = contents.lastIndexOf('</dict>')
  if (dictCloseIndex === -1) {
    throw new Error(`CUA macOS helper Info.plist is missing </dict>`)
  }
  return `${contents.slice(0, dictCloseIndex)}${nextEntry}\n${contents.slice(dictCloseIndex)}`
}

export async function rewriteDarwinHelperInfoPlist(appPath: string) {
  const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist')
  let contents = await Bun.file(infoPlistPath).text()
  contents = upsertPlistString(contents, 'CFBundleIdentifier', darwinHelperBundleIdentifier)
  contents = upsertPlistString(contents, 'CFBundleName', darwinHelperBundleName)
  contents = upsertPlistString(contents, 'CFBundleDisplayName', darwinHelperBundleName)
  contents = upsertPlistString(contents, 'CFBundleExecutable', darwinHelperBinaryName)
  await Bun.write(infoPlistPath, contents)
}

async function renameDarwinHelperExecutable(appPath: string) {
  const macOsDir = path.join(appPath, 'Contents', 'MacOS')
  const upstreamExecutable = path.join(macOsDir, helperBinaryName)
  const argosExecutable = path.join(macOsDir, darwinHelperBinaryName)
  if (await pathExists(argosExecutable)) {
    await fs.rm(upstreamExecutable, { force: true })
    return
  }
  if (!(await pathExists(upstreamExecutable))) {
    throw new Error(`CUA macOS archive is missing ${helperBinaryName}`)
  }
  await fs.rename(upstreamExecutable, argosExecutable)
}

async function assertDarwinHelperExecutableClosure(appPath: string) {
  const macOsDir = path.join(appPath, 'Contents', 'MacOS')
  const entries = await fs.readdir(macOsDir, { withFileTypes: true })
  const valid =
    entries.length === 1 &&
    entries[0].name === darwinHelperBinaryName &&
    entries[0].isFile()
  if (!valid) {
    throw new Error(
      `CUA macOS helper Contents/MacOS must contain only the regular file ${darwinHelperBinaryName}; found: ${entries.map((entry) => entry.name).sort().join(', ') || 'none'}`
    )
  }
}

export async function normalizeDarwinHelperBundle(appPath: string) {
  await renameDarwinHelperExecutable(appPath)
  await fs.rm(
    path.join(appPath, 'Contents', 'MacOS', upstreamDarwinThemeAuthoringExecutableName),
    { force: true }
  )
  await assertDarwinHelperExecutableClosure(appPath)
  await rewriteDarwinHelperInfoPlist(appPath)
  await fs.rm(path.join(appPath, 'Contents', '_CodeSignature'), { recursive: true, force: true })
  await fs.rm(path.join(appPath, 'Contents', 'CodeResources'), { force: true })
}

export async function stageDarwinRuntime(extractDir: string, runtimeDir: string) {
  const sourceApp = await findDirectory(extractDir, upstreamDarwinHelperAppDirName)
  if (!sourceApp) {
    throw new Error(`CUA macOS archive is missing ${upstreamDarwinHelperAppDirName}`)
  }
  const targetApp = path.join(runtimeDir, darwinHelperAppDirName)
  await fs.cp(sourceApp, targetApp, {
    recursive: true,
    force: true
  })
  await normalizeDarwinHelperBundle(targetApp)
}

export async function stageWindowsRuntime(extractDir: string, runtimeDir: string) {
  const driver = await findFirst(extractDir, (file) => path.basename(file) === 'cua-driver.exe')
  if (!driver) {
    throw new Error('CUA Windows archive is missing cua-driver.exe')
  }
  await fs.copyFile(driver, path.join(runtimeDir, 'cua-driver.exe'))
  await fs.rm(path.join(runtimeDir, 'cua-driver-uia.exe'), { force: true })
}

async function stageLinuxRuntime(extractDir: string, runtimeDir: string) {
  const driver = await findFirst(
    extractDir,
    (file) => path.basename(file) === 'cua-driver' && !file.endsWith('.exe')
  )
  if (!driver) {
    throw new Error('CUA Linux archive is missing cua-driver')
  }
  const target = path.join(runtimeDir, 'cua-driver')
  await fs.copyFile(driver, target)
  await fs.chmod(target, 0o755)
}

async function stageRuntime(targetPlatform: string, targetArch: string, extractDir: string) {
  const runtimeDir = path.join(pluginDir, 'runtime', targetPlatform, targetArch)
  await fs.rm(runtimeDir, { recursive: true, force: true })
  await fs.mkdir(runtimeDir, { recursive: true })

  if (targetPlatform === 'darwin') {
    await stageDarwinRuntime(extractDir, runtimeDir)
  } else if (targetPlatform === 'win32') {
    await stageWindowsRuntime(extractDir, runtimeDir)
  } else if (targetPlatform === 'linux') {
    await stageLinuxRuntime(extractDir, runtimeDir)
  } else {
    throw new Error(`Unsupported CUA runtime platform: ${targetPlatform}`)
  }

  const executable = path.join(runtimeDir, executableByTarget[targetPlatform])
  if (!(await pathExists(executable))) {
    throw new Error(`Staged CUA runtime is missing executable: ${executable}`)
  }
  if (targetPlatform !== 'win32') {
    await fs.chmod(executable, 0o755)
  }
  return { runtimeDir, executable }
}

function canRunTarget(targetPlatform: string, targetArch: string) {
  return process.platform === targetPlatform && process.arch === targetArch
}

function isLinuxGlibcLoaderMismatch(output: string) {
  return /libc\.so\.6/.test(output) && /GLIBC_\d+\.\d+/.test(output) && /not found/.test(output)
}

function smokeCheck(executable: string, targetPlatform: string, targetArch: string) {
  if (!canRunTarget(targetPlatform, targetArch)) {
    console.log(`Skipping CUA runtime smoke check for non-host target ${targetPlatform}/${targetArch}`)
    return
  }

  const result = spawnSync(executable, ['--version'], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    const output = `${result.stderr || ''}${result.stdout || ''}`
    if (targetPlatform === 'linux' && isLinuxGlibcLoaderMismatch(output)) {
      console.warn(
        `Skipping CUA runtime smoke check because the host glibc loader cannot execute ${targetPlatform}/${targetArch}: ${output.trim()}`
      )
      return
    }
    throw new Error(
      `CUA runtime smoke check failed with exit code ${result.status}: ${result.stderr || result.stdout}`
    )
  }
  console.log((result.stdout || result.stderr).trim())
}

export async function generateCuaToolCatalog(
  executable: string,
  outputPath: string,
  expectedVersion: string,
  { readCommand = read }: { readCommand?: typeof read } = {}
) {
  let parsed: any
  try {
    parsed = JSON.parse(
      readCommand(executable, ['dump-docs', '--type', 'mcp', '--pretty'], {
        timeout: 30_000,
        windowsHide: true
      })
    )
  } catch (error) {
    throw new Error(
      `Unable to generate CUA MCP tool catalog: ${error instanceof Error ? error.message : error}`
    )
  }
  const catalog = parseCuaToolCatalog(parsed, `${executable} dump-docs --type mcp`)
  if (catalog.version !== expectedVersion) {
    throw new Error(
      `CUA MCP tool catalog version mismatch. Expected ${expectedVersion}, got ${catalog.version}`
    )
  }
  await Bun.write(outputPath, `${JSON.stringify(catalog, null, 2)}\n`)
  return catalog
}

function validateDarwinArchitecture(executable: string, targetPlatform: string, targetArch: string) {
  if (targetPlatform !== 'darwin' || process.platform !== 'darwin') {
    return
  }
  ensureTool('/usr/bin/lipo', ['-info', process.execPath])
  const expected = targetArch === 'x64' ? 'x86_64' : targetArch
  const archs = read('/usr/bin/lipo', ['-archs', executable]).split(/\s+/).filter(Boolean)
  if (!archs.includes(expected)) {
    throw new Error(`Helper arch mismatch. Expected ${expected}, got ${archs.join(', ')}`)
  }
}

export function inspectDarwinExecutable(
  executable: string,
  { readCommand = read }: { readCommand?: typeof read } = {}
) {
  return {
    rpaths: parseDarwinRpaths(readCommand('/usr/bin/otool', ['-l', executable])),
    linkedLibraries: parseDarwinLinkedLibraries(
      readCommand('/usr/bin/otool', ['-L', executable])
    )
  }
}

export function inspectDarwinArchitectures(
  executable: string,
  { readCommand = read }: { readCommand?: typeof read } = {}
) {
  const architectures = readCommand('/usr/bin/lipo', ['-archs', executable])
    .split(/\s+/)
    .filter(Boolean)
  if (
    architectures.length === 0 ||
    architectures.some((architecture) => !/^[A-Za-z0-9_]+$/.test(architecture))
  ) {
    throw new Error(`Unable to determine CUA helper architectures: ${executable}`)
  }
  return [...new Set(architectures)]
}

function assertAllowedDarwinLinkedLibraries(linkedLibraries: any, executable: string) {
  const disallowed = findDisallowedDarwinLoadPaths(linkedLibraries)
  if (disallowed.length > 0) {
    throw new Error(
      `CUA helper contains non-system linked libraries (${disallowed.join(', ')}): ${executable}`
    )
  }
}

function assertAllowedDarwinRpaths(rpaths: any, executable: string) {
  const disallowed = findDisallowedDarwinLoadPaths(rpaths)
  if (disallowed.length > 0) {
    throw new Error(
      `CUA helper still contains non-system RPATHs after sanitation (${disallowed.join(', ')}): ${executable}`
    )
  }
}

function enforceThinDarwinLoadPathContract(
  executable: string,
  {
    inspectExecutable = inspectDarwinExecutable,
    runCommand = run,
    initialInspection
  }: {
    inspectExecutable?: typeof inspectDarwinExecutable
    runCommand?: typeof run
    initialInspection?: any
  } = {}
) {
  const before = initialInspection ?? inspectExecutable(executable)
  assertAllowedDarwinLinkedLibraries(before.linkedLibraries, executable)

  const removedRpaths = findDisallowedDarwinLoadPaths(before.rpaths)
  for (const rpath of removedRpaths) {
    runCommand('/usr/bin/install_name_tool', ['-delete_rpath', rpath, executable])
  }

  const after = inspectExecutable(executable)
  assertAllowedDarwinLinkedLibraries(after.linkedLibraries, executable)
  assertAllowedDarwinRpaths(after.rpaths, executable)
  return { removedRpaths }
}

export function enforceDarwinLoadPathContract(
  executable: string,
  {
    inspectExecutable = inspectDarwinExecutable,
    inspectArchitectures = inspectDarwinArchitectures,
    ensureToolAvailable = ensureTool,
    runCommand = run,
    enforceSlice = (slicePath, initialInspection) =>
      enforceThinDarwinLoadPathContract(slicePath, {
        inspectExecutable,
        runCommand,
        initialInspection
      }),
    makeTemporaryDirectory = (prefix) => fsSync.mkdtempSync(prefix),
    readMode = (targetPath) => fsSync.statSync(targetPath).mode,
    applyMode = (targetPath, mode) => fsSync.chmodSync(targetPath, mode),
    replaceFile = (sourcePath, targetPath) => fsSync.renameSync(sourcePath, targetPath),
    removeTemporaryDirectory = (targetPath) =>
      fsSync.rmSync(targetPath, { recursive: true, force: true })
  }: {
    inspectExecutable?: typeof inspectDarwinExecutable
    inspectArchitectures?: typeof inspectDarwinArchitectures
    ensureToolAvailable?: typeof ensureTool
    runCommand?: typeof run
    enforceSlice?: (slicePath: string, initialInspection?: any) => { removedRpaths: string[] }
    makeTemporaryDirectory?: (prefix: string) => string
    readMode?: (targetPath: string) => number
    applyMode?: (targetPath: string, mode: number) => void
    replaceFile?: (sourcePath: string, targetPath: string) => void
    removeTemporaryDirectory?: (targetPath: string) => void
  } = {}
) {
  const initialInspection = inspectExecutable(executable)
  assertAllowedDarwinLinkedLibraries(initialInspection.linkedLibraries, executable)
  if (findDisallowedDarwinLoadPaths(initialInspection.rpaths).length === 0) {
    return { removedRpaths: [] }
  }

  ensureToolAvailable('/usr/bin/install_name_tool', ['-help'])
  ensureToolAvailable('/usr/bin/lipo', ['-info', process.execPath])
  const architectures = inspectArchitectures(executable)
  let removedRpaths: string[]
  if (architectures.length === 1) {
    removedRpaths = enforceSlice(executable, initialInspection).removedRpaths
  } else {
    const temporaryDirectory = makeTemporaryDirectory(`${executable}.load-paths-`)
    const slicePaths = []
    let sanitationError: any
    try {
      removedRpaths = []
      for (const architecture of architectures) {
        const slicePath = path.join(
          temporaryDirectory,
          `${architecture}-${path.basename(executable)}`
        )
        runCommand('/usr/bin/lipo', [
          '-thin',
          architecture,
          executable,
          '-output',
          slicePath
        ])
        slicePaths.push(slicePath)
        removedRpaths.push(...enforceSlice(slicePath).removedRpaths)
      }

      const rebuiltExecutable = path.join(temporaryDirectory, path.basename(executable))
      runCommand('/usr/bin/lipo', ['-create', ...slicePaths, '-output', rebuiltExecutable])
      const rebuiltInspection = inspectExecutable(rebuiltExecutable)
      assertAllowedDarwinLinkedLibraries(
        rebuiltInspection.linkedLibraries,
        rebuiltExecutable
      )
      assertAllowedDarwinRpaths(rebuiltInspection.rpaths, rebuiltExecutable)
      const rebuiltArchitectures = inspectArchitectures(rebuiltExecutable)
      if (
        rebuiltArchitectures.length !== architectures.length ||
        architectures.some(
          (architecture) => !rebuiltArchitectures.includes(architecture)
        )
      ) {
        throw new Error(
          `CUA helper architecture set changed during sanitation: ${architectures.join(', ')} -> ${rebuiltArchitectures.join(', ')}`
        )
      }
      applyMode(rebuiltExecutable, readMode(executable) & 0o777)
      replaceFile(rebuiltExecutable, executable)
    } catch (error) {
      sanitationError = error
    }
    try {
      removeTemporaryDirectory(temporaryDirectory)
    } catch (cleanupError) {
      if (sanitationError) {
        throw new AggregateError(
          [sanitationError, cleanupError],
          'CUA helper sanitation failed and temporary slice cleanup was incomplete'
        )
      }
      throw cleanupError
    }
    if (sanitationError) {
      throw sanitationError
    }
  }

  removedRpaths = [...new Set(removedRpaths)]
  if (removedRpaths.length > 0) {
    console.info(`Removed CUA helper build-machine RPATHs: ${removedRpaths.join(', ')}`)
  }
  return { removedRpaths }
}

function adHocSignDarwinHelper(appPath: string, entitlementsPath: string) {
  run('/usr/bin/codesign', [
    '--force',
    '--sign',
    '-',
    '--entitlements',
    entitlementsPath,
    '--options',
    'runtime',
    '--timestamp=none',
    appPath
  ])
}

async function signDarwinHelper(runtimeDir: string, targetPlatform: string, packagePurpose?: string) {
  if (targetPlatform !== 'darwin' || process.platform !== 'darwin') {
    return null
  }
  ensureTool('codesign', ['--version'])
  const helperAppPath = path.join(runtimeDir, darwinHelperAppDirName)
  const entitlementsPath = path.join(pluginDir, 'build', 'entitlements.plist')
  const releaseSigned = await signMacHelperForRelease({
    appPath: helperAppPath,
    entitlementsPath,
    cwd: rootDir
  })
  if (!releaseSigned) {
    adHocSignDarwinHelper(helperAppPath, entitlementsPath)
  }
  return { purpose: releaseSigned ? 'distribution' : packagePurpose ?? 'development' }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const targetPlatform = String(
    args.get('platform') ?? process.env.TARGET_PLATFORM ?? process.platform
  ).toLowerCase()
  const targetArch = String(
    args.get('arch') ?? process.env.TARGET_ARCH ?? process.arch
  ).toLowerCase()
  const packagePurpose = args.get('purpose')
  const metadata = await readUpstreamMetadata()
  const target = getTarget(targetPlatform, targetArch, metadata)
  if (!canRunTarget(targetPlatform, targetArch)) {
    throw new Error(
      `CUA MCP tool catalog must be generated on its native target; host is ${process.platform}/${process.arch}, target is ${targetPlatform}/${targetArch}`
    )
  }
  const cacheDir = process.env.ARGOS_CUA_DOWNLOAD_CACHE
    ? path.resolve(process.env.ARGOS_CUA_DOWNLOAD_CACHE)
    : path.join(os.tmpdir(), 'argos-cua-driver-cache', metadata.tag)
  const workRoot = path.join(
    os.tmpdir(),
    'argos-cua-plugin-build',
    `${metadata.tag}-${targetPlatform}-${targetArch}-${process.pid}`
  )
  const extractDir = path.join(workRoot, 'extract')
  const assetPath = path.join(cacheDir, target.assetName)
  const checksumsPath = path.join(cacheDir, metadata.checksumsAsset)

  let buildError: any
  try {
    await downloadFile(downloadUrl(metadata, metadata.checksumsAsset), checksumsPath)
    await verifyPinnedChecksum(
      checksumsPath,
      metadata.checksumsSha256,
      metadata.checksumsAsset
    )
    await downloadFile(downloadUrl(metadata, target.assetName), assetPath)
    await verifyPinnedChecksum(assetPath, metadata.assets[target.assetKey].sha256, target.assetName)
    await verifyChecksum(checksumsPath, assetPath, target.assetName)
    await extractArchive(assetPath, extractDir)

    const { runtimeDir, executable } = await stageRuntime(targetPlatform, targetArch, extractDir)
    validateDarwinArchitecture(executable, targetPlatform, targetArch)
    if (targetPlatform === 'darwin' && process.platform === 'darwin') {
      enforceDarwinLoadPathContract(executable)
    }
    const signingResult = await signDarwinHelper(runtimeDir, targetPlatform, packagePurpose)
    smokeCheck(executable, targetPlatform, targetArch)
    await generateCuaToolCatalog(
      executable,
      path.join(runtimeDir, 'tool-catalog.json'),
      metadata.version
    )
    const stat = await fs.stat(executable)
    if (stat.size === 0) {
      throw new Error('Staged CUA runtime is invalid')
    }
    const { descriptorPath } = await writeCuaRuntimeIntegrityDescriptor(pluginDir, {
      targetPlatform,
      targetArch,
      purpose: signingResult?.purpose ?? packagePurpose
    })
    console.log(
      `Generated CUA runtime integrity descriptor: ${path.relative(rootDir, descriptorPath)}`
    )

    const relativeRuntimePath = path.relative(rootDir, runtimeDir)
    console.log(`CUA Driver ${metadata.tag} staged at ${relativeRuntimePath}`)
  } catch (error) {
    buildError = error
  }

  try {
    await fs.rm(workRoot, { recursive: true, force: true })
  } catch (cleanupError) {
    if (buildError) {
      throw new AggregateError(
        [buildError, cleanupError],
        'CUA runtime build failed and temporary workspace cleanup was incomplete'
      )
    }
    throw cleanupError
  }
  if (buildError) {
    throw buildError
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
