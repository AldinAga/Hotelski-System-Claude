import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Controller, Get } from '@nestjs/common';
import { LicensedAction, type LicensedActionMeta } from '../src/licensing/licensed-action';
import { SAFE_MODE_ALLOWED } from '../src/licensing/safe-mode';
import { createTestApp, type TestApp } from './app';
import { ACTIONS_1B, licensedActions } from './routes';

// The product manifest is the contract with the Central Admin Panel (spec
// section 4). The oracle for its keys is the spec itself: the tables of
// sections 4.1 and 4.2 and the list of 4.3 are parsed here, independently of
// the manifest under test.

const ROOT = resolve(__dirname, '../../..');
const SPEC = readFileSync(resolve(ROOT, 'docs/specs/2026-10-10-hotel-system-design.md'), 'utf8');

interface ManifestModule {
  key: string;
  name: string;
  description?: string;
  depends_on: string[];
  core: boolean;
  remote_toggle: boolean;
  required_by_profile: string[];
}
interface KeyedType {
  key: string;
  name: string;
  unit: string;
}
interface MetricType {
  key: string;
  name: string;
  type: string;
  unit?: string;
  warnAbove?: number;
}
interface Manifest {
  version: string;
  modules: ManifestModule[];
  limit_types: KeyedType[];
  metric_types: MetricType[];
  expiry_modes: string[];
}

const manifest = JSON.parse(readFileSync(resolve(ROOT, 'product/manifest.json'), 'utf8')) as Manifest;

function section(start: string, end: string): string {
  const from = SPEC.indexOf(start);
  const to = SPEC.indexOf(end, from + 1);
  if (from < 0 || to < 0) throw new Error(`spec section ${start} not found`);
  return SPEC.slice(from, to);
}

/** Rows of a spec table whose first cell is a `hotel.*` key: key and the "Zavisi od" cell. */
function specRows(text: string): Array<{ key: string; deps: string[] }> {
  const rows: Array<{ key: string; deps: string[] }> = [];
  for (const line of text.split('\n')) {
    const m = /^\| `(hotel\.[a-z0-9_]+)` \|/.exec(line);
    if (!m) continue;
    const cells = line.split('|').map((c) => c.trim());
    // ['', key, content, deps?, ''] — section 4.1 has no dependency column.
    const depsCell = cells.length >= 5 ? cells[3] : '';
    const deps = depsCell
      .split(',')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => `hotel.${d}`);
    rows.push({ key: m[1], deps });
  }
  return rows;
}

const CORE_ROWS = specRows(section('### 4.1', '### 4.2'));
const ADDON_ROWS = specRows(section('### 4.2', '### 4.3'));
const SPEC_ROWS = [...CORE_ROWS, ...ADDON_ROWS];
const SPEC_LIMITS = [...section('### 4.3', '### 4.4').matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);

// Same shapes the Admin Panel's validateManifest enforces (apps/admin-api/src/products/manifest.ts).
const KEY = /^[a-z][a-z0-9_.]{1,63}$/;
const SEMVER = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const MODULE_FIELDS = ['key', 'name', 'description', 'depends_on', 'core', 'remote_toggle', 'required_by_profile'];
const TOP_FIELDS = ['version', 'modules', 'limit_types', 'metric_types', 'expiry_modes'];

/** Cycles in depends_on, each as the path that closes it. */
function cyclesOf(modules: ManifestModule[]): string[][] {
  const byKey = new Map(modules.map((m) => [m.key, m]));
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const visit = (key: string): void => {
    state.set(key, 'visiting');
    stack.push(key);
    for (const dep of byKey.get(key)?.depends_on ?? []) {
      if (!byKey.has(dep)) continue;
      if (state.get(dep) === 'visiting') cycles.push([...stack.slice(stack.indexOf(dep)), dep]);
      else if (!state.has(dep)) visit(dep);
    }
    stack.pop();
    state.set(key, 'done');
  };
  for (const m of modules) if (!state.has(m.key)) visit(m.key);
  return cycles;
}

/** Licensed actions whose module is not in the manifest. */
function unknownModules(actions: Array<LicensedActionMeta & { where: string }>): string[] {
  const keys = new Set(manifest.modules.map((m) => m.key));
  return actions.filter((a) => !keys.has(a.module)).map((a) => `${a.where}: ${a.module}`);
}

// Positive control for the scan: a route on a module the manifest never had.
@Controller('manifest-probe')
class ProbeController {
  @Get()
  @LicensedAction('hotel.not_in_manifest', 'probe.view')
  probe(): string {
    return 'x';
  }
}

describe('product manifest', () => {
  it('the spec oracle itself was read: 3 core modules, 15 add-ons, 8 limits', () => {
    expect(CORE_ROWS.map((r) => r.key)).toEqual(['hotel.core', 'hotel.folio', 'hotel.eturista']);
    expect(ADDON_ROWS).toHaveLength(15);
    expect(ADDON_ROWS.find((r) => r.key === 'hotel.owners')?.deps).toEqual(['hotel.folio', 'hotel.rentals']);
    expect(SPEC_LIMITS).toEqual([
      'rooms',
      'users',
      'devices',
      'lock_encoders',
      'website_languages',
      'gallery_storage_gb',
      'owners',
      'installations',
    ]);
  });

  it('has the Admin Panel shape: known fields, x.y.z version 0.2.0, safe_mode expiry', () => {
    expect(Object.keys(manifest).sort()).toEqual([...TOP_FIELDS].sort());
    expect(manifest.version).toMatch(SEMVER);
    expect(manifest.version).toBe('0.2.0');
    expect(manifest.expiry_modes).toEqual(['safe_mode']);
    for (const m of manifest.modules) {
      expect(Object.keys(m).filter((f) => !MODULE_FIELDS.includes(f))).toEqual([]);
      expect(m.key).toMatch(KEY);
      expect(m.name.trim()).not.toBe('');
      expect(typeof m.core).toBe('boolean');
      expect(typeof m.remote_toggle).toBe('boolean');
      expect(Array.isArray(m.depends_on)).toBe(true);
      expect(Array.isArray(m.required_by_profile)).toBe(true);
    }
  });

  it('every key of the spec tables 4.1 and 4.2 is in the manifest exactly once, and nothing else', () => {
    const keys = manifest.modules.map((m) => m.key);
    for (const row of SPEC_ROWS) expect([row.key, keys.filter((k) => k === row.key).length]).toEqual([row.key, 1]);
    expect([...keys].sort()).toEqual(SPEC_ROWS.map((r) => r.key).sort());
  });

  it('depends_on is the "Zavisi od" column of the spec, and every dependency exists', () => {
    const keys = new Set(manifest.modules.map((m) => m.key));
    for (const row of SPEC_ROWS) {
      const m = manifest.modules.find((x) => x.key === row.key)!;
      expect([row.key, [...m.depends_on].sort()]).toEqual([row.key, [...row.deps].sort()]);
    }
    for (const m of manifest.modules) {
      for (const dep of m.depends_on) expect([m.key, dep, keys.has(dep)]).toEqual([m.key, dep, true]);
    }
  });

  it('has no dependency cycle', () => {
    expect(cyclesOf(manifest.modules)).toEqual([]);
    // The detector finds one when there is one.
    expect(
      cyclesOf([
        { key: 'a.x', name: 'x', depends_on: ['a.y'], core: false, remote_toggle: true, required_by_profile: [] },
        { key: 'a.y', name: 'y', depends_on: ['a.x'], core: false, remote_toggle: true, required_by_profile: [] },
      ]),
    ).toEqual([['a.x', 'a.y', 'a.x']]);
  });

  it('core is exactly core, folio and eturista; a core module rests only on core modules', () => {
    expect(manifest.modules.filter((m) => m.core).map((m) => m.key).sort()).toEqual(
      ['hotel.core', 'hotel.eturista', 'hotel.folio'].sort(),
    );
    const core = new Set(manifest.modules.filter((m) => m.core).map((m) => m.key));
    for (const m of manifest.modules.filter((x) => x.core)) {
      expect([m.key, m.depends_on.filter((d) => !core.has(d))]).toEqual([m.key, []]);
    }
    // Add-ons can be switched from the Admin Panel; the core cannot.
    for (const m of manifest.modules) expect([m.key, m.remote_toggle]).toEqual([m.key, !m.core]);
  });

  it('hotel.fiscal_rs is required for legal_entity and entrepreneur, and no other module is', () => {
    const fiscal = manifest.modules.find((m) => m.key === 'hotel.fiscal_rs')!;
    expect([...fiscal.required_by_profile].sort()).toEqual(['entrepreneur', 'legal_entity']);
    expect(manifest.modules.filter((m) => m.required_by_profile.length > 0).map((m) => m.key)).toEqual([
      'hotel.fiscal_rs',
    ]);
  });

  it('limit_types are the keys of spec 4.3, each with a name and a unit', () => {
    expect(manifest.limit_types.map((t) => t.key)).toEqual(SPEC_LIMITS);
    for (const t of manifest.limit_types) {
      expect(Object.keys(t).sort()).toEqual(['key', 'name', 'unit']);
      expect(t.name.trim()).not.toBe('');
      expect(t.unit.trim()).not.toBe('');
    }
  });

  // The centre keeps a heartbeat metric only when its key is declared here with the
  // type the value has (CA docs/installation-api.md, "Metrics"); the keys below are
  // what the metrics contributor sends (decision H16), so a rename needs both sides.
  it('metric_types are the seven fleet metrics of H16, each typed with a unit; warnAbove only on numbers', () => {
    const KEYS = [
      'units_active',
      'users_active',
      'stays_in_house',
      'arrivals_today',
      'business_day_lag_days',
      'outbox_failed',
      'licence_state',
    ];
    expect(manifest.metric_types.map((m) => m.key)).toEqual(KEYS);
    for (const m of manifest.metric_types) {
      expect(Object.keys(m).filter((f) => !['key', 'name', 'type', 'unit', 'warnAbove'].includes(f))).toEqual([]);
      expect(m.key).toMatch(KEY);
      expect(m.name.trim()).not.toBe('');
      expect((m.unit ?? '').trim()).not.toBe('');
      expect(['number', 'string', 'boolean']).toContain(m.type);
      if (m.warnAbove !== undefined) {
        expect([m.key, m.type]).toEqual([m.key, 'number']);
        expect(Number.isFinite(m.warnAbove)).toBe(true);
      }
    }
    const byKey = Object.fromEntries(manifest.metric_types.map((m) => [m.key, m]));
    expect(manifest.metric_types.filter((m) => m.type === 'number')).toHaveLength(6);
    expect(byKey.licence_state.type).toBe('string');
    expect(byKey.business_day_lag_days.warnAbove).toBe(1);
    expect(byKey.outbox_failed.warnAbove).toBe(0);
    // The two warnings are the only ones.
    expect(manifest.metric_types.filter((m) => m.warnAbove !== undefined).map((m) => m.key)).toEqual([
      'business_day_lag_days',
      'outbox_failed',
    ]);
  });

  describe('code uses only modules of the manifest', () => {
    let ta: TestApp;
    let probe: TestApp;

    beforeAll(async () => {
      ta = await createTestApp();
      probe = await createTestApp({ controllers: [ProbeController] });
    });
    afterAll(async () => {
      await ta?.app.close();
      await probe?.app.close();
    });

    it('every @LicensedAction names a manifest module', () => {
      const actions = licensedActions(ta.app);
      expect(unknownModules(actions)).toEqual([]);
      // Phase 1a has 20 licensed actions (19 routes plus the UsersController class); the scan must actually see them.
      expect(actions.length).toBeGreaterThanOrEqual(20);
    });

    // Phase 1b adds actions but no manifest module: they sit on hotel.core and
    // hotel.folio, both core, so no licence has to be reissued for them.
    it('the actions added in 1b sit on hotel.core and hotel.folio and nowhere else', () => {
      const added = licensedActions(ta.app).filter((a) => ACTIONS_1B.test(a.action));
      // 1b has 28 routes; every one carries an annotation on its own handler.
      expect(added.length).toBeGreaterThanOrEqual(28);
      expect([...new Set(added.map((a) => a.module))].sort()).toEqual(['hotel.core', 'hotel.folio']);
    });

    // Phase 2 adds actions on add-on modules (core:false): they need those modules in the licence plan.
    it('the phase 2 action prefixes sit on their add-on modules and nowhere else', () => {
      const PHASE_2: Array<[RegExp, string]> = [
        [/^(hk|cleaner)\./, 'hotel.housekeeping'],
        [/^maint\./, 'hotel.maintenance'],
        [/^pos\./, 'hotel.pos_link'],
        [/^(company|invoice|sef)\./, 'hotel.b2b'],
      ];
      const actions = licensedActions(ta.app);
      for (const [prefix, module] of PHASE_2) {
        const mine = actions.filter((a) => prefix.test(a.action));
        expect([String(prefix), mine.length > 0]).toEqual([String(prefix), true]);
        expect([String(prefix), [...new Set(mine.map((a) => a.module))]]).toEqual([String(prefix), [module]]);
        expect([module, manifest.modules.find((m) => m.key === module)?.core]).toEqual([module, false]);
      }
    });

    // Phase 3 (preflight N03): each prefix sits on its module; the exact list of the
    // 13 actions is pinned below (PHASE_3_ACTIONS), so a missing or misspelt one fails.
    const PHASE_3: Array<[RegExp, string]> = [
      [/^hub\./, 'hotel.core'],
      [/^(request|widget)\./, 'hotel.booking_engine'],
      [/^(gallery|site)\./, 'hotel.website'],
      [/^ips\./, 'hotel.folio'],
      [/^card_link\./, 'hotel.card_payments'],
      [/^portal\./, 'hotel.guest_portal'],
    ];

    /** Phase 3 actions whose module is not the one of their prefix. */
    const phase3Mismatches = (actions: Array<LicensedActionMeta & { where: string }>): string[] =>
      actions.flatMap((a) => {
        const entry = PHASE_3.find(([prefix]) => prefix.test(a.action));
        return entry && entry[1] !== a.module ? [`${a.where}: ${a.action} on ${a.module}`] : [];
      });

    // The plan's list of phase 3 actions (Global Constraints), stated here rather than read from the code.
    const PHASE_3_ACTIONS = [
      'card_link.create',
      'gallery.manage',
      'gallery.view',
      'hub.manage',
      'ips.view',
      'portal.manage',
      'portal.view',
      'request.decide',
      'request.view',
      'site.edit',
      'site.publish',
      'site.view',
      'widget.manage',
    ];

    it('the phase 3 actions served are exactly the plan list: none missing, none misspelt', () => {
      const served = new Set(licensedActions(ta.app).map((a) => a.action).filter((a) => PHASE_3.some(([prefix]) => prefix.test(a))));
      expect([...served].sort()).toEqual(PHASE_3_ACTIONS);
    });

    it('the phase 3 action prefixes sit only on their modules, and those modules are in the manifest', () => {
      for (const [, module] of PHASE_3) expect([module, manifest.modules.some((m) => m.key === module)]).toEqual([module, true]);
      expect(phase3Mismatches(licensedActions(ta.app))).toEqual([]);
      // Positive control: the check reports an action on the wrong module.
      expect(phase3Mismatches([{ module: 'hotel.core', action: 'site.view', where: 'Probe.x' }])).toEqual([
        'Probe.x: site.view on hotel.core',
      ]);
    });

    it('the scan reports a route on a module outside the manifest', () => {
      expect(unknownModules(licensedActions(probe.app))).toEqual([
        'ProbeController.probe: hotel.not_in_manifest',
      ]);
    });

    // SAFE_MODE_ALLOWED lists actions, not modules (the resolver matches on the
    // action). Its entries reach a module only through the routes that use them:
    // each such route must be on a manifest module, and an entry no route uses
    // must be a known reservation, not a typo that silently allows nothing.
    // user.view is kept for the user list route that phase 1a does not have yet;
    // every 1b action has its route now (message.view: Task 9).
    const RESERVED_SAFE_ACTIONS = [
      'user.view',
    ];
    it('SAFE_MODE_ALLOWED actions are served only on manifest modules; unused entries are known', () => {
      const actions = licensedActions(ta.app).filter((a) => SAFE_MODE_ALLOWED.has(a.action));
      expect(unknownModules(actions)).toEqual([]);
      const served = new Set(actions.map((a) => a.action));
      const unused = [...SAFE_MODE_ALLOWED].filter((action) => !served.has(action));
      expect(unused).toEqual(RESERVED_SAFE_ACTIONS);
      expect(served.size).toBeGreaterThanOrEqual(4);
    });

    // Phase 4i (iCal): prefix ical. sits on hotel.channels only. The list grows with the routes: Task 4 serves
    // ical.manage and ical.view; Task 5 adds ical.refresh (not in safe mode: an expired licence stops the manual pull too), Task 6 ical.convert.
    const PHASE_4I = [[/^ical\./, 'hotel.channels']] as const;
    const PHASE_4I_ACTIONS = ['ical.convert', 'ical.manage', 'ical.refresh', 'ical.view'];

    it('the phase 4i actions served are exactly the plan list and sit only on hotel.channels, an add-on', () => {
      const actions = licensedActions(ta.app);
      for (const [prefix, module] of PHASE_4I) {
        const mine = actions.filter((a) => prefix.test(a.action));
        expect([...new Set(mine.map((a) => a.action))].sort()).toEqual(PHASE_4I_ACTIONS);
        expect([...new Set(mine.map((a) => a.module))]).toEqual([module]);
        expect([module, manifest.modules.find((m) => m.key === module)?.core]).toEqual([module, false]);
      }
    });

    it('phase 4i puts exactly ical.view in safe mode (ical.refresh is not: an expired licence stops every pull)', () => {
      expect([...SAFE_MODE_ALLOWED].filter((a) => a.startsWith('ical.')).sort()).toEqual(['ical.view']);
    });

    // Phase 3 adds exactly five read actions to safe mode (plan, Global Constraints).
    it('phase 3 puts exactly its five view actions in safe mode, none of its other actions', () => {
      expect(PHASE_3_ACTIONS.filter((a) => SAFE_MODE_ALLOWED.has(a))).toEqual(['gallery.view', 'ips.view', 'portal.view', 'request.view', 'site.view']);
    });
  });
});
