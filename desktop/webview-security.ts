import { app, session, shell, type WebContents } from 'electron';

export const WEB_TAB_PARTITION = 'persist:oneark-web';

let appWebviewHookRegistered = false;
let partitionPermissionsLocked = false;

function isAllowedWebTabUrl(raw: string): boolean {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed === 'about:blank') return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function lockWebTabPartitionPermissions(): void {
  if (partitionPermissionsLocked) return;
  partitionPermissionsLocked = true;
  try {
    const webSession = session.fromPartition(WEB_TAB_PARTITION);
    webSession.setPermissionRequestHandler((_wc, permission, callback) => {
      // Allow clipboard write / fullscreen for reading convenience; deny camera/mic/geo/notifications/devices.
      if (permission === 'fullscreen' || permission === 'clipboard-sanitized-write') {
        callback(true);
        return;
      }
      callback(false);
    });
    webSession.setPermissionCheckHandler((_wc, permission) => {
      return permission === 'fullscreen' || permission === 'clipboard-sanitized-write';
    });
  } catch {
    // Session may not be ready before app 'ready' event; retried on first window attach.
    partitionPermissionsLocked = false;
  }
}

export function forwardUrlToHostTab(host: WebContents | null | undefined, rawUrl: string): boolean {
  if (!host || host.isDestroyed()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      host.send('webview:open-url-in-tab', { url: parsed.toString() });
      return true;
    }
    if (parsed.protocol === 'mailto:') {
      void shell.openExternal(parsed.toString());
      return true;
    }
  } catch {
    // Ignore malformed URLs.
  }
  return false;
}

export function attachHostWebviewGuards(hostContents: WebContents): void {
  lockWebTabPartitionPermissions();

  hostContents.on('will-attach-webview', (event, webPreferences, params) => {
    // Never expose preload / Node / IPC bridge to external web pages.
    delete webPreferences.preload;
    delete (webPreferences as Record<string, unknown>).preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInWorker = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
    webPreferences.experimentalFeatures = false;
    webPreferences.webviewTag = false;
    webPreferences.partition = WEB_TAB_PARTITION;

    if (!isAllowedWebTabUrl(params.src ?? '')) {
      event.preventDefault();
    }
  });

  // Defense-in-depth for sandboxed oneark-preview:// iframes (e.g. JS location.href navigations).
  hostContents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) return;
    const targetUrl = details.url ?? '';
    if (targetUrl.startsWith('oneark-preview://') || targetUrl === 'about:blank' || targetUrl.startsWith('about:srcdoc')) {
      return;
    }
    details.preventDefault();
    forwardUrlToHostTab(hostContents, targetUrl);
  });

  if (!appWebviewHookRegistered) {
    appWebviewHookRegistered = true;
    app.on('web-contents-created', (_event, contents) => {
      if (contents.getType() !== 'webview') return;

      contents.setWindowOpenHandler(({ url }) => {
        forwardUrlToHostTab(contents.hostWebContents, url);
        return { action: 'deny' };
      });

      contents.on('will-navigate', (evt, navUrl) => {
        try {
          const parsed = new URL(navUrl);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return;
          }
          evt.preventDefault();
          if (parsed.protocol === 'mailto:') {
            void shell.openExternal(parsed.toString());
          }
        } catch {
          evt.preventDefault();
        }
      });
    });
  }
}
