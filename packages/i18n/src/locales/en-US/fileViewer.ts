export const fileViewer = {
    pendingFiles: "Pending Files",
    undoChanges: "Undo Changes",
    noFiles: "No files",
} as const

export const standalonePreview = {
    cannotLoadPreview: "Cannot load preview content",
    clickToRetry: "Click to retry",
    copiedToClipboard: "Copied to clipboard",
    refreshed: "Refreshed",
    refresh: "Refresh",
    inspectorEnabled: "Inspector enabled - click page element to copy info",
    inspectorDisabled: "Inspector disabled",
    inspectorActive: "Inspecting - click to disable",
    clickToEnableInspector: "Click to enable inspector",
    inspecting: "Inspecting",
    inspect: "Inspect",
} as const

// File Preview
export const filePreview = {
    cannotReadFile: "Cannot read file",
    fileTooLarge: "File too large ({size}), maximum supported is {maxSize}",
    readFileFailed: "Failed to read file: {error}",
    workspaceLinkNotFound: "File \"{path}\" not found — it may have been deleted or not created yet",
    clickFileTreeToPreview: "Click a file in the file tree to preview",
    conflict: "Conflict",
    diskFileNewer: "Disk file is newer than OPFS, there may be a conflict",
    copyContent: "Copy content",
    close: "Close",
    binaryFile: "Binary file",
    preview: "Preview",
    source: "Source",
    // Comment feature
    clickLineToComment: "Click line number to comment",
    selectToComment: "Select text or click line to comment",
    addComment: "Add comment...",
    send: "Send",
    commentsCount: "{count} comments",
    sendToAI: "Send to AI",
    clearComments: "Clear all comments",
    // Open in new tab (generic, used by any format with external preview)
    openInNewTab: "Open in new tab",
    openInNewTabFailed: "Failed to open: {error}",
    download: "Download file",
    downloadFailed: "Download failed",
    refresh: "Reload from disk",
    // Edit mode
    editMode: "Edit",
    previewMode: "Preview",
    save: "Save",
    saved: "Saved",
    saveFailed: "Save failed",
    unsavedOnClose: "You have unsaved changes. Close anyway?",
    unsavedOnSwitch: "You have unsaved changes. Discard them?",
    discardChanges: "Discard changes",
    // Display mode toggle
    switchToOverlay: "Switch to full-width overlay",
    switchToSplit: "Switch to side-by-side split",
} as const

// Office file preview
export const officePreview = {
    uploading: "Uploading file...",
    creatingToken: "Generating preview...",
    loadingEditor: "Loading editor...",
    retry: "Retry",
    openInNewTab: "Preview in new tab",
} as const
