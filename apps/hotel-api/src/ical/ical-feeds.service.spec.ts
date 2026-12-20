import { ICAL_STALE_MS } from './ical.constants';
import { feedStatus, ICAL_EXPORT_ENABLED, normalizeFeedUrl } from './ical-feeds.service';

describe('normalizeFeedUrl', () => {
  it('webcal:// (any case, with spaces around) becomes https://', () => {
    expect(normalizeFeedUrl('  webcal://cal.example.test/a.ics ')).toEqual({ url: 'https://cal.example.test/a.ics' });
    expect(normalizeFeedUrl('WebCal://cal.example.test/a.ics')).toEqual({ url: 'https://cal.example.test/a.ics' });
    expect(normalizeFeedUrl('https://cal.example.test/a.ics?x=1')).toEqual({ url: 'https://cal.example.test/a.ics?x=1' });
  });

  it('names the rule that refused the URL, never the URL', () => {
    const refused: Array<[string, string]> = [
      ['http://cal.example.test/a.ics', 'scheme_not_https'],
      ['https://cal.example.test:8443/a.ics', 'port_not_allowed'],
      ['https://u:p@cal.example.test/a.ics', 'credentials_in_url'],
      ['https://127.0.0.1/a.ics', 'address_not_public'],
      ['https://[::ffff:10.0.0.1]/a.ics', 'address_not_public'],
      ['webcal://192.168.1.199/a.ics', 'address_not_public'],
      ['', 'url_invalid'],
      ['cal.example.test/a.ics', 'url_invalid'],
    ];
    for (const [url, error] of refused) expect([url, normalizeFeedUrl(url)]).toEqual([url, { error }]);
  });
});

describe('feedStatus', () => {
  const NOW = new Date('2026-11-02T08:00:00Z');
  const base: Parameters<typeof feedStatus>[0] = {
    direction: 'import',
    enabled: true,
    unit_active: true,
    hub_paired: true,
    consecutive_errors: 0,
    last_ok_at: null,
    last_attempt_at: null,
  };
  const status = (over: Partial<typeof base>) => feedStatus({ ...base, ...over }, NOW);
  const ago = (ms: number) => new Date(NOW.getTime() - ms);

  it('never before the first attempt, ok within the stale limit, stale after it', () => {
    expect(status({})).toBe('never');
    expect(status({ last_ok_at: ago(1000), last_attempt_at: ago(1000) })).toBe('ok');
    expect(status({ last_ok_at: ago(ICAL_STALE_MS), last_attempt_at: ago(1000) })).toBe('ok');
    expect(status({ last_ok_at: ago(ICAL_STALE_MS + 1), last_attempt_at: ago(1000) })).toBe('stale');
  });

  it('failing with consecutive errors, even before any success', () => {
    expect(status({ consecutive_errors: 1, last_attempt_at: ago(1000) })).toBe('failing');
    expect(status({ consecutive_errors: 1, last_ok_at: ago(1000), last_attempt_at: ago(10) })).toBe('failing');
  });

  it('paused beats everything; an inactive unit beats the pull state', () => {
    expect(status({ enabled: false, consecutive_errors: 3, unit_active: false })).toBe('paused');
    expect(status({ unit_active: false, last_ok_at: ago(1000), last_attempt_at: ago(1000) })).toBe('unit_inactive');
  });

  it('an export feed is never ok while export is unavailable (Task 7/8 turns ICAL_EXPORT_ENABLED on)', () => {
    expect(ICAL_EXPORT_ENABLED).toBe(false);
    expect(status({ direction: 'export' })).toBe('export_unavailable');
    expect(status({ direction: 'export', hub_paired: false })).toBe('export_unavailable');
    expect(status({ direction: 'export', enabled: false })).toBe('paused');
  });
});
