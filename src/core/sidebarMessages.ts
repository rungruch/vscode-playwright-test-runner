const quickSettings = ['companion.headed', 'companion.workers', 'companion.openTraceOnFailure',
  'updateSnapshots', 'updateSourceMethod', 'flakeLab.workers'] as const;
export type QuickSetting = typeof quickSettings[number];
export type SidebarMessage = { type: 'ready' }
  | { type: 'config'; targetId: string }
  | { type: 'search'; query: string }
  | { type: 'workspace'; uri: string }
  | { type: 'setting'; key: QuickSetting; value: string | number | boolean }
  | { type: 'action'; action: 'refresh' | 'install' | 'diagnostics' | 'settings' };

/** Treat all webview input as untrusted, including messages sent by scripts. */
export function sidebarMessage(value: unknown): SidebarMessage | undefined {
  if (!value || typeof value !== 'object') { return undefined; }
  const message = value as Record<string, unknown>;
  if (message.type === 'ready') { return { type: 'ready' }; }
  if (message.type === 'config' && typeof message.targetId === 'string') { return { type: 'config', targetId: message.targetId }; }
  if (message.type === 'search' && typeof message.query === 'string' && message.query.length <= 4096) { return { type: 'search', query: message.query }; }
  if (message.type === 'workspace' && typeof message.uri === 'string') { return { type: 'workspace', uri: message.uri }; }
  if (message.type === 'setting' && quickSettings.includes(message.key as QuickSetting)
    && ['string', 'number', 'boolean'].includes(typeof message.value)) {
    return { type: 'setting', key: message.key as QuickSetting, value: message.value as string | number | boolean };
  }
  if (message.type === 'action' && ['refresh', 'install', 'diagnostics', 'settings'].includes(message.action as string)) {
    return { type: 'action', action: message.action as 'refresh' | 'install' | 'diagnostics' | 'settings' };
  }
  return undefined;
}
