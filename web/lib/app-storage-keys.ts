/**
 * sessionStorage / localStorage keys shared between store layers.
 *
 * Kept in a dependency-free module so `store/project.store` and
 * `store/conversation-load` (both writers and readers) can reference the
 * exact same keys without importing each other's module graphs.
 */
export const PROJECT_STORE_INIT_ERROR_KEY = 'creatorweave:project-store-init-error'
export const CONVERSATION_STORE_LOAD_ERROR_KEY = 'creatorweave:conversation-store-load-error'
