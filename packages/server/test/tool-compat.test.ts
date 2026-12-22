import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectInMemory } from './helpers/connect.js';

// Stage 13.5: tool compatibility. The snapshot in contract.test.ts fails on ANY change, but
// `vitest -u` accepts a breaking one without a word. This test compares today's tools with a
// committed baseline and fails only on a change that can break a caller (docs/tool-versioning.md):
//   a tool removed, an argument removed, an argument's type changed, a new required argument,
//   or an allowed value removed. Adding a tool or an optional argument passes.
// `vitest -u` does not touch the baseline. It changes only when someone regenerates it on purpose:
//   UPDATE_TOOL_BASELINE=1 pnpm test -- tool-compat
const BASELINE_PATH = fileURLToPath(new URL('./tool-baseline.json', import.meta.url));

type Schema = { type?: unknown; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[] };
type Tool = { name: string; inputSchema: Schema };

// Every way `now` can break a caller that was written against `old`. Empty means compatible.
function breakingChanges(baseline: Tool[], now: Tool[]): string[] {
  const problems: string[] = [];
  const current = new Map(now.map((t) => [t.name, t]));
  for (const old of baseline) {
    const tool = current.get(old.name);
    if (!tool) {
      problems.push(`${old.name}: tool removed`);
      continue;
    }
    const oldProps = old.inputSchema.properties ?? {};
    const newProps = tool.inputSchema.properties ?? {};
    for (const [arg, oldArg] of Object.entries(oldProps)) {
      const newArg = newProps[arg];
      if (!newArg) {
        problems.push(`${old.name}.${arg}: argument removed`);
        continue;
      }
      if (JSON.stringify(oldArg.type) !== JSON.stringify(newArg.type)) {
        problems.push(`${old.name}.${arg}: type changed from ${JSON.stringify(oldArg.type)} to ${JSON.stringify(newArg.type)}`);
      }
      for (const value of oldArg.enum ?? []) {
        if (newArg.enum && !newArg.enum.includes(value)) problems.push(`${old.name}.${arg}: value ${JSON.stringify(value)} no longer allowed`);
      }
    }
    const wasRequired = new Set(old.inputSchema.required ?? []);
    for (const arg of tool.inputSchema.required ?? []) {
      if (!wasRequired.has(arg)) problems.push(`${old.name}.${arg}: now required`);
    }
  }
  return problems;
}

describe('tool compatibility', () => {
  let h: Awaited<ReturnType<typeof connectInMemory>>;
  let tools: Tool[];
  beforeAll(async () => {
    h = await connectInMemory();
    tools = (await h.client.listTools()).tools.map(({ name, inputSchema }) => ({ name, inputSchema: inputSchema as Schema }));
  });
  afterAll(async () => {
    await h.close();
  });

  it('keeps every promise in the baseline', () => {
    if (process.env.UPDATE_TOOL_BASELINE === '1') {
      const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name));
      writeFileSync(BASELINE_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
    }
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Tool[];
    expect(breakingChanges(baseline, tools)).toEqual([]);
  });

  // The rules themselves: one changed copy of a tool per rule, plus the changes that must pass.
  describe('the rules', () => {
    const base: Tool[] = [
      {
        name: 'add',
        inputSchema: { type: 'object', properties: { a: { type: 'number' }, mode: { type: 'string', enum: ['x', 'y'] } }, required: ['a'] }
      }
    ];
    const withSchema = (inputSchema: Schema): Tool[] => [{ name: 'add', inputSchema }];

    it('allows a new tool and a new optional argument', () => {
      const next: Tool[] = [
        ...withSchema({ type: 'object', properties: { a: { type: 'number' }, mode: { type: 'string', enum: ['x', 'y', 'z'] }, extra: { type: 'string' } }, required: ['a'] }),
        { name: 'brand_new', inputSchema: { type: 'object', properties: {}, required: [] } }
      ];
      expect(breakingChanges(base, next)).toEqual([]);
    });

    it('rejects a removed tool', () => {
      expect(breakingChanges(base, [])).toEqual(['add: tool removed']);
    });

    it('rejects a removed argument', () => {
      expect(breakingChanges(base, withSchema({ type: 'object', properties: { a: { type: 'number' } }, required: ['a'] }))).toEqual(['add.mode: argument removed']);
    });

    it('rejects a changed type', () => {
      const next = withSchema({ type: 'object', properties: { a: { type: 'string' }, mode: { type: 'string', enum: ['x', 'y'] } }, required: ['a'] });
      expect(breakingChanges(base, next)).toEqual(['add.a: type changed from "number" to "string"']);
    });

    it('rejects an argument that became required', () => {
      const next = withSchema({ type: 'object', properties: { a: { type: 'number' }, mode: { type: 'string', enum: ['x', 'y'] } }, required: ['a', 'mode'] });
      expect(breakingChanges(base, next)).toEqual(['add.mode: now required']);
    });

    it('rejects an allowed value that was removed', () => {
      const next = withSchema({ type: 'object', properties: { a: { type: 'number' }, mode: { type: 'string', enum: ['x'] } }, required: ['a'] });
      expect(breakingChanges(base, next)).toEqual(['add.mode: value "y" no longer allowed']);
    });
  });
});
