/**
 * Shared base64 → UTF-8 string decoder.
 *
 * Extracted from the identical copies that lived in
 * `agent/tools/exec.tool.ts`, `agent/tools/processes.tool.ts`, and
 * `components/agent/ProcessesPopover.tsx` (see #449).
 */
export function decodeBase64ToString(b64: string): string {
  try {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  } catch {
    return ''
  }
}
