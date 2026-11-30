/**
 * Gemini API client wrapper (plan sections 4–5, rules R19–R23).
 *
 * Dependency injection by design: the `@google/genai` SDK is NOT a
 * dependency of @dmad/core yet (see REQUIRED-DEPS in the P5 build
 * notes), so the real SDK call lives behind an injected
 * `generateContent` function. The default factory dynamically imports
 * the SDK and throws a clear, catchable GeminiSdkNotInstalledError
 * when it is absent. Tests inject fakes; production callers inject
 * the default factory (or pass no factory and let the client build
 * one from the environment).
 *
 * Failure contract (R21): a missing/invalid key, a missing SDK, a
 * quota/rate-limit error, or any other API error NEVER throws out of
 * generateText. It returns status "fallback_no_quota" with a null
 * text so callers fall back to deterministic summaries built from
 * real numbers. No AI output is ever faked.
 *
 * Token budget (plan section 4): at most 4,000 input tokens and 800
 * output tokens per call. Token counts are estimated at roughly 4
 * characters per token (a documented rough estimator, not a billing
 * count); prompts over budget are truncated and flagged.
 */
import type { AiStatus } from '../schemas/api';

export const MAX_INPUT_TOKENS = 4000;
export const MAX_OUTPUT_TOKENS = 800;
export const DEFAULT_MODEL = 'gemini-2.5-flash';

/** Rough token estimate: ~4 characters per token for English text. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Truncate text to a token budget, keeping a "[truncated]" marker
 * inside the budget so the model sees that input was cut.
 */
export function truncateToTokenBudget(text: string, maxTokens: number): string {
  const marker = '\n[truncated]';
  if (estimateTokens(text) <= maxTokens) {
    return text;
  }
  const budgetChars = Math.max(0, maxTokens * 4 - marker.length);
  return text.slice(0, budgetChars) + marker;
}

/** What the injected content generator receives. */
export interface GenerateContentRequest {
  model: string;
  prompt: string;
  maxOutputTokens: number;
}

/** What the injected content generator returns. */
export interface GenerateContentResponse {
  text: string;
  /** Provider-reported input tokens, when available. */
  inputTokens?: number;
  /** Provider-reported output tokens, when available. */
  outputTokens?: number;
}

/** The injectable content-generation function (real SDK or test fake). */
export type GenerateContentFn = (
  request: GenerateContentRequest,
) => Promise<GenerateContentResponse>;

/** Why a call fell back to deterministic output (R21). */
export type FallbackReason =
  | 'missing_key'
  | 'sdk_not_installed'
  | 'quota'
  | 'invalid_key'
  | 'api_error';

/** Result of one generation attempt. `text` is null on every fallback. */
export interface GeminiGenerateResult {
  status: Extract<AiStatus, 'generated' | 'fallback_no_quota'>;
  text: string | null;
  inputTokens: number;
  outputTokens: number;
  truncatedInput: boolean;
  fallbackReason?: FallbackReason;
}

/** Thrown by the default factory when @google/genai is not installed. */
export class GeminiSdkNotInstalledError extends Error {
  constructor() {
    super(
      '@google/genai is not installed. Install it (see REQUIRED-DEPS in the P5 build notes) or inject a generateContent function.',
    );
    this.name = 'GeminiSdkNotInstalledError';
  }
}

/** Minimal structural view of the @google/genai response shape. */
interface GeminiSdkResponse {
  text?: string | (() => string);
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

interface GeminiSdkModelClient {
  generateContent: (request: {
    model: string;
    contents: string;
    config?: { maxOutputTokens?: number };
  }) => Promise<GeminiSdkResponse>;
}

interface GeminiSdkModule {
  GoogleGenAI: new (options: { apiKey: string }) => {
    models: GeminiSdkModelClient;
  };
}

/** Imports a module by name. Injectable so tests can simulate absence. */
export type ModuleImporter = () => Promise<unknown>;

const defaultImporter: ModuleImporter = () => {
  // Non-literal specifier: TypeScript cannot statically resolve the
  // not-yet-installed SDK, so the import stays dynamic and untyped.
  const specifier = '@google/genai';
  return import(specifier) as Promise<unknown>;
};

/**
 * Build the default content generator from the real SDK. Throws
 * GeminiSdkNotInstalledError when the SDK cannot be imported.
 * NOTE: the exact SDK response shape (response.text, usageMetadata)
 * must be re-verified against the installed SDK version when the
 * central install lands; this factory is written from the public
 * @google/genai API surface and is never exercised without the SDK.
 */
export function createDefaultGenerateContent(
  apiKey: string,
  model: string,
  importer: ModuleImporter = defaultImporter,
): GenerateContentFn {
  return async (request) => {
    let mod: unknown;
    try {
      mod = await importer();
    } catch {
      throw new GeminiSdkNotInstalledError();
    }
    const sdk = mod as Partial<GeminiSdkModule> | null | undefined;
    if (sdk === null || sdk === undefined || typeof sdk.GoogleGenAI !== 'function') {
      throw new GeminiSdkNotInstalledError();
    }
    const ai = new sdk.GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model,
      contents: request.prompt,
      config: { maxOutputTokens: request.maxOutputTokens },
    });
    const rawText = response.text;
    const text = typeof rawText === 'function' ? rawText() : (rawText ?? '');
    return {
      text,
      inputTokens: response.usageMetadata?.promptTokenCount,
      outputTokens: response.usageMetadata?.candidatesTokenCount,
    };
  };
}

export interface GeminiClientConfig {
  /** Gemini API key. Absent/empty means every call falls back (R21). */
  apiKey?: string;
  /** Model name; defaults to gemini-2.5-flash (low cost, plan section 1). */
  model?: string;
  /** Maximum input tokens per call; defaults to 4000. */
  maxInputTokens?: number;
  /** Maximum output tokens per call; defaults to 800. */
  maxOutputTokens?: number;
  /** Injected generator (real SDK factory or test fake). */
  generateContent?: GenerateContentFn;
  /** Importer used by the default factory; injectable for tests. */
  importer?: ModuleImporter;
}

export interface GeminiClient {
  readonly model: string;
  /** True when an API key is present (says nothing about its validity). */
  readonly configured: boolean;
  generateText: (
    prompt: string,
    options?: { maxOutputTokens?: number },
  ) => Promise<GeminiGenerateResult>;
}

/** Classify a thrown error into a fallback reason (R21). */
function classifyError(error: unknown): FallbackReason {
  if (error instanceof GeminiSdkNotInstalledError) {
    return 'sdk_not_installed';
  }
  const record = error as { status?: unknown; code?: unknown } | null;
  const status =
    typeof record?.status === 'number'
      ? record.status
      : typeof record?.code === 'number'
        ? record.code
        : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (status === 429 || /429|quota|exhausted|rate.?limit/i.test(message)) {
    return 'quota';
  }
  if (
    status === 401 ||
    status === 403 ||
    /invalid.*(api.?key|key)|unauthenticated|permission.?denied|api key not valid/i.test(
      message,
    )
  ) {
    return 'invalid_key';
  }
  return 'api_error';
}

function fallbackResult(
  reason: FallbackReason,
  inputTokens: number,
  truncatedInput: boolean,
): GeminiGenerateResult {
  return {
    status: 'fallback_no_quota',
    text: null,
    inputTokens,
    outputTokens: 0,
    truncatedInput,
    fallbackReason: reason,
  };
}

/**
 * Create a Gemini client. With no key, or with any API failure, every
 * generateText call returns a fallback result instead of throwing.
 */
export function createGeminiClient(config: GeminiClientConfig): GeminiClient {
  const apiKey = config.apiKey ?? '';
  const model = config.model ?? DEFAULT_MODEL;
  const maxInputTokens = config.maxInputTokens ?? MAX_INPUT_TOKENS;
  const maxOutputTokens = config.maxOutputTokens ?? MAX_OUTPUT_TOKENS;
  const configured = apiKey !== '';
  const generateContent =
    config.generateContent ??
    (configured
      ? createDefaultGenerateContent(apiKey, model, config.importer)
      : undefined);

  return {
    model,
    configured,
    generateText: async (
      prompt: string,
      options?: { maxOutputTokens?: number },
    ): Promise<GeminiGenerateResult> => {
      if (prompt.trim() === '') {
        throw new Error('prompt must not be empty');
      }
      const inputTokens = estimateTokens(prompt);
      const truncatedInput = inputTokens > maxInputTokens;
      const effectivePrompt = truncatedInput
        ? truncateToTokenBudget(prompt, maxInputTokens)
        : prompt;
      if (!configured || generateContent === undefined) {
        return fallbackResult('missing_key', inputTokens, truncatedInput);
      }
      const requestedOutput = options?.maxOutputTokens ?? maxOutputTokens;
      try {
        const response = await generateContent({
          model,
          prompt: effectivePrompt,
          maxOutputTokens: requestedOutput,
        });
        const text = response.text ?? '';
        if (text.trim() === '') {
          return fallbackResult('api_error', inputTokens, truncatedInput);
        }
        const reportedInput =
          response.inputTokens !== undefined && Number.isFinite(response.inputTokens)
            ? response.inputTokens
            : inputTokens;
        const reportedOutput =
          response.outputTokens !== undefined && Number.isFinite(response.outputTokens)
            ? response.outputTokens
            : estimateTokens(text);
        return {
          status: 'generated',
          text,
          inputTokens: reportedInput,
          outputTokens: reportedOutput,
          truncatedInput,
        };
      } catch (error) {
        return fallbackResult(classifyError(error), inputTokens, truncatedInput);
      }
    },
  };
}

/**
 * Default client from the environment (GEMINI_API_KEY / GEMINI_MODEL).
 * No key in the environment means every call falls back deterministically;
 * no secret is ever read from code or files.
 */
export function getDefaultGeminiClient(): GeminiClient {
  return createGeminiClient({
    apiKey: process.env.GEMINI_API_KEY,
    model: process.env.GEMINI_MODEL,
  });
}
