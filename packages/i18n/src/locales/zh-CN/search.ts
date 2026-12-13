// 全局消息搜索
export const search = {
    title: "搜索消息",
    placeholder: "搜索当前项目的消息…",
    hint: '支持 from:me / from:ai / in:"项目名" / before:2026-12-01 / after:2026-12-01',
    idle: "输入关键词，搜索当前项目下所有对话的消息",
    searching: "搜索中…",
    noResults: "没有找到匹配的消息",
    resultCount: "找到 {count} 条消息",
    truncated: "结果较多，仅显示前 {count} 条",
    role: {
      user: "我",
      assistant: "AI",
    },
    filters: {
      all: "全部",
      clear: "清除",
    },
    footer: {
      navigate: "↑↓ 选择",
      jump: "Enter 跳转",
      close: "Esc 关闭",
    },
} as const
