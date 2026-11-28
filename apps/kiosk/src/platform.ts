import { invoke } from '@tauri-apps/api/core';
import { log } from './logger';

let cached: boolean | null = null;

/** True when running as the Android tablet build (UI only, no printing/sound). */
export async function isMobile(): Promise<boolean> {
  if (cached !== null) return cached;
  try {
    cached = (await invoke<string>('get_platform')) === 'mobile';
  } catch (err) {
    log.warn('get_platform failed, assuming desktop: ' + err);
    cached = false;
  }
  return cached;
}
