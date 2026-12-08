'use client'

import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Loader2,
  RotateCcw,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  getSaveStatus,
  subscribeSaveStatus,
  type SaveStatus,
} from '@/lib/save-status'
import { openDataFolder, openSaveFolder, saveAllSnapshot } from '@/lib/save-all'

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function titleFor(status: SaveStatus): string {
  if (status.phase === 'building') return '正在整理备份数据…'
  if (status.phase === 'writing') return '正在写入备份…'
  if (status.phase === 'success') return status.kind === 'auto' ? '自动备份已保存' : '备份已保存'
  if (status.phase === 'error') return status.kind === 'auto' ? '自动备份失败' : '备份失败'
  return ''
}

export function SaveStatusIndicator() {
  const [status, setStatus] = useState<SaveStatus>(() => getSaveStatus())
  const [visible, setVisible] = useState(() => getSaveStatus().phase !== 'idle')
  const hideTimer = useRef<number | null>(null)

  useEffect(() => {
    return subscribeSaveStatus((next) => {
      setStatus(next)
      if (hideTimer.current !== null) {
        window.clearTimeout(hideTimer.current)
        hideTimer.current = null
      }
      if (next.phase === 'idle') {
        setVisible(false)
        return
      }
      setVisible(true)
      if (next.phase === 'success') {
        hideTimer.current = window.setTimeout(() => setVisible(false), 8000)
      }
    })
  }, [])

  useEffect(() => {
    return () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current)
    }
  }, [])

  if (!visible || status.phase === 'idle') return null

  const progress = Math.max(0, Math.min(1, status.progress))
  const isError = status.phase === 'error'
  const isBusy = status.phase === 'building' || status.phase === 'writing'

  const handleClose = (): void => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current)
    setVisible(false)
  }

  const handleRetry = async (): Promise<void> => {
    try {
      await saveAllSnapshot('manual')
    } catch (error) {
      toast.error(`重试失败：${error instanceof Error ? error.message : '请检查保存目录'}`)
    }
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-10 right-4 z-[80] w-[330px] max-w-[calc(100vw-2rem)] rounded-xl border bg-paper/95 p-3 shadow-lg backdrop-blur-md ${
        isError ? 'border-error/40' : 'border-line'
      }`}
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0">
          {isError ? (
            <AlertTriangle size={17} strokeWidth={2} className="text-error" />
          ) : status.phase === 'success' ? (
            <CheckCircle2 size={17} strokeWidth={2} className="text-success" />
          ) : (
            <Loader2 size={17} strokeWidth={2} className="animate-spin text-ink-muted" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-ink">{titleFor(status)}</p>
          <p className="mt-0.5 truncate text-[10px] text-ink-muted">
            {isError
              ? status.message
              : isBusy
                ? `${Math.round(progress * 100)}% · ${
                    status.size ? formatBytes(status.size) : '准备数据'
                  }`
                : `${status.name ?? '备份文件'}${status.size ? ` · ${formatBytes(status.size)}` : ''}`}
          </p>
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label="关闭保存状态"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-faint hover:bg-black/5 hover:text-ink dark:hover:bg-white/5"
        >
          <X size={13} strokeWidth={2} />
        </button>
      </div>

      {isBusy ? (
        <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
          <div
            className="h-full rounded-full bg-ink-muted transition-[width] duration-200"
            style={{ width: `${Math.max(4, progress * 100)}%` }}
          />
        </div>
      ) : null}

      {isError ? (
        <div className="mt-2.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleRetry()}
            className="flex h-7 items-center gap-1 rounded border border-line px-2 text-[10px] text-ink-muted hover:border-line-hover hover:text-ink"
          >
            <RotateCcw size={11} strokeWidth={2} />
            重试
          </button>
          <button
            type="button"
            onClick={() => {
              if (!openSaveFolder()) openDataFolder()
            }}
            className="flex h-7 items-center gap-1 rounded border border-line px-2 text-[10px] text-ink-muted hover:border-line-hover hover:text-ink"
          >
            <FolderOpen size={11} strokeWidth={2} />
            打开目录
          </button>
        </div>
      ) : status.phase === 'success' ? (
        <div className="mt-2.5 flex justify-end">
          <button
            type="button"
            onClick={() => {
              if (!openSaveFolder()) openDataFolder()
            }}
            className="flex h-7 items-center gap-1 rounded border border-line px-2 text-[10px] text-ink-muted hover:border-line-hover hover:text-ink"
          >
            <FolderOpen size={11} strokeWidth={2} />
            打开备份目录
          </button>
        </div>
      ) : null}
    </div>
  )
}
