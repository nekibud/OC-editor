'use client'

import { useState, useMemo, useCallback, useEffect } from 'react'
import { withTouchFeedback } from '@/lib/animation'
import { Plus, Search, Pencil, Trash2, GripVertical } from 'lucide-react'
import type { Country } from '@/types'
import { stripHtml } from '@/lib/utils'
import { extractCountryPreview } from '@/lib/document-utils'
import { DeleteButton } from '@/components/shared/DeleteButton'
import { useLongPress } from '@/lib/useLongPress'
import { MobileActionSheet, type ActionItem } from '@/components/shared/MobileActionSheet'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Avatar } from '@/components/shared/Avatar'
import { getImageUrl, resolveImageUrl } from '@/lib/image-service'
import { accentGradient, resolveAccentColor } from '@/lib/entity-accent'
import { Separator } from '@/components/ui/separator'
import { useCountryList } from '../hooks/useCountries'
import { SortViewControls, SortSelect } from '@/components/shared/SortViewControls'
import type { SortOption, ViewMode } from '@/components/shared/SortViewControls'
import { useDevice } from '@/lib/use-device'
import { MobileFilterBar } from '@/components/layout/MobileFilterBar'
import { MobileFab } from '@/components/layout/MobileFab'
import { OcavExportButton } from '@/components/shared/OcavExportButton'
import { toast } from 'sonner'
import { exportCountriesOcav } from '@/lib/ocav'
import { getActiveWorldId, WORLD_CHANGED_EVENT } from '@/lib/world-scope'

function readViewPreference(): ViewMode {
  if (typeof window === 'undefined') return 'grid'
  return (localStorage.getItem('oc-countries-view') as ViewMode) ?? 'grid'
}

function writeViewPreference(mode: ViewMode): void {
  if (typeof window !== 'undefined') {
    localStorage.setItem('oc-countries-view', mode)
  }
}

type CountrySortKey = 'name' | 'updatedAt' | 'createdAt' | 'manual'

const MANUAL_ORDER_KEY = 'oc-country-manual-order'

function manualOrderKey(): string {
  return `${MANUAL_ORDER_KEY}:${getActiveWorldId() ?? 'legacy'}`
}

function readManualOrder(): number[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(manualOrderKey())
    return raw ? (JSON.parse(raw) as number[]) : []
  } catch {
    return []
  }
}

function writeManualOrder(order: number[]): void {
  window.localStorage.setItem(manualOrderKey(), JSON.stringify(order))
}

function startCountryReorder(
  event: React.PointerEvent<HTMLElement>,
  fromId: number,
  onReorder?: (fromId: number, toId: number) => void,
): void {
  if (!onReorder) return
  event.preventDefault()
  event.stopPropagation()
  const startX = event.clientX
  const startY = event.clientY
  const up = (upEvent: PointerEvent): void => {
    if (Math.hypot(upEvent.clientX - startX, upEvent.clientY - startY) > 4) {
      const target = document.elementFromPoint(upEvent.clientX, upEvent.clientY)?.closest<HTMLElement>('[data-country-id]')
      const toId = Number(target?.dataset.countryId)
      if (Number.isFinite(toId) && toId > 0 && toId !== fromId) onReorder(fromId, toId)
    }
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointerup', up)
}

function sortCountryList(countries: Country[], key: CountrySortKey): Country[] {
  return [...countries].sort((a, b) => {
    if (key === 'name') return a.name.localeCompare(b.name, 'zh-Hans')
    if (key === 'updatedAt') return b.updatedAt - a.updatedAt
    return b.createdAt - a.createdAt
  })
}

const COUNTRY_SORT_OPTIONS: SortOption[] = [
  { label: '按名称', value: 'name' },
  { label: '按编辑时间', value: 'updatedAt' },
  { label: '按创建时间', value: 'createdAt' },
  { label: '手动排序', value: 'manual' },
]

function CountryRow({
  country,
  onSelect,
  onDelete,
  onLongPress,
  isMobile,
  onReorder,
}: {
  country: Country
  onSelect: (id: number) => void
  onDelete: (id: number) => void
  onLongPress?: () => void
  isMobile: boolean
  onReorder?: (fromId: number, toId: number) => void
}) {
  const preview = extractCountryPreview(country.document) ?? stripHtml(country.system ?? '')
  const accent = resolveAccentColor(country.accentColor, country.name)

  const longPress = useLongPress({
    onLongPress: onLongPress ?? (() => {}),
    enabled: isMobile,
  })

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      onSelect(country.id as number)
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect(country.id as number)}
      onKeyDown={handleKeyDown}
      data-country-id={country.id}
      style={{ backgroundImage: accentGradient(accent) }}
      className="group relative flex w-full cursor-pointer items-center gap-3 rounded-md px-4 py-3 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5 active:bg-black/8 dark:active:bg-white/8"
      {...longPress}
    >
      <span
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => startCountryReorder(event, country.id as number, onReorder)}
        style={{ touchAction: 'none' }}
        className="absolute left-0 top-2 z-20 flex h-6 w-4 cursor-grab items-center justify-center rounded text-ink-faint opacity-0 transition-all hover:scale-125 hover:text-ink group-hover:opacity-100 active:scale-95"
        title="拖动调整位置"
      >
        <GripVertical size={13} strokeWidth={2} />
      </span>
      <span
        className="absolute bottom-2 left-1 top-2 w-0.5 rounded-full"
        style={{ backgroundColor: accent }}
      />
      <Avatar src={getImageUrl(country.flagUrl, 'flag')} size="md" type="flag" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 className="truncate text-sm font-medium text-ink">{country.name}</h3>
        {preview ? (
          <span className="text-xs text-ink-muted truncate">{preview}</span>
        ) : null}
      </div>
      {!isMobile ? (
        <div className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity">
          <DeleteButton onDelete={() => onDelete(country.id as number)} />
        </div>
      ) : null}
    </div>
  )
}

function CountryCard({
  country,
  onSelect,
  onDelete,
  onLongPress,
  isMobile,
  onReorder,
}: {
  country: Country
  onSelect: (id: number) => void
  onDelete: (id: number) => void
  onLongPress?: () => void
  isMobile: boolean
  onReorder?: (fromId: number, toId: number) => void
}) {
  const preview = extractCountryPreview(country.document) ?? stripHtml(country.system ?? '')
  const accent = resolveAccentColor(country.accentColor, country.name)

  const longPress = useLongPress({
    onLongPress: onLongPress ?? (() => {}),
    enabled: isMobile,
  })

  return (
    <div className="relative group touch-feedback" data-country-id={country.id} {...longPress}>
      <span
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => startCountryReorder(event, country.id as number, onReorder)}
        style={{ touchAction: 'none' }}
        className="absolute left-1 top-2 z-20 flex h-6 w-4 cursor-grab items-center justify-center rounded text-ink-faint opacity-0 transition-all hover:scale-125 hover:text-ink group-hover:opacity-100 active:scale-95"
        title="拖动调整位置"
      >
        <GripVertical size={13} strokeWidth={2} />
      </span>
      <button
        onClick={() => onSelect(country.id as number)}
        style={{ backgroundImage: accentGradient(accent), borderColor: `${accent}45` }}
        className="flex w-full flex-col rounded-md border bg-paper-card overflow-hidden text-left transition-shadow hover:shadow-[0_1px_3px_rgba(0,0,0,0.03)]"
      >
        {country.headerUrl ? (
          <div className="relative w-full aspect-[3/2] bg-paper-card">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={resolveImageUrl(country.headerUrl, 'header')}
              alt=""
              className="absolute inset-0 w-full h-full object-cover"
            />
          </div>
        ) : null}
        <div className="flex items-start gap-3 p-3">
          <Avatar src={country.flagUrl} size="md" type="flag" className="shrink-0" />
          <div className="flex flex-col min-w-0 gap-0.5">
            <h3 className="text-sm font-medium text-ink truncate">{country.name}</h3>
            {preview ? (
              <p className="text-xs text-ink-muted truncate">{preview}</p>
            ) : null}
          </div>
        </div>
      </button>

      {!isMobile ? (
        <div className="absolute right-2 top-2 opacity-0 group-hover:opacity-100 transition-opacity">
          <DeleteButton onDelete={() => onDelete(country.id as number)} />
        </div>
      ) : null}
    </div>
  )
}

interface CountryListProps {
  onSelectCountry: (id: number) => void
  onCreateCountry: () => void
  onDeleteCountry: (id: number) => void
}

export function CountryList({
  onSelectCountry,
  onCreateCountry,
  onDeleteCountry,
}: CountryListProps) {
  const { isMobile } = useDevice()
  const handleSelect = useMemo(() => withTouchFeedback(onSelectCountry), [onSelectCountry])
  const { countries, loading, error } = useCountryList()
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<CountrySortKey>('updatedAt')
  const [manualOrder, setManualOrder] = useState<number[]>(readManualOrder)
  const [viewMode, setViewMode] = useState<ViewMode>(readViewPreference)
  const [actionSheet, setActionSheet] = useState<{ open: boolean; title: string; actions: ActionItem[] }>({
    open: false, title: '', actions: [],
  })
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null)

  useEffect(() => {
    const reload = (): void => setManualOrder(readManualOrder())
    window.addEventListener(WORLD_CHANGED_EVENT, reload)
    return () => window.removeEventListener(WORLD_CHANGED_EVENT, reload)
  }, [])

  const openActionSheet = useCallback((c: Country) => {
    setActionSheet({
      open: true,
      title: c.name,
      actions: [
        { id: 'edit', label: '编辑', icon: <Pencil size={20} strokeWidth={2} />, onPress: () => onSelectCountry(c.id as number) },
        { id: 'delete', label: '删除', icon: <Trash2 size={20} strokeWidth={2} />, destructive: true, onPress: () => setDeleteTarget(c.id as number) },
      ],
    })
  }, [onSelectCountry, onDeleteCountry])

  const filtered = useMemo(() => {
    let result = countries
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      result = result.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.system.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          c.geography.toLowerCase().includes(q),
      )
    }
    if (sortKey === 'manual') {
      const byId = new Map(result.map((country) => [country.id, country]))
      const ordered = manualOrder
        .map((id) => byId.get(id))
        .filter((country): country is Country => Boolean(country))
      const remaining = result.filter((country) => !manualOrder.includes(country.id as number))
      return [...ordered, ...remaining]
    }
    return sortCountryList(result, sortKey)
  }, [countries, sortKey, search, manualOrder])

  const handleViewChange = (mode: ViewMode) => {
    setViewMode(mode)
    writeViewPreference(mode)
  }

  const reorderCountry = useCallback((fromId: number, toId: number) => {
    setManualOrder((current) => {
      const ids = current.length > 0 ? [...current] : countries.map((country) => country.id as number)
      const fromIndex = ids.indexOf(fromId)
      const toIndex = ids.indexOf(toId)
      if (fromIndex < 0 || toIndex < 0) return current
      ids.splice(fromIndex, 1)
      ids.splice(toIndex, 0, fromId)
      writeManualOrder(ids)
      return ids
    })
    setSortKey('manual')
    localStorage.setItem('oc-countries-sort', 'manual')
  }, [countries])

  const handleExportCountries = async (): Promise<void> => {
    const result = await exportCountriesOcav()
    toast.success(`已导出国家：${result.name}`)
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <span className="text-sm text-ink-muted">加载中...</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <span className="text-sm text-error">{error}</span>
        <button
          onClick={onCreateCountry}
          className="flex h-9 items-center rounded border border-line px-3 text-sm text-ink-muted transition-colors hover:text-ink"
        >
          重试
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-col min-h-full">
      <div className="max-md:hidden flex items-center justify-between sticky top-0 z-10 border-b border-line px-6 py-3 h-[60px] bg-paper/85 dark:bg-[#1C1B1A]/85 backdrop-blur-lg">
        <div className="flex items-center gap-3">
          <h2 className="text-lg text-ink font-serif font-bold">国家</h2>
          <Separator orientation="vertical" className="max-md:hidden md:flex h-4 !self-center" />
          <div className="relative max-md:hidden md:block">
            <Search
              size={16}
              strokeWidth={2}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索国家..."
              className="h-9 w-48 rounded border border-line bg-paper-card/60 pl-9 pr-3 text-sm text-ink placeholder:text-ink-faint transition-colors focus:border-line-hover focus:outline-none focus:bg-paper-card/80"
            />
          </div>
          <Separator orientation="vertical" className="max-md:hidden md:flex h-4 !self-center" />
          <SortViewControls
            sortKey={sortKey}
            onSortChange={(key) => setSortKey(key as CountrySortKey)}
            sortOptions={COUNTRY_SORT_OPTIONS}
            viewMode={viewMode}
            onViewModeChange={handleViewChange}
          />
        </div>
        <div className="flex items-center gap-2">
          <OcavExportButton
            actions={[{ id: 'countries', label: '导出国家', onSelect: handleExportCountries }]}
            label="导出国家"
          />
          <button
            onClick={onCreateCountry}
            className="touch-feedback flex h-9 items-center gap-1.5 rounded border border-line bg-paper-card/60 px-3 text-sm text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
          >
            <Plus size={16} strokeWidth={2} />
            <span>新建国家</span>
          </button>
        </div>
      </div>

      <MobileFilterBar>
        <SortSelect
          sortKey={sortKey}
          onChange={(key) => setSortKey(key as CountrySortKey)}
          options={COUNTRY_SORT_OPTIONS}
        />
        <div className="flex items-center gap-1.5">
          <OcavExportButton
            actions={[{ id: 'countries', label: '导出国家', onSelect: handleExportCountries }]}
            label="导出"
            compact
          />
          <button
            onClick={onCreateCountry}
            className="touch-feedback flex h-7 items-center gap-1 rounded border border-line bg-paper-card/60 px-2.5 text-[11px] text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
          >
            <Plus size={14} strokeWidth={2} />
            <span>新建</span>
          </button>
        </div>
      </MobileFilterBar>

      <div className="max-md:h-10 flex-shrink-0" />

      <div className="flex-1 p-4 flex flex-col">
        {countries.length === 0 ? (
          <div className="flex-1 flex items-center justify-center">
            <button
              onClick={onCreateCountry}
              className="text-sm text-ink-muted transition-colors hover:text-ink"
            >
              暂无国家，点击创建第一个
            </button>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="columns-2 sm:columns-3 xl:columns-4 2xl:columns-5 gap-4">
            {filtered.map((country) => (
              <div key={country.id} className="[break-inside:avoid] mb-4">
                <CountryCard
                  country={country}
                  onSelect={handleSelect}
                  onDelete={onDeleteCountry}
                  onLongPress={() => openActionSheet(country)}
                  isMobile={isMobile}
                  onReorder={reorderCountry}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-line">
            {filtered.map((country) => (
              <CountryRow
                key={country.id}
                country={country}
                onSelect={handleSelect}
                onDelete={onDeleteCountry}
                onLongPress={() => openActionSheet(country)}
                isMobile={isMobile}
                onReorder={reorderCountry}
              />
            ))}
          </div>
        )}
        <MobileFab viewMode={viewMode} onViewModeChange={handleViewChange} />
      </div>

      <MobileActionSheet
        open={actionSheet.open}
        onClose={() => setActionSheet((prev) => ({ ...prev, open: false }))}
        title={actionSheet.title}
        actions={actionSheet.actions}
      />

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open) setDeleteTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除</AlertDialogTitle>
            <AlertDialogDescription>
              删除后将移至回收站，可在 30 天内恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (deleteTarget !== null) {
                onDeleteCountry(deleteTarget)
                setDeleteTarget(null)
              }
            }}>删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
