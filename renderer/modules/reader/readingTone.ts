import { ref } from 'vue';
import type { ReaderSkinPack } from '../../../contracts';

export const tones = ['pine', 'mist', 'ink'] as const;
export type BuiltinTone = (typeof tones)[number];
export type ReadingToneValue = BuiltinTone | `custom:${string}`;

const KEY = 'oneark.reader.tone';
const STYLE_EL_ID = 'oneark-custom-reader-skin';

function restore(): ReadingToneValue {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'sand') return 'pine';
    if (saved && saved.startsWith('custom:') && saved.length > 7) {
      return saved as ReadingToneValue;
    }
    return tones.find((tone) => tone === saved) ?? tones[0];
  } catch {
    return tones[0];
  }
}

export const readingTone = ref<ReadingToneValue>(restore());
export const customSkins = ref<ReaderSkinPack[]>([]);

function syncInjectedSkinStyle(): void {
  if (typeof document === 'undefined') return;
  const val = readingTone.value;
  let styleEl = document.getElementById(STYLE_EL_ID) as HTMLStyleElement | null;
  if (!val.startsWith('custom:')) {
    if (styleEl) styleEl.textContent = '';
    return;
  }
  const skinId = val.slice('custom:'.length);
  const found = customSkins.value.find((s) => s.id === skinId && s.valid);
  if (!found) {
    if (styleEl) styleEl.textContent = '';
    // Only fall back once skins have actually been fetched from desktop
    if (customSkins.value.length > 0) {
      setReadingTone('pine');
    }
    return;
  }
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_EL_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = found.cssText;
}

export function setReadingTone(tone: ReadingToneValue): void {
  readingTone.value = tone;
  try {
    localStorage.setItem(KEY, tone);
  } catch {
    // In-memory choice still works when storage is unavailable.
  }
  syncInjectedSkinStyle();
}

let skinsLoadedOnce = false;
export async function loadReaderSkins(force = false): Promise<ReaderSkinPack[]> {
  if (!window.oneark?.reader) return customSkins.value;
  if (skinsLoadedOnce && !force) return customSkins.value;
  const res = await window.oneark.reader.listSkins();
  if (res.isSuccess && res.data) {
    skinsLoadedOnce = true;
    customSkins.value = res.data;
    if (readingTone.value.startsWith('custom:')) {
      const skinId = readingTone.value.slice('custom:'.length);
      if (!res.data.some((s) => s.id === skinId && s.valid)) {
        setReadingTone('pine');
      } else {
        syncInjectedSkinStyle();
      }
    }
  }
  return customSkins.value;
}

export async function importCustomReaderSkin(): Promise<{ ok: boolean; message?: string }> {
  if (!window.oneark?.reader) return { ok: false };
  const res = await window.oneark.reader.importSkin();
  if (!res.isSuccess || !res.data) {
    return { ok: false, message: res.errorMsg || '导入皮肤失败' };
  }
  customSkins.value = res.data.skins;
  if (res.data.canceled || !res.data.skin) return { ok: true };
  setReadingTone(`custom:${res.data.skin.id}`);
  return { ok: true, message: res.data.skin.name };
}

export async function deleteCustomReaderSkin(skinId: string): Promise<void> {
  if (!window.oneark?.reader) return;
  const res = await window.oneark.reader.deleteSkin(skinId);
  if (res.isSuccess && res.data) {
    customSkins.value = res.data;
    if (readingTone.value === `custom:${skinId}`) {
      setReadingTone('pine');
    }
  }
}

export async function openReaderSkinsFolder(): Promise<void> {
  if (!window.oneark?.reader) return;
  await window.oneark.reader.openSkinsDir();
}
