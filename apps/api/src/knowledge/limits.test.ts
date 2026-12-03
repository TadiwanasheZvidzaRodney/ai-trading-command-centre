import { EventEmitter } from 'node:events';
import type * as FsPromises from 'node:fs/promises';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ missingResourceTool: false, missingSandbox: false, spawn: vi.fn() }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    access: async (file: Parameters<typeof actual.access>[0], mode?: number) => {
      if (file === '/usr/bin/prlimit' && mocks.missingResourceTool) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      if (file === '/usr/bin/bwrap') {
        if (mocks.missingSandbox) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return;
      }
      if (file === '/usr/bin/prlimit') return;
      return actual.access(file, mode);
    },
  };
});
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));

import { KnowledgeCore } from './core.js';

let root: string;
let tool: string;
const userId = 'a'.repeat(32);
const fixture = { label: 'synthetic.pdf', type: 'application/pdf' as const, bytes: Buffer.from('%PDF-1.4\nsynthetic\n%%EOF\n') };

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'knowledge-limits-test-'));
  tool = path.join(root, 'synthetic-tool');
  await writeFile(tool, 'synthetic', { mode: 0o700 });
  mocks.spawn.mockReset();
  mocks.missingResourceTool = false;
  mocks.missingSandbox = false;
});

afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('extractor fail-closed resource wiring', () => {
  it('refuses extraction without prlimit, without spawning or persisting a submission', async () => {
    mocks.missingResourceTool = true;
    const core = (await KnowledgeCore.open(root, { pdfTool: tool })).forUser(userId);
    await expect(core.submit(true, [fixture])).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_UNAVAILABLE' });
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(await readdir(path.join(root, `user-${userId}`))).toEqual([]);
  });

  it('refuses extraction without the sandbox and never runs a fallback', async () => {
    mocks.missingSandbox = true;
    const core = (await KnowledgeCore.open(root, { pdfTool: tool })).forUser(userId);
    await expect(core.submit(true, [fixture])).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('starts the sandbox through prlimit with hard address-space and core-dump limits', async () => {
    mocks.spawn.mockImplementation(() => {
      const child = new EventEmitter() as EventEmitter & {
        stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; stdio: PassThrough[]; kill: () => void;
      };
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      const info = new PassThrough();
      child.stdio = [child.stdin, child.stdout, child.stderr, info];
      child.kill = () => {};
      setImmediate(() => {
        info.write('{"child-pid":1}');
        child.stdout.write('synthetic extraction');
        setImmediate(() => child.emit('close', 0));
      });
      return child;
    });
    const core = (await KnowledgeCore.open(root, { pdfTool: tool })).forUser(userId);
    const result = await core.submit(true, [fixture]);
    expect(result.files[0]?.draft).toBe('synthetic extraction');
    const [executable, args, options] = mocks.spawn.mock.calls[0] ?? [];
    expect(executable).toBe('/usr/bin/prlimit');
    expect(args.slice(0, 4)).toEqual(['--as=536870912:536870912', '--core=0', '--', '/usr/bin/bwrap']);
    expect(args).toContain('--unshare-all');
    expect(options.shell).toBe(false);
  });
});
