const SANDBOX_MESSAGE_TYPES = new Set([
  'FAROLINGO_RESIZE',
  'FAROLINGO_SPEAK',
  'FAROLINGO_HINT',
  'FAROLINGO_COMPLETE',
]);

/**
 * Valida o envelope de uma mensagem de um iframe com origem opaca.
 * A janela exata e o canal aleatório são exigidos; `event.origin` não é
 * substituído por uma suposição de same-origin.
 */
export function isTrustedSandboxMessage(event, { channelId, inlineWindow, fullscreenWindow } = {}) {
  if (!event || !event.source || event.origin !== 'null') return false;
  const sourceMatches =
    (inlineWindow && event.source === inlineWindow) ||
    (fullscreenWindow && event.source === fullscreenWindow);
  if (!sourceMatches) return false;
  const data = event.data;
  return Boolean(
    typeof channelId === 'string' &&
      channelId.length > 0 &&
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      data.version === 1 &&
      data.channelId === channelId &&
      SANDBOX_MESSAGE_TYPES.has(data.type),
  );
}
