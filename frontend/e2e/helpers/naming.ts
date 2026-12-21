import { expect, type Page } from '@playwright/test';

/** The browser members read below (the e2e tsconfig has no DOM lib). */
interface NamedElement {
  getAttribute(name: string): string | null;
}
interface TextDocument {
  title: string;
  body: { innerText: string };
  querySelectorAll(selector: string): ArrayLike<NamedElement>;
}

/** "AU" as a word (not inside "AUD", "ahduni" or a class name). */
const SHORT_NAME = /(^|[^A-Za-z])AU([^A-Za-z]|$)/;

/**
 * The owner's rule (22 Dec 2026): the University is always "Ahmedabad University", never "AU", in
 * anything a student or staff member can read or hear: the visible text, the tab title, image alt
 * text and accessible names.
 */
export async function expectNoShortUniversityName(page: Page): Promise<void> {
  const found = await page.evaluate(() => {
    const doc = (globalThis as unknown as { document: TextDocument }).document;
    const texts: string[] = [`title: ${doc.title}`, `text: ${doc.body.innerText}`];
    const named = doc.querySelectorAll('[alt], [aria-label], [title], [placeholder]');
    for (let i = 0; i < named.length; i += 1) {
      for (const attribute of ['alt', 'aria-label', 'title', 'placeholder']) {
        const value = named[i].getAttribute(attribute);
        if (value) texts.push(`${attribute}: ${value}`);
      }
    }
    return texts;
  });
  const lines = found
    .flatMap((text) => {
      const [kind] = text.split(':', 1);
      return text
        .slice(kind.length + 2)
        .split('\n')
        .map((line) => `${kind}: ${line.trim()}`);
    })
    .filter((line) => SHORT_NAME.test(line.slice(line.indexOf(':') + 1)));
  expect(lines, `"AU" on ${page.url()}`).toEqual([]);
}

/** The same rule for an email (subject and plain-text body), which students read too. */
export function expectNoShortNameInEmail(email: { subject: string; text: string }): void {
  const lines = [`subject: ${email.subject}`, ...email.text.split('\n')].filter((line) =>
    SHORT_NAME.test(line),
  );
  expect(lines, `"AU" in the email "${email.subject}"`).toEqual([]);
}
