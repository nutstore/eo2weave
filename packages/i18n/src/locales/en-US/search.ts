// Global message search
export const search = {
    title: "Search messages",
    placeholder: "Search messages in this project…",
    hint: 'Filters: from:me / from:ai / in:"project" / before:2026-12-01 / after:2026-12-01',
    idle: "Type a keyword to search messages across every conversation in this project",
    searching: "Searching…",
    noResults: "No matching messages",
    resultCount: "{count} messages found",
    truncated: "Showing the first {count} results",
    role: {
      user: "Me",
      assistant: "AI",
    },
    filters: {
      all: "All",
      clear: "Clear",
    },
    footer: {
      navigate: "↑↓ to select",
      jump: "Enter to jump",
      close: "Esc to close",
    },
} as const
