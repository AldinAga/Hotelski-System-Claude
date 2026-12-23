import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = __dirname;

/** Every page.tsx under src/app, as a path relative to it. */
function pages(dir = APP, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) pages(join(dir, entry.name), found);
    else if (entry.name === 'page.tsx') found.push(relative(APP, join(dir, entry.name)));
  }
  return found;
}

/** Screens that get Back to top from their own component, not from a layout's AppShell. */
const OWN_BUTTON: Record<string, { component: string; why: string }> = {
  'page.tsx': { component: '', why: 'redirects to /kalendar, renders nothing' },
  [join('prijava', 'page.tsx')]: { component: 'EntryPortal', why: 'sign-in card' },
  [join('aktivacija', 'page.tsx')]: { component: 'EntryPortal', why: 'setup wizard card' },
  [join('ciscenje', '[token]', 'page.tsx')]: { component: 'CleanerTasksPage', why: "cleaner's public link (EntryPortal inside)" },
  [join('sajt', 'pregled', 'page.tsx')]: { component: 'SitePreview', why: "the editor's iframe (the hub's own button inside)" },
};

describe('Back to top on every hotel-web screen', () => {
  it('the list of exceptions is not stale: each one is a page that exists', () => {
    for (const page of Object.keys(OWN_BUTTON)) expect(existsSync(join(APP, page)), page).toBe(true);
  });

  it('every other page sits under a layout that renders AppShell (which carries the button)', () => {
    const all = pages();
    expect(all.length).toBeGreaterThan(20);
    const bare: string[] = [];
    for (const page of all) {
      if (OWN_BUTTON[page]) continue;
      // Walk up from the page's folder to src/app looking for a layout with AppShell.
      let dir = dirname(join(APP, page));
      let covered = false;
      for (;;) {
        const layout = join(dir, 'layout.tsx');
        if (dir !== APP && existsSync(layout) && /<AppShell>/.test(readFileSync(layout, 'utf8'))) {
          covered = true;
          break;
        }
        if (dir === APP) break;
        dir = dirname(dir);
      }
      if (!covered) bare.push(page.split(sep).join('/'));
    }
    // Mutation check: replace <AppShell> in any layout.tsx (or add a page outside them) and this fails.
    expect(bare).toEqual([]);
  });

  it('each own-button exception really renders the button, directly or through its component', () => {
    const components = join(APP, '..', 'components');
    for (const [page, { component }] of Object.entries(OWN_BUTTON)) {
      if (!component) continue;
      expect(readFileSync(join(APP, page), 'utf8'), page).toContain(`<${component}`);
    }
    // The chain ends in a button: EntryPortal renders it; the cleaners' page goes through EntryPortal;
    // SitePreview shows the hub's theme, whose renderSite carries the hub's button.
    expect(readFileSync(join(components, 'entry-portal.tsx'), 'utf8')).toMatch(/<BackToTop\b/);
    expect(readFileSync(join(components, 'cleaner-tasks.tsx'), 'utf8')).toMatch(/<EntryPortal\b/);
    expect(readFileSync(join(components, 'site-preview.tsx'), 'utf8')).toMatch(/renderSite\(/);
  });
});
