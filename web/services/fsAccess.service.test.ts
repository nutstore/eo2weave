import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mocks = vi.hoisted(() => ({ track: vi.fn() }))

vi.mock('@/lib/analytics', () => ({ track: mocks.track }))

const { isSupported, pickDirectory, selectFolderReadWrite } = await import('./fsAccess.service')

describe('fsAccess.service', () => {
  const originalShowDirectoryPicker = window.showDirectoryPicker

  beforeEach(() => {
    // Reset window.showDirectoryPicker before each test
    delete (window as any).showDirectoryPicker
    mocks.track.mockClear()
  })

  afterEach(() => {
    // Restore original
    window.showDirectoryPicker = originalShowDirectoryPicker
  })

  describe('isSupported', () => {
    it('should return true when showDirectoryPicker is available', () => {
      window.showDirectoryPicker = vi.fn()

      expect(isSupported()).toBe(true)
    })

    it('should return false when showDirectoryPicker is not available', () => {
      delete (window as any).showDirectoryPicker

      expect(isSupported()).toBe(false)
    })
  })

  describe('selectFolderReadWrite', () => {
    it('should call showDirectoryPicker with readwrite mode', async () => {
      const mockHandle = {
        name: 'test-folder',
        kind: 'directory',
      }
      window.showDirectoryPicker = vi.fn().mockResolvedValue(mockHandle)

      const handle = await selectFolderReadWrite()

      expect(window.showDirectoryPicker).toHaveBeenCalledOnce()
      expect(window.showDirectoryPicker).toHaveBeenCalledWith({ mode: 'readwrite' })
      expect(handle).toEqual(mockHandle)
    })

    it('should throw error when API is not supported', async () => {
      delete (window as any).showDirectoryPicker

      await expect(selectFolderReadWrite()).rejects.toThrow(
        'File System Access API is not supported'
      )
    })

    it('should propagate errors from showDirectoryPicker', async () => {
      const error = new Error('User cancelled')
      window.showDirectoryPicker = vi.fn().mockRejectedValue(error)

      await expect(selectFolderReadWrite()).rejects.toThrow('User cancelled')
    })

    it('should handle AbortError when user cancels', async () => {
      const error = new DOMException('User cancelled', 'AbortError')
      window.showDirectoryPicker = vi.fn().mockRejectedValue(error)

      await expect(selectFolderReadWrite()).rejects.toThrow('User cancelled')
    })
  })

  /**
   * The event is a plain count with no properties, so completeness IS the
   * metric: every entry point has to route through pickDirectory, and a
   * cancelled pick must never be counted as a grant.
   */
  describe('pickDirectory', () => {
    it('reports a successful grant', async () => {
      const mockHandle = { name: 'test-folder', kind: 'directory' }
      window.showDirectoryPicker = vi.fn().mockResolvedValue(mockHandle)

      await pickDirectory({ mode: 'read' })

      expect(mocks.track).toHaveBeenCalledOnce()
      expect(mocks.track).toHaveBeenCalledWith('eo2weave_folder_auth_success')
    })

    it('passes the caller options through unchanged', async () => {
      window.showDirectoryPicker = vi.fn().mockResolvedValue({ name: 'x', kind: 'directory' })

      await pickDirectory({ mode: 'readwrite', id: 'app-directory' })

      expect(window.showDirectoryPicker).toHaveBeenCalledWith({
        mode: 'readwrite',
        id: 'app-directory',
      })
    })

    it('does not report when the user cancels', async () => {
      window.showDirectoryPicker = vi
        .fn()
        .mockRejectedValue(new DOMException('User cancelled', 'AbortError'))

      await expect(pickDirectory()).rejects.toThrow()
      expect(mocks.track).not.toHaveBeenCalled()
    })

    it('does not report when the picker fails', async () => {
      window.showDirectoryPicker = vi.fn().mockRejectedValue(new Error('SecurityError'))

      await expect(pickDirectory()).rejects.toThrow('SecurityError')
      expect(mocks.track).not.toHaveBeenCalled()
    })
  })
})
