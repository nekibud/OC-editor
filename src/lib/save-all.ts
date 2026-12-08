'use client'

import { buildAllDataZip } from '@/lib/export'
import { downloadBlob } from '@/lib/zip'
import { getWindowHost } from '@/lib/window-chrome'
import { reportSaveStatus } from '@/lib/save-status'

export type SaveAllKind = 'manual' | 'auto'

export const AUTO_SAVE_ENABLED_KEY = 'oc-auto-save-enabled'
export const AUTO_SAVE_MINUTES_KEY = 'oc-auto-save-minutes'
export const AUTO_SAVE_DEFAULT_MINUTES = 10
export const AUTO_SAVE_MINUTES_OPTIONS = [5, 10, 15, 30, 60] as const

const CHUNK_SIZE = 256 * 1024

interface WebView2Bridge {
  postMessage: (message: unknown) => void
  addEventListener: (type: 'message', listener: (event: { data?: unknown }) => void) => void
  removeEventListener: (type: 'message', listener: (event: { data?: unknown }) => void) => void
}

function bridge(): WebView2Bridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { chrome?: { webview?: WebView2Bridge } }).chrome?.webview
}

function stamp(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}${String(now.getMilliseconds()).padStart(3, '0')}`
}

export function saveAllFileName(kind: SaveAllKind): string {
  // 同一毫秒内连续点击“保存所有”时，随机后缀避免两次写入同一个 .part。
  const unique = Math.random().toString(16).slice(2, 6)
  return `${kind === 'auto' ? 'oc-auto-save' : 'oc-save-all'}-${stamp()}-${unique}.zip`
}

function waitForSaveResult(name: string): Promise<void> {
  const webview = bridge()
  if (!webview) return Promise.resolve()
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      webview.removeEventListener('message', listener)
      if (error) reject(error)
      else resolve()
    }
    const listener = (event: { data?: unknown }): void => {
      const data = event.data as
        | { type?: string; ok?: boolean; name?: unknown; error?: unknown }
        | undefined
      if (data?.type !== 'oc-save-result' || data.name !== name) return
      if (data.ok) finish()
      else finish(new Error(typeof data.error === 'string' ? data.error : '备份写入失败'))
    }
    const timer = window.setTimeout(() => finish(new Error('等待备份写入超时')), 180_000)
    webview.addEventListener('message', listener)
  })
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const block = 0x8000
  for (let offset = 0; offset < bytes.length; offset += block) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + block))
  }
  return btoa(binary)
}

/**
 * 不经过浏览器下载接口，直接把 ZIP 分块交给 WebView2 宿主写入 saves。
 * 这在 MSIX 包内也能工作，不依赖 DownloadStarting 的路径权限。
 */
async function sendNativeSnapshot(
  name: string,
  blob: Blob,
  target: 'saves' | 'dialog',
  onProgress?: (ratio: number) => void,
): Promise<void> {
  const webview = bridge()
  if (!webview) throw new Error('当前环境不支持直接写入 saves')
  const requestId =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  const bytes = new Uint8Array(await blob.arrayBuffer())
  webview.postMessage({
    type: 'oc-save',
    action: 'begin',
    requestId,
    name,
    size: bytes.byteLength,
    target,
  })
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, bytes.byteLength))
    webview.postMessage({
      type: 'oc-save',
      action: 'chunk',
      requestId,
      data: toBase64(chunk),
    })
    // 让出事件循环，避免 12MB+ 的快照连续阻塞编辑界面。
    onProgress?.(Math.min(1, (offset + chunk.byteLength) / bytes.byteLength))
    if ((offset / CHUNK_SIZE) % 8 === 7) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    }
  }
  onProgress?.(1)
  webview.postMessage({ type: 'oc-save', action: 'end', requestId })
}

/**
 * 全量导出采用和“导出 ZIP 备份”相同的数据源，包含角色、国家、事件、
 * 词条、小说、时期、自定义分类、地图与嵌入图片。
 * WebView2 壳直接写入 saves；只有宿主确认文件已完整落盘，这里才会 resolve。
 */
async function writeSnapshot(
  name: string,
  blob: Blob,
  target: 'saves' | 'dialog',
): Promise<void> {
  const completion = waitForSaveResult(name)
  await sendNativeSnapshot(name, blob, target, (ratio) => {
    reportSaveStatus({ phase: 'writing', progress: 0.2 + ratio * 0.75 })
  })
  await completion
}

export async function saveAllSnapshot(
  kind: SaveAllKind,
  options?: { target?: 'saves' | 'dialog' },
): Promise<{ name: string; size: number }> {
  const name = saveAllFileName(kind)
  reportSaveStatus({ phase: 'building', kind, progress: 0.05, name, message: '' })
  try {
    const { blob } = await buildAllDataZip({ fileName: name })
    reportSaveStatus({ phase: 'writing', kind, progress: 0.2, name, size: blob.size })
    if (canUseSaveFolder()) {
      if (options?.target === 'dialog') {
        await writeSnapshot(name, blob, 'dialog')
      } else {
        try {
          await writeSnapshot(name, blob, 'saves')
        } catch (error) {
          // 手动保存失败时给用户一个选择目录的兜底；自动保存不能弹窗。
          if (kind !== 'manual') throw error
          await writeSnapshot(name, blob, 'dialog')
        }
      }
    } else {
      downloadBlob(blob, name)
    }
    reportSaveStatus({
      phase: 'success',
      kind,
      progress: 1,
      name,
      size: blob.size,
      message: '',
    })
    return { name, size: blob.size }
  } catch (error) {
    reportSaveStatus({
      phase: 'error',
      kind,
      progress: 0,
      name,
      message: error instanceof Error ? error.message : '保存失败',
    })
    throw error
  }
}

export function saveAllSnapshotAs(): Promise<{ name: string; size: number }> {
  return saveAllSnapshot('manual', { target: 'dialog' })
}

export function openSaveFolder(): boolean {
  const webview = bridge()
  if (!webview) return false
  webview.postMessage({ type: 'oc-save', action: 'open' })
  return true
}

export function openDataFolder(): boolean {
  const webview = bridge()
  if (!webview) return false
  webview.postMessage({ type: 'oc-save', action: 'open-data' })
  return true
}

export function canUseSaveFolder(): boolean {
  return getWindowHost() === 'webview2'
}

export function latestSaveName(): Promise<string | null> {
  const webview = bridge()
  if (!webview) return Promise.resolve(null)
  return new Promise((resolve) => {
    let settled = false
    const finish = (name: string | null): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      webview.removeEventListener('message', listener)
      resolve(name)
    }
    const listener = (event: { data?: unknown }): void => {
      const data = event.data as { type?: string; name?: unknown } | undefined
      if (data?.type !== 'oc-latest-save') return
      finish(typeof data.name === 'string' ? data.name : null)
    }
    const timer = window.setTimeout(() => finish(null), 2500)
    webview.addEventListener('message', listener)
    webview.postMessage({ type: 'oc-save', action: 'latest' })
  })
}

export function readAutoSaveEnabled(): boolean {
  if (typeof window === 'undefined') return false
  const stored = window.localStorage.getItem(AUTO_SAVE_ENABLED_KEY)
  // 默认开启：没有显式关闭过的用户自动获得每 10 分钟一次的恢复点。
  return stored === null ? true : stored === 'true'
}

export function writeAutoSaveEnabled(enabled: boolean): void {
  window.localStorage.setItem(AUTO_SAVE_ENABLED_KEY, enabled ? 'true' : 'false')
}

export function readAutoSaveMinutes(): number {
  if (typeof window === 'undefined') return AUTO_SAVE_DEFAULT_MINUTES
  const value = Number(window.localStorage.getItem(AUTO_SAVE_MINUTES_KEY))
  return AUTO_SAVE_MINUTES_OPTIONS.includes(value as (typeof AUTO_SAVE_MINUTES_OPTIONS)[number])
    ? value
    : AUTO_SAVE_DEFAULT_MINUTES
}

export function writeAutoSaveMinutes(minutes: number): void {
  window.localStorage.setItem(AUTO_SAVE_MINUTES_KEY, String(minutes))
}
