/**
 * message-search.ts - Message-level full-text search across every conversation.
 *
 * Backs the Discord-style search dialog: unlike the `search_conversations`
 * agent tool (which collapses to one row per conversation), this returns one
 * row per matching MESSAGE so the UI can show a snippet and jump to it.
 *
 * No FTS5 index exists in this app, so matching is a LIKE scan over
 * `messages.content_json` / `meta_json` — the same predicate the agent tool and
 * the batch-export picker already use.
 */

import { getSQLiteDB } from '@/sqlite/sqlite-database'
import { READABLE_HISTORY_MESSAGE_SQL } from '@/sqlite/message-projections'
import {
  buildSnippet,
  isEmptySearchQuery,
  type ParsedSearchQuery,
  type SnippetParts,
} from './search-query'

export interface MessageSearchHit {
  messageId: string
  conversationId: string
  conversationTitle: string
  /** Project name; null for standalone ("direct") chats. */
  projectName: string | null
  role: string
  /** Message timestamp (epoch ms). */
  timestamp: number
  /** Plain-text snippet around the first match; null when the hit is metadata-only. */
  snippet: SnippetParts | null
}

export interface MessageSearchOptions {
  parsed: ParsedSearchQuery
  /** Max rows to return. Default 30. */
  limit?: number
  /**
   * Scope the search to one project. The search pane is project-scoped: a hit
   * from another project cannot be opened without switching projects, and the
   * navigation path only knows the current one.
   */
  projectId?: string | null
  /** Scope to standalone chats (the /chats space has no project). */
  directOnly?: boolean
}

interface MessageSearchRow {
  messageId: string
  conversationId: string
  conversationTitle: string
  projectName: string | null
  role: string
  timestamp: number
  contentJson: string
}

/** Escape LIKE wildcards so a literal `%` or `_` in the query stays literal. */
function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
}

/**
 * Decode `content_json` into plain text.
 *
 * The column always holds a JSON value: a bare string for user/assistant text,
 * or an object for tool payloads. Only the string form is searchable text, so
 * object payloads yield null (they can still match in SQL, but we have no
 * snippet to show).
 */
function decodeContentText(contentJson: string): string | null {
  try {
    const parsed = JSON.parse(contentJson) as unknown
    return typeof parsed === 'string' ? parsed : null
  } catch {
    return null
  }
}

export async function searchMessages(options: MessageSearchOptions): Promise<MessageSearchHit[]> {
  const { parsed, limit = 30, projectId = null, directOnly = false } = options
  if (isEmptySearchQuery(parsed)) return []

  const conditions: string[] = [
    READABLE_HISTORY_MESSAGE_SQL,
    // Only prose. Tool calls / tool results store their payload as a JSON
    // OBJECT in content_json, and their meta_json carries reasoning and tool
    // arguments — none of that is something a user searches for, and snippets
    // built from it read as machine noise. `json_type = 'text'` keeps exactly
    // the messages whose content is a plain JSON string.
    `m.role IN ('user', 'assistant')`,
    `json_type(m.content_json) = 'text'`,
  ]
  const params: unknown[] = []

  if (projectId) {
    conditions.push('w.project_id = ?')
    params.push(projectId)
    // A standalone chat carries a hidden host workspace that may point at this
    // project — it must not leak into a project-scoped search.
    conditions.push(`c.kind IS NOT 'direct'`)
  } else if (directOnly) {
    conditions.push(`c.kind = 'direct'`)
  }

  if (parsed.text) {
    const pattern = likePattern(parsed.text)
    conditions.push(`lower(m.content_json) LIKE lower(?) ESCAPE '\\'`)
    params.push(pattern)
  }
  if (parsed.role) {
    conditions.push('m.role = ?')
    params.push(parsed.role)
  }
  if (parsed.scope) {
    const pattern = likePattern(parsed.scope)
    conditions.push(`(c.title LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')`)
    params.push(pattern, pattern)
  }
  if (parsed.after !== null) {
    conditions.push('m.timestamp >= ?')
    params.push(parsed.after)
  }
  if (parsed.before !== null) {
    conditions.push('m.timestamp <= ?')
    params.push(parsed.before)
  }

  const sql = `
    SELECT
      m.id AS messageId,
      m.conversation_id AS conversationId,
      c.title AS conversationTitle,
      p.name AS projectName,
      m.role AS role,
      m.timestamp AS timestamp,
      m.content_json AS contentJson
    FROM messages m
    INNER JOIN conversations c ON c.id = m.conversation_id
    LEFT JOIN workspaces w ON w.id = c.id
    LEFT JOIN projects p ON p.id = w.project_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY m.timestamp DESC
    LIMIT ?
  `

  const rows = await getSQLiteDB().queryAll<MessageSearchRow>(sql, [
    ...params,
    Math.max(1, Math.min(Math.floor(limit), 100)),
  ])

  return rows.map((row) => {
    const text = decodeContentText(row.contentJson)
    return {
      messageId: row.messageId,
      conversationId: row.conversationId,
      conversationTitle: row.conversationTitle,
      projectName: row.projectName ?? null,
      role: row.role,
      timestamp: row.timestamp,
      // The SQL already guarantees a plain-text body; a filter-only query has
      // no keyword to highlight, which is the one case that yields null.
      snippet: text ? buildSnippet(text, parsed.text) : null,
    }
  })
}
