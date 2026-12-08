'use client'

export type SaveStatusPhase = 'idle' | 'building' | 'writing' | 'success' | 'error'
export type SaveStatusKind = 'manual' | 'auto'

export interface SaveStatus {
  phase: SaveStatusPhase
  kind: SaveStatusKind
  progress: number
  name?: string
  size?: number
  message?: string
  at: number
}

const EVENT = 'oc-save-status'

let current: SaveStatus = {
  phase: 'idle',
  kind: 'manual',
  progress: 0,
  at: 0,
}

export function reportSaveStatus(patch: Partial<SaveStatus>): void {
  if (typeof window === 'undefined') return
  current = { ...current, ...patch, at: Date.now() }
  window.dispatchEvent(new CustomEvent<SaveStatus>(EVENT, { detail: current }))
}

export function getSaveStatus(): SaveStatus {
  return current
}

export function subscribeSaveStatus(listener: (status: SaveStatus) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (event: Event): void => {
    listener((event as CustomEvent<SaveStatus>).detail)
  }
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}
