// ファイルビューア
export const fileViewer = {
    pendingFiles: "保留中のファイル",
    undoChanges: "変更を取り消す",
    noFiles: "ファイルなし",
} as const

export const standalonePreview = {
    cannotLoadPreview: "プレビューを読み込めません",
    clickToRetry: "クリックして再試行",
    copiedToClipboard: "クリップボードにコピーしました",
    refreshed: "更新済み",
    refresh: "更新",
    inspectorEnabled:
      "インスペクターを有効化 - ページ要素をクリックして情報をコピー",
    inspectorDisabled: "インスペクターを無効化",
    inspectorActive: "検査中 - クリックして無効化",
    clickToEnableInspector: "クリックしてインスペクターを有効化",
    inspecting: "検査中",
    inspect: "検査",
} as const

// ファイルプレビュー
export const filePreview = {
    cannotReadFile: "ファイルを読み込めません",
    fileTooLarge: "ファイルが大きすぎます ({size})、最大サポートは {maxSize}",
    readFileFailed: "ファイルの読み込みに失敗しました: {error}",
    workspaceLinkNotFound: "ファイル「{path}」が見つかりません。削除されたか、まだ作成されていない可能性があります",
    clickFileTreeToPreview: "ファイルツリーでファイルをクリックしてプレビュー",
    conflict: "競合",
    diskFileNewer:
      "ディスクファイルがOPFSより新しいです。競合がある可能性があります",
    copyContent: "コンテンツをコピー",
    close: "閉じる",
    binaryFile: "バイナリファイル",
    preview: "プレビュー",
    source: "ソース",
    // コメント機能
    clickLineToComment: "行番号をクリックしてコメント",
    selectToComment: "テキストを選択、または行番号をクリックしてコメント",
    addComment: "コメントを追加...",
    send: "送信",
    commentsCount: "{count} 件のコメント",
    sendToAI: "AIに送信",
    clearComments: "すべてのコメントをクリア",
    // 新しいタブで開く（汎用、外部プレビューを持つすべてのフォーマットで使用）
    openInNewTab: "新しいタブで開く",
    openInNewTabFailed: "開けませんでした: {error}",
    download: "ファイルをダウンロード",
    downloadFailed: "ダウンロードに失敗しました",
    refresh: "ディスクから再読み込み",
    // 編集モード
    editMode: "編集",
    previewMode: "プレビュー",
    save: "保存",
    saved: "保存しました",
    saveFailed: "保存に失敗しました",
    unsavedOnClose: "未保存の変更があります。閉じますか？",
    unsavedOnSwitch: "未保存の変更があります。破棄しますか？",
    discardChanges: "変更を破棄",
    // 表示モード切替
    switchToOverlay: "全幅オーバーレイに切り替え",
    switchToSplit: "並列スプリットに切り替え",
} as const

// Office ファイルプレビュー
export const officePreview = {
    uploading: "ファイルをアップロード中...",
    creatingToken: "プレビューを生成中...",
    loadingEditor: "エディターを読み込み中...",
    retry: "再試行",
    openInNewTab: "新しいタブでプレビュー",
} as const
