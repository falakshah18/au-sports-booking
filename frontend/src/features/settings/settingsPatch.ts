import type { Settings, SettingsPatch } from '@/lib/api/types';

/** Only the keys whose edited value differs from what the server has (`PATCH /admin/settings`). */
export function changedSettings(server: Settings, edits: SettingsPatch): SettingsPatch {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(edits) as Array<keyof SettingsPatch>) {
    const value: unknown = edits[key];
    // An invalid number box is `NaN`: it is not what the server has, even when the server has
    // `null` (JSON would make both "null" and hide the error behind a disabled Save that vanished).
    if (Number.isNaN(value) || JSON.stringify(value) !== JSON.stringify(server[key])) {
      patch[key] = edits[key];
    }
  }
  return patch;
}

/**
 * The edits still to save once a save of `sent` came back as `saved` (review of #354, 23 Dec 2026):
 * a rule changed while the save was on its way is kept, a rule that still holds what was sent (or
 * already holds the saved value) is done. A renewal box that is not a valid number (`NaN`) is
 * always kept.
 */
export function editsLeftAfterSave(
  edits: SettingsPatch,
  sent: SettingsPatch,
  saved: Settings,
): SettingsPatch {
  const left: Record<string, unknown> = {};
  for (const key of Object.keys(edits) as Array<keyof SettingsPatch>) {
    const value: unknown = edits[key];
    const kept =
      Number.isNaN(value) ||
      ((!(key in sent) || JSON.stringify(value) !== JSON.stringify(sent[key])) &&
        JSON.stringify(value) !== JSON.stringify(saved[key]));
    if (kept) left[key] = value;
  }
  return left;
}
