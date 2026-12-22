// 환영 페이지
export const welcome = {
    title: "EO2Weave",
    greeting: "오늘 어떤 일을 도와드릴까요?",
    tagline:
      "지식베이스와 멀티 에이전트 오케스트레이션을 위한 AI 네이티브 Creator Workspace",
    placeholder: "메시지를 입력하여 대화를 시작하세요...",
    send: "전송",
    // Shown while the async API-key check is in flight (avoids flashing the
    // "no API key" setup card before SQLite has been consulted).
    checkingConfig: "AI 설정 확인 중...",
    // Minimal-list setup card: header is the 'Connect AI' label
    // (welcome.apiKeyLabel); row descriptions carry the billing story.
    // Extension card (global build):
    setupExtensionTitle: "브라우저 확장으로 GPT 사용",
    setupExtensionDesc: "확장을 설치하고 ChatGPT 계정으로 Codex에 로그인하세요. 사용량은 ChatGPT 구독 할당량에서 차감되며 API 과금이 아닙니다. API Key 불필요. 추천 모델: GPT-6 Luna (또는 GPT-5.6 Luna)",
    setupExtensionRecommend: "추천",
    // Domestic login hero (prototype: login-view in 侧边栏与签到积分引导)
    loginTitle: "견과클라우드 AI에 로그인하고 대화 시작하기",
    loginBenefitNoKey: "원클릭 로그인, API Key 입력 불필요",
    loginBenefitModels: "여러 AI 모델 내장, 바로 사용 가능",
    loginCta: "견과클라우드 AI 로그인",
    loginCustomConfig: "사용자 지정 설정",
    setupApiKeyTitle: "자체 API Key 구성",
    setupApiKeyDesc: "공급자별 API 과금. OpenAI, OpenRouter, Anthropic 등 지원",
    // select-model step (key saved but no default provider/model chosen)
    selectModelCardTitle: "Key 저장됨 — 기본 모델을 선택하세요",
    selectModelActionTitle: "기본 공급자 및 모델 선택",
    selectModelActionDesc: "설정에서 구성된 공급자를 펼치고 모델을 하나 기본값으로 선택하세요",
    // Link to the model configuration guide (shown as a ? icon on setup cards)
    setupGuideTooltip: "설정 가이드 열기：공급자 Key, 고정 모델 및 기본 모델",
    setupGuideLinkTitle: "설정 방법은?",
    setupGuideLinkDesc: "3 단계：공급자 Key → 고정 모델 → 기본 모델",
    // Conditional onboarding labels (these are not a linear progress count)
    apiKeyLabel: "AI 연결",
    welcomeHeading: "EO2Weave 에 오신 것을 환영합니다",
    welcomeSubtitle: "로컬 AI 워크스페이스, 파일과 코드는 브라우저 안에",
    continueButton: "계속",
    skipButton: "나중에 하기",
    readyHint: "메시지를 입력하거나 파일을 드롭하세요",
    // Remaining gate only (mount-folder step removed, #82): api-key / select-model
    sendBlockedNotReady: "먼저 모델 설정을 완료하세요——입력한 내용은 저장되어 있으며, 설정이 끝나면 바로 보낼 수 있습니다.",
    gateway: {
        title: "견과클라우드 AI 로그인",
        close: "닫기",
        requesting: "인증 세션 생성 중...",
        enterCode: "인증 페이지에서 다음 코드를 입력하세요",
        authCodeLabel: "인증 코드",
        copy: "복사",
        openAuthPage: "인증 페이지 열기",
        waiting: "인증 대기 중...",
        success: "로그인 성공!",
        clientIdMissing:
            "Client ID가 설정되지 않았습니다. NEXT_PUBLIC_JIANGUOYUN_AI_CLIENT_ID 환경 변수를 설정하세요.",
        authFailedFallback: "인증 실패",
    },
} as const
