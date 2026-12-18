import { expect } from '@playwright/test';

const base = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8025';

interface Summary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

/** Mailpit's web API (the worker sends through its SMTP port). */
export const mailpit = {
  /** Delete every message; call before each test. */
  async clear(): Promise<void> {
    const response = await fetch(`${base}/api/v1/messages`, { method: 'DELETE' });
    expect(response.ok).toBe(true);
  },

  /** Every message Mailpit holds, to anyone. */
  async total(): Promise<number> {
    const response = await fetch(`${base}/api/v1/messages?limit=1`);
    expect(response.ok, 'Mailpit GET /messages').toBe(true);
    return ((await response.json()) as { total: number }).total;
  },

  /** Messages to `to` whose subject contains `subjectContains`. */
  async find(to: string, subjectContains = ''): Promise<Summary[]> {
    const query = `to:${to}${subjectContains ? ` subject:"${subjectContains}"` : ''}`;
    const response = await fetch(`${base}/api/v1/search?query=${encodeURIComponent(query)}`);
    expect(response.ok, 'Mailpit GET /search').toBe(true);
    const body = (await response.json()) as { messages?: Summary[] };
    return body.messages ?? [];
  },

  /** Poll for up to 30 s; resolves with the first matching message's text (line ends as `\n`). */
  async waitFor({ to, subjectContains = '' }: { to: string; subjectContains?: string }) {
    let found: Summary[] = [];
    await expect
      .poll(async () => (found = await this.find(to, subjectContains)).length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const response = await fetch(`${base}/api/v1/message/${found[0].ID}`);
    const message = (await response.json()) as { Subject: string; Text: string };
    return { subject: message.Subject, text: message.Text.replace(/\r\n/g, '\n') };
  },
};
