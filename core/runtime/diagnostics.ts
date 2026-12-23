/**
 * Local diagnostic lines for ADB. Each line goes to the native bridge, which writes it to logcat
 * under the `VireoPlay` tag, so `adb logcat -s VireoPlay` shows what the page side did: how the
 * bundle arrived, what the resize workaround found, playback sessions, frame-rate requests and
 * module errors. Lines carry no URLs, ids or account data; text is redacted and bounded, and
 * each document writes a bounded number of lines.
 */
import { redactSensitiveText } from '../security/bridge-guard.js';

export type DiagnosticValue = string | number | boolean | null | undefined;
export type DiagnosticLog = (event: string, fields?: Readonly<Record<string, DiagnosticValue>>) => void;

/** Same bound as the native side, which refuses longer lines. */
export const MAX_DIAGNOSTIC_CHARS = 300;
/** Lines one document may write; the last one says the limit was reached. */
export const MAX_DIAGNOSTIC_LINES = 200;

function formatValue(value: Exclude<DiagnosticValue, undefined>): string {
  const text = String(value);
  return /^[\w.:/+-]*$/.test(text) && text !== '' ? text : JSON.stringify(text);
}

export function formatDiagnostic(event: string, fields?: Readonly<Record<string, DiagnosticValue>>): string {
  const parts = [event];
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (value !== undefined) parts.push(`${key}=${formatValue(value)}`);
  }
  // eslint-disable-next-line no-control-regex
  const line = redactSensitiveText(parts.join(' ')).replace(/[\u0000-\u001f\u007f]/g, ' ');
  return line.length > MAX_DIAGNOSTIC_CHARS ? `${line.slice(0, MAX_DIAGNOSTIC_CHARS - 1)}…` : line;
}

/** A log that writes through `write`, or does nothing when the native side has no log method. */
export function createDiagnosticLog(
  write: ((line: string) => unknown) | undefined,
  maxLines = MAX_DIAGNOSTIC_LINES,
): DiagnosticLog {
  if (typeof write !== 'function') return () => {};
  let written = 0;
  return (event, fields) => {
    if (written >= maxLines) return;
    written += 1;
    try {
      write(written === maxLines ? 'diagnostics.limit-reached' : formatDiagnostic(event, fields));
    } catch {
      // Diagnostics never affect the page.
    }
  };
}
