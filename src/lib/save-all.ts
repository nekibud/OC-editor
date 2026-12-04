'use client'

import { exportAllDataZip } from '@/lib/export'
import { getWindowHost } from '@/lib/window-chrome'

export type SaveAllKind = 'manual' | 'auto'

export const AUTO_SAVE_ENABLED_KEY = 'oc-auto-save-enabled'
export const AUTO_SAVE_MINUTES_KEY = 'oc-auto-save-minutes'
export const AUTO_SAVE_DEFAULT_MINUTES = 10
export const AUTO_SAVE_MINUTES_OPTIONS = [5, 10, 15, 30, 60] as const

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
  return `${kind === 'auto' ? 'oc-auto-save' : 'oc-save-all'}-${stamp()}.zip`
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

/**
 * 全量导出采用和“导出 ZIP 备份”相同的数据源，包含角色、国家、事件、
 * 词条、小说、时期、自定义分类、地图与嵌入图片。
 * WebView2 壳会把以 oc-auto-save-/oc-save-all- 开头的下载直接放进 saves 文件夹。
 * 只有宿主确认文件已完整落盘，这里才会 resolve。
 */
export async function saveAllSnapshot(kind: SaveAllKind): Promise<{ name: string; size: number }> {
  const name = saveAllFileName(kind)
  const completion = canUseSaveFolder() ? waitForSaveResult(name) : null
  const result = await exportAllDataZip({ fileName: name })
  if (completion) await completion
  return result
}

export function openSaveFolder(): boolean {
  const webview = bridge()
  if (!webview) return false
  webview.postMessage({ type: 'oc-save', action: 'open' })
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
