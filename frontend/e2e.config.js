// e2e.com config, used only for `e2e explore` (an AI agent walks the admin
// panel and reports bugs). The tests themselves are Playwright
// (playwright.config.js). See frontend/e2e/README.md.
//
// Explore always runs e2e's own agent, which needs an API model; a Claude Code
// login cannot drive it. With ANTHROPIC_API_KEY set it uses Claude Sonnet
// (billed per token), otherwise the local Ollama model (free, slower).
import { web } from '@e2e-dev/web'
import { anthropic } from '@ai-sdk/anthropic'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'

const ollama = createOpenAICompatible({
  name: 'ollama',
  baseURL: process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434/v1',
  supportsStructuredOutputs: true,
})

const model = process.env.ANTHROPIC_API_KEY
  ? anthropic('claude-sonnet-5-5')
  : ollama.chatModel(process.env.E2E_OLLAMA_MODEL ?? 'qwen3.6:27b')

/** @type {import('e2e').E2EConfig} */
export default {
  // No e2e test files: explore needs none.
  tests: 'e2e/**/*.e2e.js',
  targets: [
    {
      engine: web({ viewport: { width: 1440, height: 900 } }),
      app: { url: process.env.ADMIN_E2E_URL ?? 'http://localhost:3072' },
    },
  ],
  agents: {
    default: {
      model,
      // Qwen 3.x reasons before answering unless told not to, and the
      // planner's call then outlives the step timeout.
      providerOptions: { ollama: { reasoningEffort: 'none' } },
      context: [
        'This is the LESZY.RUN admin panel for race timing, used by the operator on race day. The UI is in Polish.',
        'Runners are identified by bib number („nr”, „#12”). „Nie startuje” means the runner handed the bib back.',
        '„Sterowanie” starts and stops races, „Wyniki” / „Przegląd trasy” is the live results view.',
        'A chip tie („Remisy chipowe”) is two finishes less than 500 ms apart that a person must order.',
      ].join(' '),
    },
  },
}
