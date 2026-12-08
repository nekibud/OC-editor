"use client"

import { useState, useEffect } from "react"
import { invoke } from "@tauri-apps/api/core"
import {
  Database,
  Cpu,
  Info,
  Lock,
  ShieldCheck,
  HardDrive,
  FileArchive,
  Copy,
  Music2,
  Tv,
  Globe2,
  ExternalLink,
  BookOpen,
  Mail,
  Save,
  FolderOpen,
} from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { useSettings } from "@/lib/settings"
import { useDevice } from "@/lib/use-device"
import { useImportExport } from "@/components/shared/ImportExportUI"
import packageJson from "../../../package.json"
import {
  AUTO_SAVE_MINUTES_OPTIONS,
  canUseSaveFolder,
  openDataFolder,
  openSaveFolder,
  readAutoSaveEnabled,
  readAutoSaveMinutes,
  saveAllSnapshot,
  saveAllSnapshotAs,
  writeAutoSaveEnabled,
  writeAutoSaveMinutes,
} from '@/lib/save-all'
import { notifyAutoSaveSettingsChanged } from '@/lib/use-auto-save'

interface SettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultTab?: string
}

const APP_VERSION = packageJson.version
const GITHUB_REPO = 'https://github.com/nekibud/OC-editor'
const GITHUB_ACCOUNT = 'https://github.com/nekibud'
const ORIGINAL_GITHUB = 'https://github.com/Pokanshuu'
const ORIGINAL_REPO = 'https://github.com/Pokanshuu/simple-ocbak'
const XHS_ID = '7439859280'
const FEEDBACK_EMAIL = 'nekibuding@outlook.com'

const TAB_ITEMS = [
  { value: "general", label: "通用", icon: Cpu },
  { value: "data", label: "数据", icon: Database },
  { value: "privacy", label: "隐私", icon: Lock },
  { value: "about", label: "关于", icon: Info },
] as const

const THEME_OPTIONS = [
  { value: "light", label: "白天模式" },
  { value: "dark", label: "夜间模式" },
  { value: "auto", label: "跟随系统" },
] as const

const MOUSE_MODE_OPTIONS = [
  {
    value: "right-pan",
    label: "右键平移 · 左键框选",
    hint: "按住右键拖动画布，按住左键拖出选框",
  },
  {
    value: "left-pan",
    label: "左键平移 · Shift 框选",
    hint: "按住左键拖动画布，按住 Shift 再拖出选框",
  },
] as const

function ThemeRadio({
  value,
  onChange,
}: {
  value: string
  onChange: (v: string) => void
}) {
  return (
    <div className="flex gap-3">
      {THEME_OPTIONS.map((opt) => (
        <label
          key={opt.value}
          className="flex items-center gap-2 cursor-pointer"
        >
          <div
            className={`relative flex items-center justify-center rounded-full border h-4 w-4 shrink-0 ${
              value === opt.value ? "border-line-hover" : "border-line"
            } bg-black/5 dark:bg-white/5`}
          >
            {value === opt.value && (
              <div className="h-2 w-2 rounded-full bg-ink-muted" />
            )}
          </div>
          <input
            type="radio"
            name="theme"
            value={opt.value}
            checked={value === opt.value}
            onChange={() => onChange(opt.value)}
            className="sr-only"
          />
          <span className="text-sm text-ink">{opt.label}</span>
        </label>
      ))}
    </div>
  )
}

const SWITCH_CLASSES = {
  base: "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors",
  on: "border-line-hover bg-ink-muted",
  off: "border-line bg-black/5 dark:bg-white/5",
}

const SWITCH_DOT =
  "block h-3.5 w-3.5 rounded-full transition-transform bg-ink-muted"

export function SettingsDialog({
  open,
  onOpenChange,
  defaultTab = "general",
}: SettingsDialogProps) {
  const { settings, updateSetting } = useSettings()
  const { isMobile } = useDevice()
  const {
    handleExport,
    handleExportZip,
    handleImportClick,
    handleOcavImportClick,
    handleLatestRestore,
    dialog: importExportDialog,
  } = useImportExport()

  const copyAccount = (value: string, label: string): void => {
    void navigator.clipboard
      .writeText(value)
      .then(() => toast.success(`已复制${label}`))
      .catch(() => toast.error('复制失败，请手动选择'))
  }
  const [tab, setTab] = useState(defaultTab)

  const [autoSaveEnabled, setAutoSaveEnabled] = useState(() => readAutoSaveEnabled())
  const [autoSaveMinutes, setAutoSaveMinutes] = useState(() => readAutoSaveMinutes())
  const saveFolderAvailable = canUseSaveFolder()

  const [blurEnabled, setBlurEnabled] = useState(() => {
    if (typeof window === "undefined") return false
    return localStorage.getItem("blur-effect-enabled") === "true"
  })
  const [blurSupported, setBlurSupported] = useState(false)

  const isTauri =
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)

  const toggleDisabled = !isTauri || !blurSupported

  useEffect(() => {
    if (!isTauri) return
    try {
      invoke<boolean>('init_blur', { enabled: false, isDark: false }).then((supported) => {
        if (supported === true) setBlurSupported(true)
      }).catch(() => {})
    } catch {}
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const toggleAutoSave = (): void => {
    const next = !autoSaveEnabled
    setAutoSaveEnabled(next)
    writeAutoSaveEnabled(next)
    notifyAutoSaveSettingsChanged()
    if (next) {
      void saveAllSnapshot('auto')
        .then(() => toast.success('自动保存已开启，并已保存一份'))
        .catch((error) => {
          console.error('[settings] initial auto save failed:', error)
          toast.error(`保存失败：${error instanceof Error ? error.message : '请检查 saves 文件夹'}`)
        })
    }
  }

  const changeAutoSaveMinutes = (minutes: number): void => {
    setAutoSaveMinutes(minutes)
    writeAutoSaveMinutes(minutes)
    notifyAutoSaveSettingsChanged()
  }

  const handleSaveAllNow = async (): Promise<void> => {
    try {
      await saveAllSnapshot('manual')
      toast.success(saveFolderAvailable ? '已保存到 saves 文件夹' : '备份已生成，请选择保存位置', { duration: 8000 })
    } catch (error) {
      console.error('[settings] save all failed:', error)
      toast.error(`保存失败：${error instanceof Error ? error.message : '请检查 saves 文件夹'}`)
    }
  }

  const handleSaveAllAs = async (): Promise<void> => {
    try {
      await saveAllSnapshotAs()
      toast.success('备份已保存到选择的位置', { duration: 8000 })
    } catch (error) {
      console.error('[settings] save as failed:', error)
      toast.error(`另存为失败：${error instanceof Error ? error.message : '请重试'}`)
    }
  }

  const handleBlurToggle = () => {
    if (toggleDisabled) return
    const next = !blurEnabled
    setBlurEnabled(next)
    try { localStorage.setItem("blur-effect-enabled", String(next)) } catch {}
    try {
      invoke<boolean>("update_blur_effect", {
        enabled: next,
        isDark: document.documentElement.classList.contains("dark"),
      }).then((applied) => {
        document.documentElement.classList.toggle("tauri-mica", applied)
      }).catch(() => {})
    } catch {}
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl sm:max-w-3xl max-md:max-w-[calc(100%-2rem)] p-0 max-h-[85vh] overflow-y-auto" showCloseButton={false}>
        <DialogHeader className="flex flex-row items-center gap-3 px-6 pt-6 pb-2">
          <DialogTitle>设置</DialogTitle>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as string)}>
          <div className="px-6">
            <TabsList className="grid w-full grid-cols-4">
              {TAB_ITEMS.map((item) => (
                <TabsTrigger
                  key={item.value}
                  value={item.value}
                  className="flex items-center justify-center gap-1.5 text-xs sm:text-sm"
                >
                  <item.icon size={14} strokeWidth={2} className="shrink-0 sm:hidden" />
                  <span className="hidden sm:inline">{item.label}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          <div className="px-6 pb-6">
            {/* ---- general ---- */}
            <TabsContent value="general">
              <div className="flex flex-col gap-5">
                <label className="flex items-center justify-between">
                  <div className="flex flex-col">
                    <span className="text-sm text-ink">开机自启动</span>
                    <span className="text-xs text-ink-faint">
                      {isMobile ? '桌面端支持开机自启动' : '应用程序将在系统启动时自动运行'}
                    </span>
                  </div>
                  <button
                    role="switch"
                    aria-checked={settings.autoStart}
                    disabled={isMobile}
                    onClick={() =>
                      updateSetting("autoStart", !settings.autoStart)
                    }
                    className={`${SWITCH_CLASSES.base} ${
                      settings.autoStart ? SWITCH_CLASSES.on : SWITCH_CLASSES.off
                    } ${isMobile ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    <span
                      className={`${SWITCH_DOT} ${
                        settings.autoStart
                          ? "translate-x-[18px] bg-paper"
                          : "translate-x-[2px]"
                      }`}
                    />
                  </button>
                </label>

                <div className="flex flex-col gap-2">
                  <span className="text-sm text-ink">主题</span>
                  <ThemeRadio
                    value={settings.theme}
                    onChange={(v) =>
                      updateSetting("theme", v as "light" | "dark" | "auto")
                    }
                  />
                </div>



                <div className="flex flex-col gap-2 border-t border-line pt-3">
                  <span className="text-sm text-ink">关系图鼠标模式</span>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {MOUSE_MODE_OPTIONS.map((option) => {
                      const active = (settings.mouseMode ?? 'left-pan') === option.value
                      return (
                        <button
                          key={option.value}
                          type="button"
                          onClick={() => updateSetting('mouseMode', option.value)}
                          aria-pressed={active}
                          className={`flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                            active
                              ? 'border-line-hover bg-black/5 dark:bg-white/5'
                              : 'border-line hover:border-line-hover'
                          }`}
                        >
                          <span className="text-sm text-ink">{option.label}</span>
                          <span className="text-[11px] leading-4 text-ink-faint">{option.hint}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-3 pt-2 border-t border-line">
                  <label className="flex items-center justify-between">
                    <div className="flex flex-col">
                      <span className="text-sm text-ink">
                        启用窗口模糊效果
                      </span>
                      <span className="text-xs text-ink-faint">
                        仅在桌面环境下生效
                      </span>
                    </div>
                    <button
                      role="switch"
                      aria-checked={blurEnabled}
                      disabled={toggleDisabled}
                      onClick={handleBlurToggle}
                      className={`${SWITCH_CLASSES.base} ${
                        blurEnabled ? SWITCH_CLASSES.on : SWITCH_CLASSES.off
                      } ${toggleDisabled ? "opacity-50 cursor-not-allowed" : ""}`}
                    >
                      <span
                        className={`${SWITCH_DOT} ${
                          blurEnabled
                            ? "translate-x-[18px] bg-paper"
                            : "translate-x-[2px]"
                        }`}
                      />
                    </button>
                  </label>
                </div>
              </div>
            </TabsContent>

            {/* ---- data ---- */}
            <TabsContent value="data">
              <div className="flex flex-col gap-4">
                <p className="text-sm text-ink-muted">
                  所有条目、关系、标签与地图种子都保存在本机。导出文件可用于手动迁移或备份，不会上传任何内容。
                </p>

                <div className="rounded-xl border border-line bg-paper-card/40 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2">
                      <FolderOpen size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-ink-muted" />
                      <div>
                        <p className="text-sm text-ink">保存所有 / 自动保存</p>
                        <p className="mt-0.5 text-[11px] leading-5 text-ink-faint">
                          全量 ZIP 会放进独立的 saves 文件夹，闪退后可从那里恢复。
                        </p>
                      </div>
                    </div>
                    <button
                      role="switch"
                      aria-checked={autoSaveEnabled}
                      disabled={!saveFolderAvailable}
                      onClick={toggleAutoSave}
                      className={`${SWITCH_CLASSES.base} ${autoSaveEnabled ? SWITCH_CLASSES.on : SWITCH_CLASSES.off} ${
                        saveFolderAvailable ? '' : 'opacity-40 cursor-not-allowed'
                      }`}
                      title={saveFolderAvailable ? '自动保存' : '当前环境不支持固定 save 文件夹'}
                    >
                      <span
                        className={`${SWITCH_DOT} ${
                          autoSaveEnabled ? 'translate-x-[18px] bg-paper' : 'translate-x-[2px]'
                        }`}
                      />
                    </button>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-ink-muted">自动保存间隔</span>
                    <select
                      value={autoSaveMinutes}
                      disabled={!saveFolderAvailable}
                      onChange={(event) => changeAutoSaveMinutes(Number(event.target.value))}
                      className="h-8 rounded border border-line bg-paper-card px-2 text-xs text-ink focus:border-line-hover focus:outline-none disabled:opacity-40"
                    >
                      {AUTO_SAVE_MINUTES_OPTIONS.map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {minutes} 分钟
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => void handleSaveAllNow()}
                      className="touch-feedback flex h-8 items-center gap-1.5 rounded border border-line px-2.5 text-xs text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
                    >
                      <Save size={13} strokeWidth={2} />
                      立即保存
                    </button>
                    <button
                      onClick={() => void handleSaveAllAs()}
                      className="touch-feedback flex h-8 items-center gap-1.5 rounded border border-line px-2.5 text-xs text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
                    >
                      <Save size={13} strokeWidth={2} />
                      另存为…
                    </button>
                    <button
                      onClick={() => void handleLatestRestore()}
                      className="touch-feedback flex h-8 items-center gap-1.5 rounded border border-line px-2.5 text-xs text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
                    >
                      <FolderOpen size={13} strokeWidth={2} />
                      恢复最新保存
                    </button>
                    {saveFolderAvailable ? (
                      <>
                        <button
                          onClick={() => openSaveFolder()}
                          className="touch-feedback flex h-8 items-center gap-1.5 rounded border border-line px-2.5 text-xs text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
                        >
                          <FolderOpen size={13} strokeWidth={2} />
                          打开 saves
                        </button>
                        <button
                          onClick={() => openDataFolder()}
                          className="touch-feedback flex h-8 items-center gap-1.5 rounded border border-line px-2.5 text-xs text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
                        >
                          <FolderOpen size={13} strokeWidth={2} />
                          打开软件目录
                        </button>
                      </>
                    ) : null}
                  </div>
                  <p className="mt-2 text-[10px] leading-4 text-ink-faint">
                    手动保存文件名以 oc-save-all- 开头，自动保存以 oc-auto-save- 开头；最多保留最近 30 份。
                    闪退后直接点「恢复最新保存」，会自动读取 saves 里最新的 ZIP。
                  </p>
                </div>

                <div className="flex flex-col gap-3">
                  <button
                    onClick={handleOcavImportClick}
                    className="touch-feedback inline-flex items-center justify-center h-9 px-4 rounded text-sm border border-line bg-white/60 dark:bg-white/[0.06] text-ink transition-colors hover:border-line-hover hover:bg-white/40 dark:hover:bg-white/[0.10]"
                  >
                    导入 .ocbak 分类备份...
                  </button>
                  <p className="-mt-1 text-[11px] leading-4 text-ink-faint">
                    支持角色、武器、宠物、事件、国家、世界观词条与自定义分类的 .ocbak 分类备份；
                    会自动识别类型并同步关系图。
                  </p>
                  <button
                    onClick={handleImportClick}
                    className="touch-feedback inline-flex items-center justify-center h-9 px-4 rounded text-sm border border-line bg-white/60 dark:bg-white/[0.06] text-ink transition-colors hover:border-line-hover hover:bg-white/40 dark:hover:bg-white/[0.10]"
                  >
                    导入 JSON / ZIP 备份...
                  </button>
                  <button
                    onClick={handleExport}
                    className="touch-feedback inline-flex items-center justify-center h-9 px-4 rounded text-sm border border-line bg-white/60 dark:bg-white/[0.06] text-ink transition-colors hover:border-line-hover hover:bg-white/40 dark:hover:bg-white/[0.10]"
                  >
                    导出全量 .ocbak (JSON)
                  </button>
                  <button
                    onClick={handleExportZip}
                    className="touch-feedback inline-flex items-center justify-center gap-2 h-9 px-4 rounded text-sm border border-line bg-white/60 dark:bg-white/[0.06] text-ink transition-colors hover:border-line-hover hover:bg-white/40 dark:hover:bg-white/[0.10]"
                  >
                    <FileArchive size={14} strokeWidth={2} />
                    导出 ZIP 备份
                  </button>
                  <p className="text-xs text-ink-faint mt-1">
                    全量 .ocbak 包含所有角色、事件、国家、词条、关系、标签与地图参数/种子；
                    单个分类（角色/武器/宠物/事件/国家/词条）仍从各列表右上角单独导出 .ocbak。
                    图片二进制保留在本地数据目录。
                  </p>
                </div>
                <div className="flex items-start gap-2 rounded border border-line bg-paper-card/50 p-3 text-xs leading-5 text-ink-muted">
                  <HardDrive size={14} strokeWidth={2} className="mt-0.5 shrink-0 text-ink-faint" />
                  <span>
                    条目数据：本机 IndexedDB（Dexie）<br />
                    图片：桌面端 AppData/images，浏览器端仅当前会话 blob
                  </span>
                </div>
              </div>
            </TabsContent>

            {/* ---- privacy ---- */}
            <TabsContent value="privacy">
              <div className="flex flex-col gap-4">
                <div className="rounded border border-line bg-paper-card/50 p-4">
                  <p className="flex items-center gap-2 text-sm text-ink">
                    <ShieldCheck size={16} strokeWidth={2} className="text-ink-muted" />
                    完全离线
                  </p>
                  <p className="mt-2 text-xs leading-5 text-ink-muted">
                    OC editor 运行时不需要账号、不包含云同步、遥测、崩溃上报、分析埋点或自动更新。
                    地图生成、编辑器、关系图谱与导出都在本机完成。
                  </p>
                </div>
                <ul className="flex flex-col gap-2 text-xs text-ink-muted">
                  <li className="flex items-start gap-2">
                    <Lock size={12} strokeWidth={2} className="mt-0.5 shrink-0 text-ink-faint" />
                    Tauri CSP 默认 <code className="font-mono text-[10px]">default-src &apos;self&apos;</code>，禁止任意远程脚本与网络请求。
                  </li>
                  <li className="flex items-start gap-2">
                    <Lock size={12} strokeWidth={2} className="mt-0.5 shrink-0 text-ink-faint" />
                    不包含 CDN、外部字体、在线地图瓦片或第三方统计脚本；所有图标与依赖随安装包打包。
                  </li>
                  <li className="flex items-start gap-2">
                    <Lock size={12} strokeWidth={2} className="mt-0.5 shrink-0 text-ink-faint" />
                    导入时会剥离外部图片 URL；远程图片不会发起请求。
                  </li>
                  <li className="flex items-start gap-2">
                    <Lock size={12} strokeWidth={2} className="mt-0.5 shrink-0 text-ink-faint" />
                    自动更新未启用；未来移动端同步将默认关闭，仅手动导入/导出。
                  </li>
                </ul>
                <p className="border-t border-line pt-3 text-[11px] text-ink-faint">
                  更多细节见安装包内 PRIVACY.md。
                </p>
              </div>
            </TabsContent>

            {/* ---- about ---- */}
            <TabsContent value="about">
              <div className="flex flex-col gap-4">
                {/* 产品信息 */}
                <div className="rounded-xl border border-line bg-paper-card/40 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">OC editor</p>
                      <p className="mt-1 text-xs leading-5 text-ink-muted">
                        原创角色与世界观创作工作台
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full border border-line px-2.5 py-1 text-[10px] font-mono text-ink-muted">
                      v{APP_VERSION} · 本地优先
                    </span>
                  </div>
                  <p className="mt-3 text-[11px] leading-5 text-ink-faint">
                    角色档案 · 世界观词条 · 关系图谱 · 树形表格 · 程序化世界地图
                  </p>
                  <p className="mt-1 text-[10px] leading-4 text-ink-faint">
                    Tauri v2 + Next.js + TypeScript + Dexie.js · MIT License
                  </p>
                </div>

                {/* 反馈入口 */}
                <div className="rounded-xl border border-line bg-paper-card/40 p-4">
                  <div className="flex items-start gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-black/5 text-ink-muted dark:bg-white/5">
                      <Mail size={17} strokeWidth={2} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-ink">问题反馈</p>
                      <p className="mt-0.5 text-[11px] leading-5 text-ink-faint">
                        Bug、功能建议、数据异常都可以发邮件。
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <a
                      href={`mailto:${FEEDBACK_EMAIL}`}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-white/50 px-3 py-2 text-xs text-ink transition-colors hover:border-line-hover hover:bg-white/70 dark:bg-white/[0.04] dark:hover:bg-white/[0.07]"
                    >
                      <Mail size={14} strokeWidth={2} className="shrink-0 text-ink-muted" />
                      <span className="min-w-0 flex-1 truncate">{FEEDBACK_EMAIL}</span>
                      <ExternalLink size={12} strokeWidth={2} className="shrink-0 text-ink-faint" />
                    </a>
                    <button
                      onClick={() => copyAccount(FEEDBACK_EMAIL, '反馈邮箱')}
                      className="flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-line px-3 text-[11px] text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
                      title="复制反馈邮箱"
                    >
                      <Copy size={12} strokeWidth={2} />
                      复制邮箱
                    </button>
                  </div>
                </div>

                {/* 作者信息：两列，避免纵向堆叠 */}
                <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(280px,1fr))]">
                  <section className="flex min-w-0 flex-col rounded-xl border border-line bg-paper-card/40 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink">OC editor 作者信息</p>
                        <p className="mt-0.5 text-[10px] text-ink-faint">本软件当前维护者</p>
                      </div>
                      <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-[9px] text-ink-faint">
                        OC editor
                      </span>
                    </div>
                    <div className="mt-3 rounded-lg bg-black/[0.03] px-3 py-2.5 dark:bg-white/[0.03]">
                      <p className="text-sm font-medium text-ink">nekibud</p>
                      <p className="mt-0.5 text-[10px] text-ink-faint">作者 · 本软件维护者</p>
                    </div>
                    <div className="mt-3 flex flex-col gap-1">
                      <a
                        href={GITHUB_REPO}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-ink-muted transition-colors hover:bg-black/5 hover:text-ink dark:hover:bg-white/5"
                      >
                        <Globe2 size={14} strokeWidth={2} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate">GitHub 仓库 · nekibud/OC-editor</span>
                        <ExternalLink size={12} strokeWidth={2} className="shrink-0" />
                      </a>
                      <a
                        href={GITHUB_ACCOUNT}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-ink-muted transition-colors hover:bg-black/5 hover:text-ink dark:hover:bg-white/5"
                      >
                        <Globe2 size={14} strokeWidth={2} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate">GitHub 账号 · @nekibud</span>
                        <ExternalLink size={12} strokeWidth={2} className="shrink-0" />
                      </a>
                      <div className="flex items-center gap-2 rounded-lg px-2 py-1.5">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-black/5 text-ink-muted dark:bg-white/5">
                          <Music2 size={14} strokeWidth={2} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs text-ink">抖音 · nekibud</p>
                          <p className="mt-0.5 text-[10px] text-ink-faint">抖音号 1940329644</p>
                        </div>
                        <button
                          onClick={() => copyAccount('1940329644', '抖音号')}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line text-[10px] text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
                          title="复制抖音号"
                        >
                          <Copy size={11} strokeWidth={2} />
                          <span className="sr-only">复制</span>
                        </button>
                      </div>
                      <div className="flex items-center gap-2 rounded-lg px-2 py-1.5">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-black/5 text-ink-muted dark:bg-white/5">
                          <Tv size={14} strokeWidth={2} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs text-ink">哔哩哔哩 · nekibud</p>
                          <p className="mt-0.5 text-[10px] text-ink-faint">B站账号</p>
                        </div>
                        <button
                          onClick={() => copyAccount('nekibud', 'B站账号')}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line text-[10px] text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
                          title="复制 B 站账号"
                        >
                          <Copy size={11} strokeWidth={2} />
                          <span className="sr-only">复制</span>
                        </button>
                      </div>
                    </div>
                  </section>

                  <section className="flex min-w-0 flex-col rounded-xl border border-line bg-paper-card/40 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink">开源作者信息</p>
                        <p className="mt-0.5 text-[10px] text-ink-faint">原始开源项目作者</p>
                      </div>
                      <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-[9px] text-ink-faint">
                        开源来源
                      </span>
                    </div>
                    <div className="mt-3 rounded-lg bg-black/[0.03] px-3 py-2.5 dark:bg-white/[0.03]">
                      <p className="text-sm font-medium text-ink">Pokanshuu</p>
                      <p className="mt-0.5 text-[10px] text-ink-faint">开源作者 · simple-ocbak</p>
                    </div>
                    <div className="mt-3 flex flex-col gap-1">
                      <a
                        href={ORIGINAL_GITHUB}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-ink-muted transition-colors hover:bg-black/5 hover:text-ink dark:hover:bg-white/5"
                      >
                        <Globe2 size={14} strokeWidth={2} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate">GitHub 账号 · @Pokanshuu</span>
                        <ExternalLink size={12} strokeWidth={2} className="shrink-0" />
                      </a>
                      <a
                        href={ORIGINAL_REPO}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-ink-muted transition-colors hover:bg-black/5 hover:text-ink dark:hover:bg-white/5"
                      >
                        <Globe2 size={14} strokeWidth={2} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate">开源库 · simple-ocbak</span>
                        <ExternalLink size={12} strokeWidth={2} className="shrink-0" />
                      </a>
                      <div className="flex items-center gap-2 rounded-lg px-2 py-1.5">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-black/5 text-ink-muted dark:bg-white/5">
                          <BookOpen size={14} strokeWidth={2} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs text-ink">小红书 · Pokanshuu</p>
                          <p className="mt-0.5 text-[10px] text-ink-faint">小红书号 {XHS_ID}</p>
                        </div>
                        <button
                          onClick={() => copyAccount(XHS_ID, '小红书号')}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line text-[10px] text-ink-muted transition-colors hover:border-line-hover hover:text-ink"
                          title="复制小红书号"
                        >
                          <Copy size={11} strokeWidth={2} />
                          <span className="sr-only">复制</span>
                        </button>
                      </div>
                    </div>
                  </section>
                </div>

                <div className="rounded-lg border border-line/70 bg-paper-card/20 px-3 py-2.5">
                  <p className="text-[11px] leading-5 text-ink-faint">
                    OC editor 是在原始开源项目基础上继续开发的版本，上方已按「OC editor 作者信息」和「开源作者信息」分开标注。
                  </p>
                  <p className="mt-1 text-[11px] leading-5 text-ink-faint">
                    本软件运行时完全离线；GitHub、小红书等链接只有点击时才会由系统浏览器打开。
                  </p>
                </div>
              </div>
            </TabsContent>
          </div>
        </Tabs>

        <div className="flex justify-end border-t border-line px-6 py-4">
          <button
            onClick={() => onOpenChange(false)}
            className="touch-feedback inline-flex items-center justify-center h-9 px-3 rounded text-sm border border-line bg-white/60 dark:bg-white/[0.06] text-ink transition-colors hover:border-line-hover hover:bg-white/40 dark:hover:bg-white/[0.10]"
          >
            关闭
          </button>
        </div>
      </DialogContent>
      {importExportDialog}
    </Dialog>
  )
}
