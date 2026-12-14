// 전체 메시지 검색
export const search = {
    title: "메시지 검색",
    placeholder: "이 프로젝트의 메시지 검색…",
    hint: '필터: from:me / from:ai / in:"프로젝트명" / before:2026-12-01 / after:2026-12-01',
    idle: "키워드를 입력하면 이 프로젝트의 모든 대화에서 메시지를 검색합니다",
    searching: "검색 중…",
    noResults: "일치하는 메시지가 없습니다",
    resultCount: "{count}개의 메시지를 찾았습니다",
    truncated: "결과가 많아 처음 {count}개만 표시합니다",
    role: {
      user: "나",
      assistant: "AI",
    },
    filters: {
      all: "전체",
      clear: "지우기",
    },
    footer: {
      navigate: "↑↓ 선택",
      jump: "Enter 이동",
      close: "Esc 닫기",
    },
} as const
