/**
 * provider-manager.js — Modular Multi-Provider AI Client & Budget Enforcer
 *
 * Supported providers:
 *   - gemini         (Google Gemini REST API via GEMINI_API_KEY)
 *   - openai         (OpenAI Chat Completions via OPENAI_API_KEY)
 *   - anthropic      (Anthropic Messages API via ANTHROPIC_API_KEY)
 *   - groq           (Groq OpenAI-compatible API via GROQ_API_KEY)
 *   - ollama         (Local Ollama server via OLLAMA_BASE_URL)
 *   - neuro-symbolic (Zero-cost grounded deterministic legal/CV/ML analyzer — default when no LLM key configured)
 *
 * Security & Reliability:
 *   - API keys remain strictly server-side; never returned in public catalogs.
 *   - Enforces per-session maxApiCalls, maxCostUsd, maxTokensPerAgent, timeoutMs, maxRetries, and AbortSignal.
 */

import { env } from '../../config/env.js';

const PROVIDER_COST_PER_1K_TOKENS = Object.freeze({
  gemini: 0.00035,
  openai: 0.00060,
  anthropic: 0.00300,
  groq: 0.00027,
  ollama: 0.0,
  'neuro-symbolic': 0.0,
});

export class AIProviderManager {
  constructor(customEnv = env) {
    this.env = customEnv;
  }

  getSafeProviderCatalog() {
    const providers = [
      {
        id: 'neuro-symbolic',
        label: 'Grounded Neuro-Symbolic Compliance Council (Built-in)',
        type: 'deterministic_domain_engine',
        configured: true,
        defaultModel: 'lm-pc-rules-2026 + ml-hybrid-v2',
        requiresExternalKey: false,
      },
      {
        id: 'gemini',
        label: 'Google Gemini',
        type: 'external_llm',
        configured: Boolean(this.env.GEMINI_API_KEY),
        defaultModel: this.env.GEMINI_MODEL || 'gemini-2.5-flash',
        requiresExternalKey: true,
      },
      {
        id: 'openai',
        label: 'OpenAI GPT',
        type: 'external_llm',
        configured: Boolean(this.env.OPENAI_API_KEY),
        defaultModel: this.env.OPENAI_MODEL || 'gpt-4o-mini',
        requiresExternalKey: true,
      },
      {
        id: 'anthropic',
        label: 'Anthropic Claude',
        type: 'external_llm',
        configured: Boolean(this.env.ANTHROPIC_API_KEY),
        defaultModel: this.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest',
        requiresExternalKey: true,
      },
      {
        id: 'groq',
        label: 'Groq (Llama 3.3)',
        type: 'external_llm',
        configured: Boolean(this.env.GROQ_API_KEY),
        defaultModel: this.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
        requiresExternalKey: true,
      },
      {
        id: 'ollama',
        label: 'Ollama (Local LLM)',
        type: 'local_llm',
        configured: Boolean(this.env.OLLAMA_BASE_URL),
        defaultModel: this.env.OLLAMA_MODEL || 'llama3.1',
        requiresExternalKey: false,
      },
    ];

    return {
      defaultProvider: this.resolveDefaultProvider(),
      providers,
    };
  }

  resolveDefaultProvider() {
    const requested = (this.env.AI_PROVIDER || 'auto').toLowerCase();
    if (requested !== 'auto') {
      return requested;
    }
    if (this.env.GEMINI_API_KEY) return 'gemini';
    if (this.env.OPENAI_API_KEY) return 'openai';
    if (this.env.ANTHROPIC_API_KEY) return 'anthropic';
    if (this.env.GROQ_API_KEY) return 'groq';
    if (this.env.OLLAMA_BASE_URL) return 'ollama';
    return 'neuro-symbolic';
  }

  resolveAgentTarget(agentId, config = {}) {
    const override = config.agentModels?.[agentId] || {};
    const provider = (override.provider || config.defaultProvider || this.resolveDefaultProvider()).toLowerCase();
    const catalog = this.getSafeProviderCatalog().providers.find((p) => p.id === provider);
    const model = override.model || catalog?.defaultModel || 'lm-pc-rules-2026';
    return {
      provider,
      model,
      configured: Boolean(catalog?.configured),
      isExternalLlm: provider !== 'neuro-symbolic',
    };
  }

  /**
   * Executes one bounded LLM call against an external/local provider with timeout, retries,
   * cancellation support, and budget accounting.
   */
  async invokeExternalProvider({
    provider,
    model,
    systemPrompt,
    userPrompt,
    temperature = 0.2,
    maxTokens = 1400,
    timeoutMs = 20000,
    maxRetries = 1,
    signal = null,
    budgetState = null,
  }) {
    if (budgetState) {
      if (budgetState.apiCallsMade >= budgetState.maxApiCalls) {
        throw new Error(`Session API call budget exceeded (${budgetState.maxApiCalls} max calls).`);
      }
      if (budgetState.maxCostUsd > 0 && budgetState.estimatedCostUsd >= budgetState.maxCostUsd) {
        throw new Error(`Session cost budget exceeded ($${budgetState.maxCostUsd.toFixed(4)} max USD).`);
      }
    }

    let lastError = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        throw new Error('AI Council session was cancelled by user.');
      }
      try {
        if (budgetState) budgetState.apiCallsMade += 1;

        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const combinedSignal = signal
          ? AbortSignal.any([signal, timeoutSignal])
          : timeoutSignal;

        const res = await this._dispatchHttpCall({
          provider,
          model,
          systemPrompt,
          userPrompt,
          temperature,
          maxTokens,
          signal: combinedSignal,
        });

        const totalTokens = res.tokensUsed || Math.ceil((systemPrompt.length + userPrompt.length + res.text.length) / 4);
        const costRate = PROVIDER_COST_PER_1K_TOKENS[provider] ?? 0;
        const callCost = (totalTokens / 1000) * costRate;

        if (budgetState) {
          budgetState.totalTokens += totalTokens;
          budgetState.estimatedCostUsd = Number((budgetState.estimatedCostUsd + callCost).toFixed(6));
        }

        return {
          text: res.text,
          tokensUsed: totalTokens,
          estimatedCostUsd: callCost,
          provider,
          model,
        };
      } catch (err) {
        lastError = err;
        if (signal?.aborted || err.name === 'AbortError' && signal?.aborted) {
          throw new Error('AI Council session cancelled.');
        }
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
        }
      }
    }

    throw lastError || new Error(`Provider '${provider}' request failed.`);
  }

  async _dispatchHttpCall({ provider, model, systemPrompt, userPrompt, temperature, maxTokens, signal }) {
    if (provider === 'gemini') {
      const key = this.env.GEMINI_API_KEY;
      if (!key) throw new Error('GEMINI_API_KEY is not configured on the server.');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature,
            maxOutputTokens: maxTokens,
            responseMimeType: 'application/json',
          },
        }),
      });
      if (!resp.ok) {
        throw new Error(`Gemini HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
      }
      const data = await resp.json();
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const tokensUsed = data.usageMetadata?.totalTokenCount || 0;
      return { text, tokensUsed };
    }

    if (provider === 'openai' || provider === 'groq') {
      const key = provider === 'groq' ? this.env.GROQ_API_KEY : this.env.OPENAI_API_KEY;
      if (!key) throw new Error(`${provider.toUpperCase()}_API_KEY is not configured on the server.`);
      const baseUrl = provider === 'groq'
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://api.openai.com/v1/chat/completions';

      const resp = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        signal,
        body: JSON.stringify({
          model,
          temperature,
          max_tokens: maxTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        throw new Error(`${provider} HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
      }
      const data = await resp.json();
      return {
        text: data.choices?.[0]?.message?.content || '',
        tokensUsed: data.usage?.total_tokens || 0,
      };
    }

    if (provider === 'anthropic') {
      const key = this.env.ANTHROPIC_API_KEY;
      if (!key) throw new Error('ANTHROPIC_API_KEY is not configured on the server.');
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
        },
        signal,
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature,
          system: systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
        }),
      });
      if (!resp.ok) {
        throw new Error(`Anthropic HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
      }
      const data = await resp.json();
      const text = data.content?.map((c) => c.text || '').join('\n') || '';
      const tokensUsed = (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0);
      return { text, tokensUsed };
    }

    if (provider === 'ollama') {
      const base = (this.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/+$/, '');
      const resp = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          options: { temperature, num_predict: maxTokens },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        throw new Error(`Ollama HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
      }
      const data = await resp.json();
      return {
        text: data.message?.content || '',
        tokensUsed: (data.prompt_eval_count || 0) + (data.eval_count || 0),
      };
    }

    throw new Error(`Unsupported AI provider '${provider}'.`);
  }
}
