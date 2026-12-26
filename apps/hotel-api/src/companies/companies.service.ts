import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { asBody, EMAIL_MAX, isUniqueViolation, isUuid, optionalText, requireText, validationFailed, type Body } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { isValidPib } from '../legal/legal-ids';

export const B2B_MODULE = 'hotel.b2b';

export interface CompanyInput {
  name: string;
  pib: string | null;
  registryNo: string | null;
  address: string | null;
  city: string | null;
  country: string;
  email: string | null;
  paymentTermsDays: number;
  sefEnabled: boolean;
  note: string | null;
}

export interface CompanyView extends CompanyInput {
  id: string;
  active: boolean;
  createdAt: string;
}

type CompanyRow = {
  id: string;
  name: string;
  pib: string | null;
  registry_no: string | null;
  address: string | null;
  city: string | null;
  country: string;
  email: string | null;
  payment_terms_days: number;
  sef_enabled: boolean;
  note: string | null;
  active: boolean;
  created_at: Date | string;
};

const COLUMNS = sql`id, name, pib, registry_no, address, city, country, email, payment_terms_days, sef_enabled, note, active, created_at`;

const companyNotFound = () => new DomainError('company_not_found', 'Firma ne postoji.', 404);
const companyDuplicate = () =>
  new DomainError('company_duplicate', 'Firma sa ovim PIB-om već postoji.', 409, { field: 'pib' });

function view(r: CompanyRow): CompanyView {
  return {
    id: r.id,
    name: r.name,
    pib: r.pib,
    registryNo: r.registry_no,
    address: r.address,
    city: r.city,
    country: r.country,
    email: r.email,
    paymentTermsDays: r.payment_terms_days,
    sefEnabled: r.sef_enabled,
    note: r.note,
    active: r.active,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Checks a company body (POST and PUT: a full description, absent optional
 * fields take their defaults). PIB is checked with isValidPib whenever it is
 * given; only a domestic company (country RS, the default) must have one.
 */
export function parseCompanyInput(raw: unknown): CompanyInput {
  const b: Body = asBody(raw);
  const name = requireText(b, 'name', 200);
  const pib = optionalText(b, 'pib', 20) ?? null;
  if (pib !== null && !isValidPib(pib)) {
    throw validationFailed('pib', 'PIB nije ispravan: mora imati 9 cifara i ispravnu kontrolnu cifru.');
  }
  const countryRaw = b.country === undefined ? 'RS' : b.country;
  if (typeof countryRaw !== 'string' || !/^[A-Za-z]{2}$/.test(countryRaw.trim())) throw validationFailed('country');
  const country = countryRaw.trim().toUpperCase();
  if (country === 'RS' && pib === null) {
    throw validationFailed('pib', 'PIB je obavezan za firmu iz Srbije.');
  }
  const email = optionalText(b, 'email', EMAIL_MAX) ?? null;
  if (email !== null && !EMAIL.test(email)) throw validationFailed('email');
  const terms = b.paymentTermsDays === undefined ? 15 : b.paymentTermsDays;
  if (typeof terms !== 'number' || !Number.isInteger(terms) || terms < 0 || terms > 365) throw validationFailed('paymentTermsDays');
  const sef = b.sefEnabled === undefined ? false : b.sefEnabled;
  if (typeof sef !== 'boolean') throw validationFailed('sefEnabled');
  return {
    name,
    pib,
    registryNo: optionalText(b, 'registryNo', 50) ?? null,
    address: optionalText(b, 'address', 200) ?? null,
    city: optionalText(b, 'city', 100) ?? null,
    country,
    email,
    paymentTermsDays: terms,
    sefEnabled: sef,
    note: optionalText(b, 'note', 2000) ?? null,
  };
}

/**
 * A company a reservation may be given: 404 company_not_found, 409
 * company_inactive. Takes the row FOR SHARE, so a deactivation (FOR UPDATE)
 * waits for the booking or decides before it; it holds no other lock.
 */
export async function lockAssignableCompany(tx: Tx, propertyId: string, companyId: string): Promise<void> {
  const { rows } = await tx.execute<{ active: boolean }>(
    sql`SELECT active FROM company WHERE id = ${companyId} AND property_id = ${propertyId} FOR SHARE`,
  );
  if (!rows[0]) throw companyNotFound();
  if (!rows[0].active) throw new DomainError('company_inactive', 'Firma je deaktivirana.', 409);
}

@Injectable()
export class CompaniesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
  ) {}

  async list(): Promise<CompanyView[]> {
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<CompanyRow>(
      sql`SELECT ${COLUMNS} FROM company WHERE property_id = ${propertyId} ORDER BY lower(name), id`,
    );
    return rows.map(view);
  }

  async get(id: string): Promise<CompanyView> {
    if (!isUuid(id)) throw companyNotFound();
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<CompanyRow>(
      sql`SELECT ${COLUMNS} FROM company WHERE id = ${id} AND property_id = ${propertyId}`,
    );
    if (!rows[0]) throw companyNotFound();
    return view(rows[0]);
  }

  async create(raw: unknown, actor: AuthUser): Promise<CompanyView> {
    const c = parseCompanyInput(raw);
    const propertyId = await this.property.id();
    try {
      return await this.db.transaction(async (tx) => {
        const { rows } = await tx.execute<CompanyRow>(sql`
          INSERT INTO company (property_id, name, pib, registry_no, address, city, country, email, payment_terms_days, sef_enabled, note)
          VALUES (${propertyId}, ${c.name}, ${c.pib}, ${c.registryNo}, ${c.address}, ${c.city}, ${c.country}, ${c.email},
                  ${c.paymentTermsDays}, ${c.sefEnabled}, ${c.note})
          RETURNING ${COLUMNS}`);
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'company.create',
          entity: 'company',
          entityId: rows[0].id,
          after: c,
        });
        return view(rows[0]);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw companyDuplicate();
      throw err;
    }
  }

  /** `keepTerms`: a key may not send sefEnabled or paymentTermsDays, so the stored values stay (PUT is a full description). */
  async update(id: string, raw: unknown, actor: AuthUser, keepTerms = false): Promise<CompanyView> {
    if (!isUuid(id)) throw companyNotFound();
    const parsed = parseCompanyInput(raw);
    const propertyId = await this.property.id();
    try {
      return await this.db.transaction(async (tx) => {
        const { rows: before } = await tx.execute<CompanyRow>(
          sql`SELECT ${COLUMNS} FROM company WHERE id = ${id} AND property_id = ${propertyId} FOR UPDATE`,
        );
        if (!before[0]) throw companyNotFound();
        const c = keepTerms ? { ...parsed, paymentTermsDays: before[0].payment_terms_days, sefEnabled: before[0].sef_enabled } : parsed;
        const { rows } = await tx.execute<CompanyRow>(sql`
          UPDATE company
             SET name = ${c.name}, pib = ${c.pib}, registry_no = ${c.registryNo}, address = ${c.address}, city = ${c.city},
                 country = ${c.country}, email = ${c.email}, payment_terms_days = ${c.paymentTermsDays},
                 sef_enabled = ${c.sefEnabled}, note = ${c.note}
           WHERE id = ${id} AND property_id = ${propertyId}
          RETURNING ${COLUMNS}`);
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'company.update',
          entity: 'company',
          entityId: id,
          before: view(before[0]),
          after: c,
        });
        return view(rows[0]);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw companyDuplicate();
      throw err;
    }
  }

  /** Existing reservations keep the company; new ones cannot get it. Repeating it is a no-op (200). */
  async deactivate(id: string, actor: AuthUser): Promise<CompanyView> {
    if (!isUuid(id)) throw companyNotFound();
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<CompanyRow>(
        sql`SELECT ${COLUMNS} FROM company WHERE id = ${id} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!rows[0]) throw companyNotFound();
      if (!rows[0].active) return view(rows[0]);
      await tx.execute(sql`UPDATE company SET active = false WHERE id = ${id} AND property_id = ${propertyId}`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'company.deactivate',
        entity: 'company',
        entityId: id,
      });
      return { ...view(rows[0]), active: false };
    });
  }
}
