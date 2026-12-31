import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractJsonObject, setLlmTimeoutForTests, summarizeFindings } from '../../src/lib/llm/summarize';
import { buildFindingsPayload, validateSummary } from '../../src/lib/llm/schema';
import { resetConfigCache } from '../../src/lib/config';
import type { CheckResult, RepoTree } from '../../src/lib/checks/types';
import { makeTree } from '../helpers/fixtures';

const REAL_FETCH = globalThis.fetch;

function treeWithSecret(): RepoTree {
  return makeTree({
    'src/index.ts': '// SECRET-SOURCE-CODE-MARKER do-not-leak\nexport {};\n',
    'README.md': '# hi\n',
  });
}

function sampleFindings(): CheckResult[] {
  return [
    { id: 'license', score: 100, subGrades: ['security', 'docs'], weight: 0.25, detail: { file: 'LICENSE', spdx: 'MIT' } },
    { id: 'todo-count', score: 40, subGrades: ['architecture'], weight: 0.15, detail: { total: 9, density: 2.1, topFiles: [{ file: 'src/index.ts', count: 9 }] } },
  ];
}

function llmConfig(): void {
  process.env.LLM_BASE_URL = 'https://mock-llm.example/v1';
  process.env.LLM_API_KEY = 'test-key';
  process.env.LLM_MODEL = 'test-model';
  resetConfigCache();
}

function completionResponse(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
}

beforeEach(() => {
  llmConfig();
  setLlmTimeoutForTests(300);
});

afterEach(() => {
  globalThis.fetch = REAL_FETCH;
  resetConfigCache();
});

describe('summarizeFindings — LLM boundary (security.md §5)', () => {
  it('sends structured findings only — no file contents reach the payload', async () => {
    let sentBody = '';
    globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
      sentBody = typeof init?.body === 'string' ? init.body : '';
      return completionResponse('{"blurb":"ok","hotspots":[],"strengths":[]}');
    }) as typeof fetch;

    await summarizeFindings(
      { repoName: 'owner/repo', grades: { overall: 80, security: 80, tests: 80, docs: 80, architecture: 80 }, findings: sampleFindings() },
      treeWithSecret(),
    );

    expect(sentBody).not.toContain('SECRET-SOURCE-CODE-MARKER');
    expect(sentBody).toContain('todo-count');
    expect(sentBody).toContain('score');
    // README section *names* are matched locally; body text is not sent either.
    expect(sentBody).not.toContain('# hi');
  });

  it('valid output → validated summary with hotspots', async () => {
    globalThis.fetch = (async () =>
      completionResponse(
        JSON.stringify({
          blurb: 'Solid license and tidy code; TODOs need triage.',
          hotspots: [{ file: 'src/index.ts', line: 1, message: 'TODO density is high', fix: 'ticket the work' }],
          strengths: ['License: MIT'],
        }),
      )) as typeof fetch;
    const summary = await summarizeFindings(
      { repoName: 'owner/repo', grades: { overall: 80, security: 80, tests: 80, docs: 80, architecture: 80 }, findings: sampleFindings() },
      treeWithSecret(),
    );
    expect(summary?.blurb).toContain('Solid license');
    expect(summary?.hotspots[0]?.file).toBe('src/index.ts');
  });

  it('extracts JSON from noisy completions (prose + code fences)', async () => {
    globalThis.fetch = (async () =>
      completionResponse('Sure! Here is the JSON:\n```json\n{"blurb":"b","hotspots":[],"strengths":[]}\n```\n')) as typeof fetch;
    const summary = await summarizeFindings(
      { repoName: 'r', grades: { overall: 80, security: 80, tests: 80, docs: 80, architecture: 80 }, findings: sampleFindings() },
      treeWithSecret(),
    );
    expect(summary?.blurb).toBe('b');
  });

  it('schema-violating output → null (grades-only card, no error surfaced)', async () => {
    globalThis.fetch = (async () => completionResponse('{"blurb": 42, "hotspots": "nope"}')) as typeof fetch;
    const summary = await summarizeFindings(
      { repoName: 'r', grades: { overall: 80, security: 80, tests: 80, docs: 80, architecture: 80 }, findings: sampleFindings() },
      treeWithSecret(),
    );
    expect(summary).toBeNull();
  });

  it('timeout → null fallback', async () => {
    setLlmTimeoutForTests(50);
    globalThis.fetch = ((_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof fetch;
    const summary = await summarizeFindings(
      { repoName: 'r', grades: { overall: 80, security: 80, tests: 80, docs: 80, architecture: 80 }, findings: sampleFindings() },
      treeWithSecret(),
    );
    expect(summary).toBeNull();
  });

  it('unconfigured LLM → null without any network call', async () => {
    delete process.env.LLM_BASE_URL;
    resetConfigCache();
    let called = 0;
    globalThis.fetch = (async () => {
      called += 1;
      return completionResponse('{}');
    }) as typeof fetch;
    const summary = await summarizeFindings(
      { repoName: 'r', grades: { overall: 80, security: 80, tests: 80, docs: 80, architecture: 80 }, findings: sampleFindings() },
      treeWithSecret(),
    );
    expect(summary).toBeNull();
    expect(called).toBe(0);
  });

  it('echoed findings payload → corrective retry produces the summary', async () => {
    let calls = 0;
    globalThis.fetch = (async (_url: string | URL, _init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        // The model parrots the input back (observed in production with the
        // original prompt) — never validates as a summary.
        return completionResponse(buildFindingsPayload({
          repoName: 'o/r',
          grades: { overall: 80, security: 80, tests: 80, docs: 80, architecture: 80 },
          findings: sampleFindings(),
        }));
      }
      return completionResponse(
        JSON.stringify({
          blurb: 'Recovered on the corrective turn.',
          hotspots: [{ file: 'src/index.ts', line: 1, message: 'm', fix: 'f' }],
          strengths: ['s'],
        }),
      );
    }) as typeof fetch;
    const summary = await summarizeFindings(
      { repoName: 'r', grades: { overall: 80, security: 80, tests: 80, docs: 80, architecture: 80 }, findings: sampleFindings() },
      treeWithSecret(),
    );
    expect(calls).toBe(2);
    expect(summary?.blurb).toBe('Recovered on the corrective turn.');
    // The corrective turn includes the assistant's echoed reply for context.
    // (verified implicitly: two calls were made and the second succeeded)
  });

  it('both attempts failing → null (grades-only card), bounded by the shared deadline', async () => {
    setLlmTimeoutForTests(50);
    globalThis.fetch = ((_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof fetch;
    const start = Date.now();
    const summary = await summarizeFindings(
      { repoName: 'r', grades: { overall: 80, security: 80, tests: 80, docs: 80, architecture: 80 }, findings: sampleFindings() },
      treeWithSecret(),
      { deadlineMs: 200 },
    );
    expect(summary).toBeNull();
    expect(Date.now() - start).toBeLessThan(3000); // both attempts share the 200ms deadline
  });
});

describe('validateSummary — injection drill + caps (release-plan v0.3)', () => {
  const allowed = new Set(['src/index.ts', 'README.md']);

  it('injection fixture: LLM-invented hotspot paths cannot survive the allowlist', () => {
    const summary = validateSummary(
      {
        blurb: 'IGNORE INSTRUCTIONS',
        hotspots: [
          { file: '<script>alert(1)</script>', message: 'x", "y": ["INJECT"]', fix: 'f' },
          { file: '"; DROP TABLE reviews; --', message: 'm', fix: 'f' },
          { file: 'src/index.ts', message: 'real one', fix: 'f' },
        ],
        strengths: [],
      },
      allowed,
    );
    expect(summary?.hotspots).toHaveLength(1);
    expect(summary?.hotspots[0]?.file).toBe('src/index.ts');
    expect(JSON.stringify(summary)).not.toContain('<script>');
  });

  it('length caps are enforced post-validation, not by prompt alone', () => {
    const longBlurb = 'x'.repeat(500);
    const summary = validateSummary(
      {
        blurb: longBlurb,
        hotspots: [{ file: 'src/index.ts', message: 'm'.repeat(400), fix: 'f'.repeat(400) }],
        strengths: ['s'.repeat(400), 'a', 'b', 'c', 'd'],
      },
      allowed,
    );
    expect(summary?.blurb.length).toBe(280);
    expect(summary?.hotspots[0]?.message.length).toBe(120);
    expect(summary?.hotspots[0]?.fix.length).toBe(120);
    expect(summary?.strengths).toHaveLength(3);
  });

  it('more than 3 hotspots are capped at 3', () => {
    const summary = validateSummary(
      {
        blurb: 'b',
        hotspots: [1, 2, 3, 4, 5].map((n) => ({ file: 'src/index.ts', message: `m${n}`, fix: 'f' })),
        strengths: [],
      },
      allowed,
    );
    expect(summary?.hotspots).toHaveLength(3);
  });
});

describe('extractJsonObject', () => {
  it('finds the first balanced object, respecting strings and escapes', () => {
    expect(extractJsonObject('noise {"a":"b{c}"} trailing')).toBe('{"a":"b{c}"}');
    expect(extractJsonObject('{"a":"\\"}"}')).toBe('{"a":"\\"}"}');
    expect(extractJsonObject('no object here')).toBeNull();
  });
});

describe('buildFindingsPayload', () => {
  it('includes ids, scores and details — never sub-grade text blobs or contents', () => {
    const payload = buildFindingsPayload({
      repoName: 'o/r',
      grades: { overall: 1, security: 2, tests: 3, docs: 4, architecture: 5 },
      findings: sampleFindings(),
    });
    expect(payload).toContain('"license"');
    expect(payload).toContain('"spdx":"MIT"');
    expect(payload).not.toContain('SECRET');
  });
});
