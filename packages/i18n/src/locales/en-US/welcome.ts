export const welcome = {
    title: "EO2Weave",
    greeting: "What can I help you with today?",
    tagline: "AI-Native Workspace for Creators",
    placeholder: "Type a message to start...",
    send: "Send",
    // Shown while the async API-key check is in flight (avoids flashing the
    // "no API key" setup card before SQLite has been consulted).
    checkingConfig: "Checking AI configuration...",
    // Minimal-list setup card (no API key configured): header is the
    // 'Connect AI' label (welcome.apiKeyLabel); row descriptions carry the
    // billing story per path.
    // Extension card (global build): log in to ChatGPT through the browser
    // extension to use GPT models without an API key.
    setupExtensionTitle: "Use GPT via Browser Extension",
    setupExtensionDesc: "Install the extension and log in to Codex with your ChatGPT account — usage draws on your ChatGPT subscription, not API billing, so no API Key is needed. Recommended model: GPT-6 Luna (or GPT-5.6 Luna)",
    setupExtensionRecommend: "Recommended",
    // Domestic login hero (prototype: login-view in 侧边栏与签到积分引导)
    loginTitle: "Log in to Jianguoyun AI to start chatting",
    loginBenefitNoKey: "One-click login — no API Key needed",
    loginBenefitModels: "Multiple AI models built in, ready to use",
    loginCta: "Log in to Jianguoyun AI",
    loginCustomConfig: "Custom setup",
    setupApiKeyTitle: "Configure Your Own API Key",
    setupApiKeyDesc: "Billed per provider — supports OpenAI, OpenRouter, Anthropic, and more",
    // select-model step (key saved but no default provider/model chosen)
    selectModelCardTitle: "Key saved — now pick a default model",
    selectModelActionTitle: "Choose a default provider & model",
    selectModelActionDesc: "Expand a configured provider in Settings and pick one model as your default",
    // Link to the model configuration guide (shown as a ? icon on setup cards)
    setupGuideTooltip: "Open the setup guide: provider key, pinned models & default model",
    setupGuideLinkTitle: "How do I set this up?",
    setupGuideLinkDesc: "Three steps: provider key → pinned models → default model",
    // Conditional onboarding labels (these are not a linear progress count)
    apiKeyLabel: "Connect AI",
    welcomeHeading: "Welcome to eo2weave",
    welcomeSubtitle: "Your local AI workspace for files, code, and creation",
    continueButton: "Continue",
    skipButton: "Skip for now",
    readyHint: "Type a message, or drop in a file and I'll take it from there",
    // Remaining gate only (mount-folder step removed, #82): api-key / select-model
    sendBlockedNotReady: "Finish the model setup first — your text is saved and ready once you're set up.",
    gateway: {
        title: "Login to Jianguoyun AI",
        close: "Close",
        requesting: "Creating authorization session...",
        enterCode: "Enter the following code on the authorization page",
        authCodeLabel: "Authorization Code",
        copy: "Copy",
        openAuthPage: "Open Authorization Page",
        waiting: "Waiting for authorization...",
        success: "Login successful!",
        clientIdMissing:
            "Client ID not configured. Set NEXT_PUBLIC_JIANGUOYUN_AI_CLIENT_ID env variable.",
        authFailedFallback: "Authentication failed",
    },
} as const
