// 欢迎页
export const welcome = {
    title: "怡氧®AI",
    greeting: "有什么工作需要我处理？",
    tagline: "面向创作者的 AI 原生工作台",
    placeholder: "输入消息开始对话...",
    send: "发送",
    // Drag and drop overlay
    // Shown while the async API-key check is in flight (avoids flashing the
    // "no API key" setup card before SQLite has been consulted).
    checkingConfig: "正在检查 AI 配置...",
    // Minimal-list setup card（未配置 API Key 时展示）：头部为「连接 AI」
    // 标签（welcome.apiKeyLabel），计费差异写在各行描述里。
    // Extension card (global build): 通过浏览器插件登录 ChatGPT 免 Key 使用 GPT 模型。
    setupExtensionTitle: "通过浏览器插件使用 GPT",
    setupExtensionDesc: "安装插件后用 ChatGPT 账号登录 Codex 授权——用量走你的 ChatGPT 订阅额度，不走 API 计费，无需 API Key。推荐模型：GPT-6 Luna（或 GPT-5.6 Luna）",
    setupExtensionRecommend: "推荐",
    // Domestic login hero (prototype: login-view in 侧边栏与签到积分引导)
    loginTitle: "登录坚果云 AI，开始对话",
    loginBenefitNoKey: "一键登录，免填 API Key",
    loginBenefitModels: "内置多个 AI 模型，开箱即用",
    loginCta: "登录坚果云 AI",
    loginCustomConfig: "自定义配置",
    setupApiKeyTitle: "配置自己的 API Key",
    setupApiKeyDesc: "按各家 API 计费，支持 OpenAI、OpenRouter、Anthropic 等",
    // select-model step (key saved but no default provider/model chosen)
    selectModelCardTitle: "Key 已保存，再选一个默认模型",
    selectModelActionTitle: "选择默认服务商和模型",
    selectModelActionDesc: "在设置里展开已配置的服务商，从模型列表中选一个作为默认",
    // Link to the model configuration guide (shown as a ? icon on setup cards)
    setupGuideTooltip: "查看配置教程：服务商 Key、常用模型与默认模型",
    setupGuideLinkTitle: "如何配置？",
    setupGuideLinkDesc: "三步完成：服务商 Key → 常用模型 → 默认模型",
    // Conditional onboarding labels (these are not a linear progress count)
    apiKeyLabel: "连接 AI",
    welcomeHeading: "欢迎使用 怡氧®AI",
    welcomeSubtitle: "本地 AI 创作工坊，文件和代码都在浏览器中",
    continueButton: "继续",
    skipButton: "暂时跳过",
    readyHint: "可以直接对话，或拖入文件让我处理",
    // Remaining gate only (mount-folder step removed, #82): api-key / select-model
    sendBlockedNotReady: "请先完成模型配置——输入的内容已保存，配置完成后即可发送。",
    gateway: {
        title: "登录坚果云 AI",
        close: "关闭",
        requesting: "正在创建授权会话...",
        enterCode: "请在新打开的页面输入以下代码完成授权",
        authCodeLabel: "授权代码",
        copy: "复制",
        openAuthPage: "打开授权页面",
        waiting: "等待授权完成...",
        success: "登录成功！",
        clientIdMissing:
            "Client ID 未配置，请设置 NEXT_PUBLIC_JIANGUOYUN_AI_CLIENT_ID 环境变量",
        authFailedFallback: "认证失败",
    },
} as const
