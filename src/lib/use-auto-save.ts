'use client'

import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import {
  AUTO_SAVE_MINUTES_KEY,
  readAutoSaveEnabled,
  readAutoSaveMinutes,
  saveAllSnapshot,
} from '@/lib/save-all'

const SETTINGS_EVENT = 'oc-auto-save-settings-changed'

export function notifyAutoSaveSettingsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SETTINGS_EVENT))
  }
}

/** 自动保存只写 saves 文件夹，不阻塞 UI。失败不弹窗，避免每分钟打扰创作。 */
export function useAutoSave(): void {
  const savingRef = useRef(false)

  useEffect(() => {
    let timer: number | null = null

    const clear = (): void => {
      if (timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
    }

    const schedule = (): void => {
      clear()
      if (!readAutoSaveEnabled()) return
      const minutes = readAutoSaveMinutes()
      timer = window.setInterval(() => {
        if (savingRef.current) return
        savingRef.current = true
        void saveAllSnapshot('auto')
          .catch((error) => {
            console.warn('[auto-save] failed:', error)
            toast.error(
              `自动保存失败：${error instanceof Error ? error.message : '请检查 saves 文件夹'}`,
            )
          })
          .finally(() => {
            savingRef.current = false
          })
      }, Math.max(1, minutes) * 60_000)
    }

    const handleStorage = (event: StorageEvent): void => {
      if (event.key === AUTO_SAVE_MINUTES_KEY || event.key === 'oc-auto-save-enabled') schedule()
    }
    const handleSettings = (): void => schedule()

    schedule()
    window.addEventListener('storage', handleStorage)
    window.addEventListener(SETTINGS_EVENT, handleSettings)
    return () => {
      clear()
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener(SETTINGS_EVENT, handleSettings)
    }
  }, [])
}
