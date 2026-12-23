import type { SubagentExecutionMetadata } from '@/agent/subagent/async-types'
import type { SQLiteTransaction } from '../sqlite-database'
import type { AgentMode } from '@/agent/agent-mode'
import type { Message } from '@/agent/message-types'
import type { SubagentTaskStatus, SubagentTaskUsage, SubagentType } from '@/agent/tools/tool-types'
import { boolToInt, getSQLiteDB, intToBool, parseJSON, toJSON } from '../sqlite-database'

interface SubagentTaskRow {
  execution_json: string | null
  agent_id: string
  workspace_id: string
  name: string | null
  description: string
  status: string
  mode: string
  subagent_type: string
  parent_tool_call_id: string | null
  timeout_ms: number | null
  actor_id: string | null
  role: string | null
  team_task_id: string | null
  team_run_key: string | null
  messages_json: string
  queue_json: string
  usage_json: string | null
  error_json: string | null
  stopped: number
  created_at: number
  updated_at: number
  last_activity_at: number
}

export interface StoredSubagentTask {
  execution?: SubagentExecutionMetadata
  agentId: string
  workspaceId: string
  name?: string
  description: string
  status: SubagentTaskStatus
  mode: AgentMode
  subagent_type: SubagentType
  parentToolCallId?: string
  timeout_ms?: number
  /** Actor persona this execution ran as; null/undefined = anonymous. */
  actorId?: string | null
  /** Inline role statement, restored so a resumed member keeps its prompt. */
  role?: string
  /** Team board task this execution fulfils. */
  teamTaskId?: string
  /** Board run this task belongs to, pinned at spawn. */
  teamRunKey?: string
  messages: Message[]
  queue: Array<{ message: string; enqueued_at: number }>
  usage?: SubagentTaskUsage
  error?: { code: string; message: string }
  stopped: boolean
  created_at: number
  updated_at: number
  last_activity_at: number
}

export interface TransitionSubagentStatusInput {
  workspaceId: string
  agentId: string
  fromStatus: SubagentTaskStatus | SubagentTaskStatus[]
  toStatus: SubagentTaskStatus
  mode: AgentMode
  messages: Message[]
  queue: Array<{ message: string; enqueued_at: number }>
  usage?: SubagentTaskUsage
  error?: { code: string; message: string }
  stopped: boolean
  updated_at: number
  last_activity_at: number
}

export interface TransitionSubagentStatusResult {
  applied: boolean
  currentStatus?: SubagentTaskStatus
}

export class SubagentRepository {
  async findByWorkspaceId(workspaceId: string): Promise<StoredSubagentTask[]> {
    const db = getSQLiteDB()
    const rows = await db.queryAll<SubagentTaskRow>(
      `SELECT *
         FROM subagent_tasks
        WHERE workspace_id = ?
        ORDER BY updated_at DESC`,
      [workspaceId]
    )
    return rows.map((row) => this.rowToTask(row))
  }

  /**
   * Every task of a conversation, WITHOUT the transcripts.
   *
   * `findByWorkspaceId` selects `*`, which pulls `messages_json` for every task —
   * 130 MB across this install, with one row at 17 MB. Hydration at startup only
   * needs the labels and the status badge, so reading the transcripts there parsed
   * the whole history into strings the tab never used.
   */
  async findMetadataByWorkspaceId(workspaceId: string): Promise<StoredSubagentTask[]> {
    const db = getSQLiteDB()
    const rows = await db.queryAll<SubagentTaskRow>(
      `SELECT execution_json, agent_id, workspace_id, name, description, status, mode,
              subagent_type, parent_tool_call_id, timeout_ms,
              actor_id, role, team_task_id, team_run_key,
              '[]' AS messages_json,
              queue_json, usage_json, error_json, stopped, created_at, updated_at, last_activity_at
         FROM subagent_tasks
        WHERE workspace_id = ?
        ORDER BY updated_at DESC`,
      [workspaceId]
    )
    return rows.map((row) => this.rowToTask(row))
  }

  /**
   * One task, for opening a single transcript.
   *
   * Exists so a panel does not have to parse every transcript of the conversation
   * to show one: `findByWorkspaceId` JSON-parses all of them, which on a long
   * conversation is the largest single allocation the UI makes.
   */
  async findByAgentId(workspaceId: string, agentId: string): Promise<StoredSubagentTask | null> {
    const db = getSQLiteDB()
    const row = await db.queryFirst<SubagentTaskRow>(
      `SELECT *
         FROM subagent_tasks
        WHERE workspace_id = ?
          AND agent_id = ?`,
      [workspaceId, agentId]
    )
    return row ? this.rowToTask(row) : null
  }

  /** Acknowledge a single attempt without changing execution or result delivery. */
  async acknowledge(workspaceId: string, agentId: string, executionId: string): Promise<void> {
    const db = getSQLiteDB()
    await db.execute(
      `UPDATE subagent_tasks SET execution_json = json_set(execution_json, '$.acknowledged', json('true'))
       WHERE workspace_id = ? AND agent_id = ? AND json_extract(execution_json, '$.executionId') = ?`,
      [workspaceId, agentId, executionId]
    )
  }

  async getStatus(workspaceId: string, agentId: string): Promise<SubagentTaskStatus | null> {
    const db = getSQLiteDB()
    const row = await db.queryFirst<{ status: string }>(
      `SELECT status
         FROM subagent_tasks
        WHERE workspace_id = ?
          AND agent_id = ?`,
      [workspaceId, agentId]
    )
    return (row?.status as SubagentTaskStatus | undefined) || null
  }

  async saveBatch(workspaceId: string, tasks: StoredSubagentTask[]): Promise<void> {
    const db = getSQLiteDB()
    await db.transaction(async (tx) => {
      for (const task of tasks) {
        await saveSubagentTask(tx, workspaceId, task)
      }
    })
  }

  /** Commit a canonical checkpoint without changing the task's execution or lifecycle. */
  async commitMessages(input: {
    workspaceId: string
    agentId: string
    executionId: string
    messages: Message[]
  }): Promise<{ applied: boolean }> {
    const db = getSQLiteDB()
    return db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE subagent_tasks
            SET messages_json = ?
          WHERE workspace_id = ?
            AND agent_id = ?
            AND json_extract(execution_json, '$.executionId') = ?
            AND status IN ('pending', 'running')
            AND stopped = 0`,
        [toJSON(input.messages), input.workspaceId, input.agentId, input.executionId]
      )
      const changed = await tx.queryFirst<{ count: number }>('SELECT changes() as count')
      return { applied: (changed?.count || 0) > 0 }
    })
  }

  async deleteTask(workspaceId: string, agentId: string): Promise<void> {
    const db = getSQLiteDB()
    await db.execute(
      `DELETE FROM subagent_tasks
        WHERE workspace_id = ?
          AND agent_id = ?`,
      [workspaceId, agentId]
    )
  }

  async transitionStatus(
    input: TransitionSubagentStatusInput
  ): Promise<TransitionSubagentStatusResult> {
    const db = getSQLiteDB()
    const fromStatuses = Array.isArray(input.fromStatus) ? input.fromStatus : [input.fromStatus]
    if (fromStatuses.length === 0) {
      return { applied: false }
    }

    const placeholders = fromStatuses.map(() => '?').join(', ')
    // Wrap UPDATE + changes() in a transaction so no other async operation
    // (e.g. saveBatch) can interleave between them and corrupt the changes() count.
    return db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE subagent_tasks
            SET status = ?,
                mode = ?,
                messages_json = ?,
                queue_json = ?,
                usage_json = ?,
                error_json = ?,
                stopped = ?,
                updated_at = ?,
                last_activity_at = ?
          WHERE workspace_id = ?
            AND agent_id = ?
            AND status IN (${placeholders})`,
        [
          input.toStatus,
          input.mode,
          toJSON(input.messages),
          toJSON(input.queue),
          toJSON(input.usage || null),
          toJSON(input.error || null),
          boolToInt(input.stopped),
          input.updated_at,
          input.last_activity_at,
          input.workspaceId,
          input.agentId,
          ...fromStatuses,
        ]
      )
      const changed = await tx.queryFirst<{ count: number }>('SELECT changes() as count')
      if ((changed?.count || 0) > 0) {
        return { applied: true }
      }
      const current = await tx.queryFirst<{ status: string }>(
        `SELECT status
           FROM subagent_tasks
          WHERE workspace_id = ?
            AND agent_id = ?`,
        [input.workspaceId, input.agentId]
      )
      return {
        applied: false,
        currentStatus: current?.status as SubagentTaskStatus | undefined,
      }
    })
  }

  private rowToTask(row: SubagentTaskRow): StoredSubagentTask {
    return {
      execution:
        parseJSON<SubagentExecutionMetadata | null>(row.execution_json || '', null) || undefined,
      agentId: row.agent_id,
      workspaceId: row.workspace_id,
      name: row.name || undefined,
      description: row.description,
      status: row.status as SubagentTaskStatus,
      mode: row.mode === 'plan' ? 'plan' : 'act',
      subagent_type: row.subagent_type as SubagentType,
      parentToolCallId: row.parent_tool_call_id || undefined,
      timeout_ms: row.timeout_ms ?? undefined,
      actorId: row.actor_id || undefined,
      role: row.role || undefined,
      teamTaskId: row.team_task_id || undefined,
      teamRunKey: row.team_run_key || undefined,
      messages: parseJSON<Message[]>(row.messages_json, []),
      queue: parseJSON<Array<{ message: string; enqueued_at: number }>>(row.queue_json, []),
      usage: parseJSON<SubagentTaskUsage | null>(row.usage_json || '', null) || undefined,
      error:
        parseJSON<{ code: string; message: string } | null>(row.error_json || '', null) ||
        undefined,
      stopped: intToBool(row.stopped),
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_activity_at: row.last_activity_at,
    }
  }
}

/** Shared transaction primitive for terminal task + completion atomicity. */
export async function saveSubagentTask(
  tx: SQLiteTransaction,
  workspaceId: string,
  task: StoredSubagentTask
): Promise<void> {
  await tx.execute(
    `INSERT INTO subagent_tasks (
        agent_id, workspace_id, name, description, status, mode, subagent_type, parent_tool_call_id, timeout_ms,
        actor_id, role, team_task_id, team_run_key,
        messages_json, queue_json, usage_json, error_json, stopped,
        created_at, updated_at, last_activity_at, execution_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       workspace_id = excluded.workspace_id,
       name = excluded.name,
       description = excluded.description,
       status = excluded.status,
       mode = excluded.mode,
       subagent_type = excluded.subagent_type,
       parent_tool_call_id = excluded.parent_tool_call_id,
       timeout_ms = excluded.timeout_ms,
       actor_id = excluded.actor_id,
       role = excluded.role,
       team_task_id = excluded.team_task_id,
       team_run_key = excluded.team_run_key,
       messages_json = excluded.messages_json,
       queue_json = excluded.queue_json,
       usage_json = excluded.usage_json,
       error_json = excluded.error_json,
       stopped = excluded.stopped,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       last_activity_at = excluded.last_activity_at,
       execution_json = CASE
         WHEN json_extract(subagent_tasks.execution_json, '$.executionId') = json_extract(excluded.execution_json, '$.executionId')
           AND json_extract(subagent_tasks.execution_json, '$.acknowledged') = 1
         THEN json_set(excluded.execution_json, '$.acknowledged', json('true'))
         ELSE excluded.execution_json END
     WHERE excluded.updated_at >= subagent_tasks.updated_at`,
    [
      task.agentId,
      workspaceId,
      task.name || null,
      task.description,
      task.status,
      task.mode,
      task.subagent_type,
      task.parentToolCallId || null,
      task.timeout_ms ?? null,
      task.actorId ?? null,
      task.role ?? null,
      task.teamTaskId ?? null,
      task.teamRunKey ?? null,
      toJSON(task.messages),
      toJSON(task.queue),
      toJSON(task.usage || null),
      toJSON(task.error || null),
      boolToInt(task.stopped),
      task.created_at,
      task.updated_at,
      task.last_activity_at,
      toJSON(task.execution || null),
    ]
  )
}

let subagentRepoInstance: SubagentRepository | null = null

export function getSubagentRepository(): SubagentRepository {
  if (!subagentRepoInstance) {
    subagentRepoInstance = new SubagentRepository()
  }
  return subagentRepoInstance
}
