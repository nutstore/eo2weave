// グローバルメッセージ検索
export const search = {
    title: "メッセージを検索",
    placeholder: "このプロジェクトのメッセージを検索…",
    hint: 'フィルター: from:me / from:ai / in:"プロジェクト名" / before:2026-12-01 / after:2026-12-01',
    idle: "キーワードを入力すると、このプロジェクト内の全メッセージを検索します",
    searching: "検索中…",
    noResults: "一致するメッセージがありません",
    resultCount: "{count} 件のメッセージが見つかりました",
    truncated: "結果が多いため、先頭 {count} 件のみ表示しています",
    role: {
      user: "自分",
      assistant: "AI",
    },
    filters: {
      all: "すべて",
      clear: "クリア",
    },
    footer: {
      navigate: "↑↓ 選択",
      jump: "Enter で移動",
      close: "Esc 閉じる",
    },
} as const
