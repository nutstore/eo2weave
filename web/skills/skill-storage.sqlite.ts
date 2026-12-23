/**
 * Skill Storage - SQLite persistence for skills.
 */

import type { StoredSkill, Skill, SkillMetadata, SkillResource } from './skill-types'
import { getSkillRepository } from '@/sqlite'

const DEV = process.env.NODE_ENV !== 'production'

let initPromise: Promise<void> | null = null

/** Initialize SQLite for skills (with promise caching to prevent race conditions) */
async function ensureInitialized(): Promise<void> {
  if (initPromise) {
    return initPromise
  }
  initPromise = (async () => {
    try {
      const { initSQLiteDB } = await import('@/sqlite')
      await initSQLiteDB()
    } catch (error) {
      // Clear promise on error to allow retry
      initPromise = null
      throw error
    }
  })()
  return initPromise
}

/** Get all stored skills */
export async function getAllSkills(): Promise<StoredSkill[]> {
  await ensureInitialized()
  const repo = getSkillRepository()
  const skills = await repo.findAll()
  return skills.filter((skill) => skill.source !== 'project')
}

/** Get all skill metadata (lightweight, no instruction/examples/templates content) */
export async function getAllSkillMetadata(): Promise<SkillMetadata[]> {
  await ensureInitialized()
  const repo = getSkillRepository()
  const metadata = await repo.findAllMetadata()
  return metadata.filter((skill) => skill.source !== 'project')
}

/** Get a single skill by ID */
export async function getSkillById(id: string): Promise<StoredSkill | undefined> {
  await ensureInitialized()
  const repo = getSkillRepository()
  const skill = await repo.findById(id)
  if (!skill || skill.source === 'project') return undefined
  return skill
}

/** Save a skill (insert or update) */
export async function saveSkill(skill: Skill, rawContent: string): Promise<void> {
  if (skill.source === 'project') {
    console.warn('[SkillStorage] Ignoring attempt to persist project skill to SQLite:', skill.id)
    return
  }
  await ensureInitialized()
  const repo = getSkillRepository()
  const stored: StoredSkill = {
    ...skill,
    rawContent,
    updatedAt: Date.now(),
  }
  await repo.save(stored)
}

/** Delete a skill by ID */
export async function deleteSkill(id: string): Promise<void> {
  await ensureInitialized()
  const repo = getSkillRepository()
  await repo.delete(id)
}

/** Toggle a skill's enabled status */
export async function toggleSkill(id: string, enabled: boolean): Promise<void> {
  await ensureInitialized()
  const repo = getSkillRepository()
  await repo.toggleEnabled(id, enabled)
}

/** Get skills by category */
export async function getSkillsByCategory(category: string): Promise<StoredSkill[]> {
  await ensureInitialized()
  const repo = getSkillRepository()
  const skills = await repo.findByCategory(category)
  return skills.filter((skill) => skill.source !== 'project')
}

/** Get enabled skills only */
export async function getEnabledSkills(): Promise<StoredSkill[]> {
  await ensureInitialized()
  const repo = getSkillRepository()
  const skills = await repo.findEnabled()
  return skills.filter((skill) => skill.source !== 'project')
}

//=============================================================================
// Resource Methods (for on-demand loading)
//=============================================================================

/** Get all resources for a skill */
export async function getSkillResources(skillId: string): Promise<SkillResource[]> {
  await ensureInitialized()
  const repo = getSkillRepository()
  return await repo.getResources(skillId)
}

/** Get a specific resource by skill ID and resource path */
export async function getSkillResource(
  skillId: string,
  resourcePath: string
): Promise<SkillResource | undefined> {
  await ensureInitialized()
  const repo = getSkillRepository()
  return (await repo.getResource(skillId, resourcePath)) || undefined
}

/** Get a resource by its composite ID */
export async function getResourceById(resourceId: string): Promise<SkillResource | undefined> {
  await ensureInitialized()
  const repo = getSkillRepository()
  return (await repo.getResourceById(resourceId)) || undefined
}

/** Save a resource (insert or update) */
export async function saveSkillResource(resource: SkillResource): Promise<void> {
  if (resource.skillId.startsWith('project:')) {
    console.warn(
      '[SkillStorage] Ignoring attempt to persist project skill resource to SQLite:',
      resource.id
    )
    return
  }
  await ensureInitialized()
  const repo = getSkillRepository()
  await repo.saveResource(resource)
}

/** Delete a resource */
export async function deleteSkillResource(resourceId: string): Promise<void> {
  await ensureInitialized()
  const repo = getSkillRepository()
  await repo.deleteResource(resourceId)
}

/** Delete all resources for a skill */
export async function deleteSkillResources(skillId: string): Promise<void> {
  await ensureInitialized()
  const repo = getSkillRepository()
  await repo.deleteResourcesForSkill(skillId)
}

/** Get resource count for a skill */
export async function getSkillResourceCount(skillId: string): Promise<number> {
  await ensureInitialized()
  const repo = getSkillRepository()
  return await repo.getResourceCount(skillId)
}

/** Get total resource size for a skill */
export async function getSkillResourceTotalSize(skillId: string): Promise<number> {
  await ensureInitialized()
  const repo = getSkillRepository()
  return await repo.getTotalResourceSize(skillId)
}

/** Get skill by name (case-insensitive) - for skill tools */
export async function getSkillByName(name: string): Promise<StoredSkill | undefined> {
  await ensureInitialized()
  const repo = getSkillRepository()
  const skill = await repo.findByName(name)
  if (!skill || skill.source === 'project') return undefined
  return skill
}

/** Get all enabled skill names - for tool enum generation */
export async function getAllEnabledSkillNames(): Promise<string[]> {
  await ensureInitialized()
  const repo = getSkillRepository()
  return await repo.getEnabledSkillNames()
}

/**
 * Remove legacy persisted project skills/resources from SQLite.
 * Project skills are runtime-only and scoped to the active project.
 */
export async function purgeProjectSkillsFromStorage(): Promise<number> {
  await ensureInitialized()
  const repo = getSkillRepository()
  const legacyProjectSkills = await repo.findBySource('project')

  for (const skill of legacyProjectSkills) {
    await repo.deleteResourcesForSkill(skill.id)
    await repo.delete(skill.id)
  }

  if (legacyProjectSkills.length > 0) {
    if (DEV) {
      console.log(
        `[SkillStorage] Purged ${legacyProjectSkills.length} legacy project skill(s) from SQLite`
      )
    }
  }

  return legacyProjectSkills.length
}
