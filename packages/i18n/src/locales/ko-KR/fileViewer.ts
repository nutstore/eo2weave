// 파일 뷰어
export const fileViewer = {
    pendingFiles: "보류 중인 파일",
    undoChanges: "변경 실행 취소",
    noFiles: "파일 없음",
} as const

export const standalonePreview = {
    cannotLoadPreview: "미리보기 콘텐츠를 불러올 수 없습니다",
    clickToRetry: "클릭하여 재시도",
    copiedToClipboard: "클립보드에 복사됨",
    refreshed: "새로 고침됨",
    refresh: "새로 고침",
    inspectorEnabled: "인스펙터 활성화됨 - 페이지 요소를 클릭하여 정보 복사",
    inspectorDisabled: "인스펙터 비활성화됨",
    inspectorActive: "검사 중 - 클릭하여 비활성화",
    clickToEnableInspector: "클릭하여 인스펙터 활성화",
    inspecting: "검사 중",
    inspect: "검사",
} as const

// 파일 미리보기
export const filePreview = {
    cannotReadFile: "파일을 읽을 수 없습니다",
    fileTooLarge: "파일이 너무 큽니다 ({size}), 최대 지원 크기는 {maxSize}",
    readFileFailed: "파일 읽기 실패: {error}",
    workspaceLinkNotFound: "\"{path}\" 파일을 찾을 수 없습니다. 삭제되었거나 아직 생성되지 않았을 수 있습니다",
    clickFileTreeToPreview: "파일 트리에서 파일을 클릭하여 미리보기",
    conflict: "충돌",
    diskFileNewer: "디스크 파일이 OPFS보다 최신입니다. 충돌이 있을 수 있습니다",
    copyContent: "내용 복사",
    close: "닫기",
    binaryFile: "바이너리 파일",
    preview: "미리보기",
    source: "소스",
    // 댓글 기능
    clickLineToComment: "행 번호를 클릭하여 댓글 추가",
    selectToComment: "텍스트를 선택하거나 행 번호를 클릭하여 댓글 추가",
    addComment: "댓글 추가...",
    send: "보내기",
    commentsCount: "{count}개 댓글",
    sendToAI: "AI에게 보내기",
    clearComments: "모든 댓글 지우기",
    // 새 탭에서 열기 (범용, 외부 미리보기가 있는 모든 형식에서 사용)
    openInNewTab: "새 탭에서 열기",
    openInNewTabFailed: "열기 실패: {error}",
    download: "파일 다운로드",
    downloadFailed: "다운로드 실패",
    refresh: "디스크에서 다시 불러오기",
    // 편집 모드
    editMode: "편집",
    previewMode: "미리보기",
    save: "저장",
    saved: "저장됨",
    saveFailed: "저장 실패",
    unsavedOnClose: "저장하지 않은 변경 사항이 있습니다. 닫으시겠습니까?",
    unsavedOnSwitch: "저장하지 않은 변경 사항이 있습니다. 삭제하시겠습니까?",
    discardChanges: "변경 사항 버리기",
    // 표시 모드 전환
    switchToOverlay: "전체 너비 오버레이로 전환",
    switchToSplit: "나란히 분할로 전환",
} as const

// Office 파일 미리보기
export const officePreview = {
    uploading: "파일 업로드 중...",
    creatingToken: "미리보기 생성 중...",
    loadingEditor: "에디터 로딩 중...",
    retry: "재시도",
    openInNewTab: "새 탭에서 미리보기",
} as const
