import type { Settings, SettingsPatch } from '@/lib/api/types';

/** Only the keys whose edited value differs from what the server has (`PATCH /admin/settings`). */
export function changedSettings(server: Settings, edits: SettingsPatch): SettingsPatch {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(edits) as Array<keyof SettingsPatch>) {
    if (JSON.stringify(edits[key]) !== JSON.stringify(server[key])) patch[key] = edits[key];
  }
  return patch;
}
