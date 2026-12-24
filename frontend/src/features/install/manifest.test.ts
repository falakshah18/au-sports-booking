import { describe, expect, it } from 'vitest';
import manifest from '@/assets/brand/manifest.json';

/*
 * What the install popup needs from the web app manifest (src/assets/brand/manifest.json, served
 * as /manifest.webmanifest by vite.config.ts).
 */
const source = manifest as typeof manifest & {
  id?: string;
  related_applications?: { platform: string; url: string; id?: string }[];
  prefer_related_applications?: boolean;
};

describe('the manifest, for knowing whether the app is installed', () => {
  it('has a stable id equal to its start_url, so existing installs keep their identity', () => {
    // Chrome derives the id from start_url when none is given: "/" keeps the same app.
    expect(source.id).toBe('/');
    expect(source.start_url).toBe('/');
  });

  it('lists the app itself, so getInstalledRelatedApps() can see it from a browser tab', () => {
    expect(source.related_applications).toContainEqual({
      platform: 'webapp',
      url: '/manifest.webmanifest',
    });
  });

  it('never prefers a related app (that would stop Chrome offering installation)', () => {
    expect(source.prefer_related_applications ?? false).toBe(false);
  });
});
