import type { Table } from 'dexie'
import { db } from '@/lib/db'

/**
 * 旧版英文界面会把默认模板的标题/占位文案写进已有 document。
 * 这里只替换默认模板的精确文案，不碰用户自己写的正文。
 */
const TEXT_MAP: Record<string, string> = {
  'Political system': '政治制度',
  'Political System': '政治制度',
  Geography: '地理环境',
  'Culture and customs': '人文风貌',
  'Culture and Customs': '人文风貌',
}

const PLACEHOLDER_MAP: Record<string, string> = {
  'Political system, power structure...': '政治制度、权力结构...',
  'Terrain, climate, natural resources...': '地形、气候、自然资源...',
  'Culture, religion, population...': '文化、宗教、人口...',
  'Custom content — add your description': '自定义内容，添加你的描述',
  'Custom content - add your description': '自定义内容，添加你的描述',
  'Custom content, add your description': '自定义内容，添加你的描述',
  'Start writing event content...': '开始编写事件内容...',
  'Start writing event content…': '开始编写事件内容...',
  'Start writing the event content...': '开始编写事件内容...',
}

interface DocNode {
  type?: string
  text?: string
  attrs?: Record<string, unknown>
  content?: DocNode[]
}

interface DocumentRow {
  id?: number
  document?: string
}

function repairNode(node: DocNode): boolean {
  let changed = false
  if (typeof node.text === 'string') {
    const next = TEXT_MAP[node.text] ?? PLACEHOLDER_MAP[node.text]
    if (next !== undefined && next !== node.text) {
      node.text = next
      changed = true
    }
  }
  if (typeof node.attrs?.placeholder === 'string') {
    const next = PLACEHOLDER_MAP[node.attrs.placeholder] ?? TEXT_MAP[node.attrs.placeholder]
    if (next !== undefined && next !== node.attrs.placeholder) {
      node.attrs.placeholder = next
      changed = true
    }
  }
  for (const child of node.content ?? []) {
    if (repairNode(child)) changed = true
  }
  return changed
}

function parseDoc(value: unknown): DocNode | null {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as DocNode
    } catch {
      return null
    }
  }
  return value && typeof value === 'object' ? (value as DocNode) : null
}

async function repairTable(table: Table<DocumentRow, number>): Promise<number> {
  const rows = await table.toArray()
  let repaired = 0
  for (const row of rows) {
    if (!row.document || row.id === undefined) continue
    const doc = parseDoc(row.document)
    if (!doc || !repairNode(doc)) continue
    await table.update(row.id, {
      document: JSON.stringify(doc),
      _lastModified: Date.now(),
    } as Partial<DocumentRow> as never)
    repaired += 1
  }
  return repaired
}

export async function repairEnglishDefaultDocuments(): Promise<void> {
  if (typeof window === 'undefined') return
  const key = 'oc-english-default-doc-repair-v3'
  if (window.localStorage.getItem(key) === 'done') return
  try {
    const tables = [
      db.characters,
      db.events,
      db.countries,
      db.worldEntries,
    ] as unknown as Array<Table<DocumentRow, number>>
    let repaired = 0
    for (const table of tables) repaired += await repairTable(table)
    window.localStorage.setItem(key, 'done')
    if (repaired > 0) window.dispatchEvent(new Event('data-updated'))
  } catch (error) {
    console.warn('[repairEnglishDefaultDocuments] failed:', error)
  }
}
