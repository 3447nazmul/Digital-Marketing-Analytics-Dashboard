import { describe, expect, it } from 'vitest';
import {
  createDefaultGenerateContent,
  createGeminiClient,
  estimateTokens,
  GeminiSdkNotInstalledError,
  getDefaultGeminiClient,
  truncateToTokenBudget,
  type GenerateContentFn,
} from '@dmad/core';

describe('token estimation and truncation', () => {
  it('estimates roughly 4 characters per token', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcdefgh')).toBe(2);
  });

  it('leaves short prompts untouched', () => {
    expect(truncateToTokenBudget('short prompt', 4000)).toBe('short prompt');
  });

  it('truncates over-budget prompts and flags the cut', () => {
    const long = 'x'.repeat(20_000);
    const truncated = truncateToTokenBudget(long, 4000);
    expect(estimateTokens(truncated)).toBeLessThanOrEqual(4000);
    expect(truncated).toContain('[truncated]');
  });
});

describe('createGeminiClient — fallback contract (R21)', () => {
  it('falls back without calling the generator when no key is present', async () => {
    let called = 0;
    const fake: GenerateContentFn = async () => {
      called += 1;
      return { text: 'should not happen' };
    };
    const client = createGeminiClient({ generateContent: fake });
    expect(client.configured).toBe(false);
    const result = await client.generateText('hello');
    expect(result.status).toBe('fallback_no_quota');
    expect(result.text).toBeNull();
    expect(result.fallbackReason).toBe('missing_key');
    expect(called).toBe(0);
  });

  it('returns generated text and provider token counts on success', async () => {
    const fake: GenerateContentFn = async () => ({
      text: 'AI answer.',
      inputTokens: 12,
      outputTokens: 4,
    });
    const client = createGeminiClient({ apiKey: 'test-key', generateContent: fake });
    const result = await client.generateText('explain');
    expect(result.status).toBe('generated');
    expect(result.text).toBe('AI answer.');
    expect(result.inputTokens).toBe(12);
    expect(result.outputTokens).toBe(4);
    expect(result.truncatedInput).toBe(false);
  });

  it('flags truncation when the prompt exceeds the input budget', async () => {
    let seenPrompt = '';
    const fake: GenerateContentFn = async (request) => {
      seenPrompt = request.prompt;
      return { text: 'ok' };
    };
    const client = createGeminiClient({
      apiKey: 'test-key',
      maxInputTokens: 10,
      generateContent: fake,
    });
    const result = await client.generateText('y'.repeat(100));
    expect(result.status).toBe('generated');
    expect(result.truncatedInput).toBe(true);
    expect(seenPrompt).toContain('[truncated]');
  });

  it('maps a 429 error to fallback_no_quota without throwing', async () => {
    const quotaError = Object.assign(new Error('quota exhausted'), { status: 429 });
    const fake: GenerateContentFn = async () => {
      throw quotaError;
    };
    const client = createGeminiClient({ apiKey: 'test-key', generateContent: fake });
    const result = await client.generateText('explain');
    expect(result.status).toBe('fallback_no_quota');
    expect(result.text).toBeNull();
    expect(result.fallbackReason).toBe('quota');
  });

  it('maps a 401 error to the invalid_key reason', async () => {
    const authError = Object.assign(new Error('API key not valid'), { status: 401 });
    const fake: GenerateContentFn = async () => {
      throw authError;
    };
    const client = createGeminiClient({ apiKey: 'bad-key', generateContent: fake });
    const result = await client.generateText('explain');
    expect(result.status).toBe('fallback_no_quota');
    expect(result.fallbackReason).toBe('invalid_key');
  });

  it('maps an unexpected error to api_error, never throws', async () => {
    const fake: GenerateContentFn = async () => {
      throw new Error('socket hangup');
    };
    const client = createGeminiClient({ apiKey: 'test-key', generateContent: fake });
    const result = await client.generateText('explain');
    expect(result.status).toBe('fallback_no_quota');
    expect(result.fallbackReason).toBe('api_error');
  });

  it('treats an empty model reply as an api_error fallback', async () => {
    const fake: GenerateContentFn = async () => ({ text: '   ' });
    const client = createGeminiClient({ apiKey: 'test-key', generateContent: fake });
    const result = await client.generateText('explain');
    expect(result.status).toBe('fallback_no_quota');
    expect(result.fallbackReason).toBe('api_error');
  });

  it('rejects an empty prompt as a programmer error', async () => {
    const client = createGeminiClient({ apiKey: 'test-key', generateContent: async () => ({ text: 'x' }) });
    await expect(client.generateText('  ')).rejects.toThrow('prompt must not be empty');
  });
});

describe('default SDK factory — dependency injection', () => {
  it('throws a catchable SDK-not-installed error when the import fails', async () => {
    const failingImporter = async (): Promise<unknown> => {
      throw new Error('Cannot find module');
    };
    const fn = createDefaultGenerateContent('key', 'gemini-2.5-flash', failingImporter);
    await expect(
      fn({ model: 'gemini-2.5-flash', prompt: 'hi', maxOutputTokens: 800 }),
    ).rejects.toBeInstanceOf(GeminiSdkNotInstalledError);
  });

  it('uses the SDK module shape when the import succeeds', async () => {
    const fakeModule = {
      GoogleGenAI: class {
        models = {
          generateContent: async () => ({
            text: 'hello',
            usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 },
          }),
        };
      },
    };
    const fn = createDefaultGenerateContent(
      'key',
      'gemini-2.5-flash',
      async () => fakeModule,
    );
    const response = await fn({ model: 'gemini-2.5-flash', prompt: 'hi', maxOutputTokens: 800 });
    expect(response.text).toBe('hello');
    expect(response.inputTokens).toBe(7);
    expect(response.outputTokens).toBe(3);
  });

  it('falls back with sdk_not_installed when the SDK is absent at runtime', async () => {
    const failingImporter = async (): Promise<unknown> => {
      throw new Error('Cannot find module');
    };
    const client = createGeminiClient({
      apiKey: 'test-key',
      importer: failingImporter,
    });
    const result = await client.generateText('explain');
    expect(result.status).toBe('fallback_no_quota');
    expect(result.fallbackReason).toBe('sdk_not_installed');
  });
});

describe('environment default client', () => {
  it('is unconfigured when no key is in the environment', () => {
    const previous = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      expect(getDefaultGeminiClient().configured).toBe(false);
    } finally {
      if (previous !== undefined) {
        process.env.GEMINI_API_KEY = previous;
      }
    }
  });
});
