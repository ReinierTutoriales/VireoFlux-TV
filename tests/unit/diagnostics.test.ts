import { describe, expect, it } from 'vitest';
import {
  createDiagnosticLog,
  formatDiagnostic,
  MAX_DIAGNOSTIC_CHARS,
} from '../../core/runtime/diagnostics.js';

describe('diagnostic log', () => {
  it('writes one event per line with its fields, quoting values that need it', () => {
    expect(formatDiagnostic('runtime.start', { injection: 'late', ready: true, count: 3, skipped: undefined, note: 'two words' }))
      .toBe('runtime.start injection=late ready=true count=3 note="two words"');
  });

  it('redacts credentials, removes line breaks and bounds the length', () => {
    const line = formatDiagnostic('module.error', { message: 'failed\nAuthorization: Bearer abc.def.ghi SAPISID=secret' });
    expect(line).not.toContain('\n');
    expect(line).not.toContain('secret');
    expect(line).not.toContain('abc.def.ghi');
    expect(formatDiagnostic('x', { message: 'a'.repeat(1000) })).toHaveLength(MAX_DIAGNOSTIC_CHARS);
  });

  it('stops after its line budget and says so once', () => {
    const lines: string[] = [];
    const log = createDiagnosticLog((line) => lines.push(line), 3);
    for (let i = 0; i < 10; i += 1) log('event', { i });
    expect(lines).toEqual(['event i=0', 'event i=1', 'diagnostics.limit-reached']);
  });

  it('does nothing without a native log method, and a failing writer never throws', () => {
    expect(() => createDiagnosticLog(undefined)('event')).not.toThrow();
    const log = createDiagnosticLog(() => {
      throw new Error('bridge gone');
    });
    expect(() => log('event')).not.toThrow();
  });
});
