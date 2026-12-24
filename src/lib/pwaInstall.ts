interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface PWAInstallState {
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
}

type Listener = (state: PWAInstallState) => void;

let initialized = false;
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let isInstalled = false;
let isIOS = false;
const listeners = new Set<Listener>();

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function emit(): void {
  const snapshot = getPWAInstallState();
  listeners.forEach((listener) => listener(snapshot));
}

/** Captures beforeinstallprompt early so the Settings install button works reliably on any visit order. */
export function initPWAInstallListener(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  isInstalled = detectStandalone();
  const ua = window.navigator.userAgent.toLowerCase();
  isIOS = /iphone|ipad|ipod/.test(ua);

  const displayQuery = window.matchMedia('(display-mode: standalone)');
  const onDisplayChange = (event: MediaQueryListEvent) => {
    if (event.matches) {
      isInstalled = true;
      deferredPrompt = null;
      emit();
    }
  };
  if (typeof displayQuery.addEventListener === 'function') {
    displayQuery.addEventListener('change', onDisplayChange);
  }

  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    emit();
  });

  window.addEventListener('appinstalled', () => {
    isInstalled = true;
    deferredPrompt = null;
    emit();
  });
}

export function getPWAInstallState(): PWAInstallState {
  return {
    isInstallable: !isInstalled && Boolean(deferredPrompt),
    isInstalled,
    isIOS: !isInstalled && isIOS,
  };
}

export function subscribePWAInstall(listener: Listener): () => void {
  initPWAInstallListener();
  listeners.add(listener);
  listener(getPWAInstallState());
  return () => {
    listeners.delete(listener);
  };
}

export async function triggerPWAInstall(): Promise<boolean> {
  if (!deferredPrompt) return false;
  const promptEvent = deferredPrompt;
  deferredPrompt = null;
  await promptEvent.prompt();
  const { outcome } = await promptEvent.userChoice;
  if (outcome === 'accepted') {
    isInstalled = true;
    emit();
    return true;
  }
  emit();
  return false;
}
