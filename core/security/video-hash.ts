/** Shared one-entry cache for community requests for the same video. */
let lastHash: { readonly id: string; readonly prefix: Promise<string> } | undefined;

export function videoHashPrefix(id: string): Promise<string> {
  if (lastHash?.id === id) return lastHash.prefix;
  const prefix = globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(id))
    .then((digest) => Array.from(new Uint8Array(digest, 0, 2), (b) => b.toString(16).padStart(2, '0')).join(''))
    .catch((error: unknown) => {
      if (lastHash?.prefix === prefix) lastHash = undefined;
      throw error;
    });
  lastHash = { id, prefix };
  return prefix;
}
