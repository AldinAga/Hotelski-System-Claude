import {
  bigint,
  bigserial,
  boolean,
  char,
  customType,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

// Mirrors migrations/*.sql, which stay the source of truth.

const citext = customType<{ data: string }>({ dataType: () => 'citext' });
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export const property = pgTable('property', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  timezone: text('timezone').notNull().default('Europe/Belgrade'),
  currency: char('currency', { length: 3 }).notNull().default('RSD'),
  languages: text('languages').array().notNull().default(['sr', 'en']),
  municipality: text('municipality'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const legalProfile = pgTable('legal_profile', {
  propertyId: uuid('property_id')
    .primaryKey()
    .references(() => property.id),
  kind: text('kind', { enum: ['legal_entity', 'entrepreneur', 'natural_person'] }).notNull(),
  taxId: text('tax_id'),
  registryId: text('registry_id'),
  vatPayer: boolean('vat_payer').notNull().default(false),
  // Migration 0011: the full legal profile; everything is optional until filled in.
  legalName: text('legal_name'),
  address: text('address'),
  postalCode: text('postal_code'),
  city: text('city'),
  activityCode: text('activity_code'),
  bankAccount: text('bank_account'),
  email: text('email'),
  phone: text('phone'),
  accommodationCategory: text('accommodation_category'),
  categorizationNumber: text('categorization_number'),
  fiscalComplianceMode: text('fiscal_compliance_mode', { enum: ['required', 'optional', 'invoice_only', 'disabled'] }).notNull().default('disabled'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// One row at most (the singleton key is always true).
export const installationLicence = pgTable('installation_licence', {
  singleton: boolean('singleton').primaryKey().default(true),
  installationId: text('installation_id').notNull(),
  privateSeedEnc: text('private_seed_enc').notNull(),
  envelope: jsonb('envelope').notNull(),
  keySet: jsonb('key_set').notNull(),
  keyChain: jsonb('key_chain').notNull().default([]),
  memory: jsonb('memory').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  // Migration 0020: heartbeat and update state that survives a restart.
  heartbeatSeq: bigint('heartbeat_seq', { mode: 'number' }).notNull().default(0),
  heartbeatSeqAccepted: bigint('heartbeat_seq_accepted', { mode: 'number' }).notNull().default(0),
  lastContactAt: timestamp('last_contact_at', { withTimezone: true }),
  // Migration 0034: set when the centre answered 403 installation_revoked; cleared by a new signed licence.
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  updateTarget: jsonb('update_target'),
  lastRunVersion: text('last_run_version'),
  pendingUpdateResult: jsonb('pending_update_result'),
});

// Migration 0020: crashes waiting to be sent to the Centralni admin (H21).
export const crashReportOutbox = pgTable('crash_report_outbox', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  reportId: uuid('report_id').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  fingerprint: text('fingerprint').notNull(),
  version: text('version').notNull(),
  message: text('message').notNull(),
  stack: text('stack'),
  context: jsonb('context').notNull().default({}),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  refusedAt: timestamp('refused_at', { withTimezone: true }),
  refusedCode: text('refused_code'),
});

export const USER_ROLES = ['owner', 'manager', 'receptionist', 'housekeeping'] as const;
export type UserRole = (typeof USER_ROLES)[number];
/** See migrations/0004_totp_enrolment.sql. */
export const TOTP_STATES = ['none', 'setup', 'pending', 'confirmed'] as const;
export type TotpState = (typeof TOTP_STATES)[number];

export const appUser = pgTable('app_user', {
  id: uuid('id').primaryKey().defaultRandom(),
  propertyId: uuid('property_id')
    .notNull()
    .references(() => property.id),
  email: citext('email').notNull().unique(),
  name: text('name').notNull(),
  role: text('role', { enum: USER_ROLES }).notNull(),
  passwordHash: text('password_hash').notNull(),
  totpSecret: text('totp_secret'),
  totpLastStep: bigint('totp_last_step', { mode: 'number' }),
  totpState: text('totp_state', { enum: TOTP_STATES }).notNull().default('none'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const userSession = pgTable('user_session', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => appUser.id, { onDelete: 'cascade' }),
  tokenHash: bytea('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// One row at most (the singleton key is always true).
export const setupToken = pgTable('setup_token', {
  singleton: boolean('singleton').primaryKey().default(true),
  tokenHash: bytea('token_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const loginAttempt = pgTable('login_attempt', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  email: citext('email').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull(),
});

/** See migrations/0037_mcp_api_key.sql: read may only read; write may also call routes marked @AllowApiKey. */
export const MCP_KEY_SCOPES = ['read', 'write'] as const;
export type McpKeyScope = (typeof MCP_KEY_SCOPES)[number];

export const mcpApiKey = pgTable('mcp_api_key', {
  id: uuid('id').primaryKey().defaultRandom(),
  propertyId: uuid('property_id')
    .notNull()
    .references(() => property.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => appUser.id),
  name: text('name').notNull(),
  keyPrefix: text('key_prefix').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  scope: text('scope', { enum: MCP_KEY_SCOPES }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  propertyId: uuid('property_id'),
  actorUserId: uuid('actor_user_id'),
  action: text('action').notNull(),
  entity: text('entity').notNull(),
  entityId: text('entity_id').notNull(),
  before: jsonb('before'),
  after: jsonb('after'),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  // See migrations/0038_mcp_write_wave1.sql: 'mcp' and the key's prefix when an automation key made the change.
  via: text('via'),
  apiKeyPrefix: text('api_key_prefix'),
});

// See migrations/0005_units_inventory.sql.
export type LocalizedText = { sr: string; en?: string };

export const unitType = pgTable('unit_type', {
  id: uuid('id').primaryKey().defaultRandom(),
  propertyId: uuid('property_id')
    .notNull()
    .references(() => property.id),
  code: text('code').notNull(),
  name: jsonb('name').$type<LocalizedText>().notNull(),
  capacity: integer('capacity').notNull(),
  beds: text('beds'),
  description: jsonb('description').$type<Partial<LocalizedText>>(),
  active: boolean('active').notNull().default(true),
});

export const CLEANLINESS = ['clean', 'dirty', 'inspected'] as const;
/** owner: the unit's owner reports its guests to e-Turista himself; operator: the hotel does, through this system. */
export const REGISTRATION_PARTIES = ['owner', 'operator'] as const;

export const unit = pgTable('unit', {
  id: uuid('id').primaryKey().defaultRandom(),
  propertyId: uuid('property_id')
    .notNull()
    .references(() => property.id),
  name: text('name').notNull(),
  unitTypeId: uuid('unit_type_id'),
  address: text('address'),
  municipality: text('municipality'),
  eturistaObjectId: text('eturista_object_id'),
  /** Who reports the unit's guests to e-Turista (migration 0041). */
  registrationParty: text('registration_party', { enum: REGISTRATION_PARTIES }).notNull().default('operator'),
  active: boolean('active').notNull().default(true),
  cleanliness: text('cleanliness', { enum: CLEANLINESS }).notNull().default('clean'),
});

/** What a person may choose for a block. 'channel' is written only by the iCal sync (phase 4i). */
export const MANUAL_BLOCK_REASONS = ['maintenance', 'owner_use', 'other'] as const;
export const BLOCK_REASONS = [...MANUAL_BLOCK_REASONS, 'channel'] as const;
export type BlockReason = (typeof BLOCK_REASONS)[number];

// unit_block.period (daterange) and inventory_day are read and written with
// raw SQL in src/inventory, so they have no Drizzle table here.

// See migrations/0006_rates.sql. rate_day is read and written with raw SQL in
// src/rates (one statement per range), so it has no Drizzle table here.
export const BOARDS = ['RO', 'BB', 'HB', 'FB'] as const;
export type Board = (typeof BOARDS)[number];

export const ratePlan = pgTable('rate_plan', {
  id: uuid('id').primaryKey().defaultRandom(),
  propertyId: uuid('property_id')
    .notNull()
    .references(() => property.id),
  code: text('code').notNull(),
  name: jsonb('name').$type<LocalizedText>().notNull(),
  board: text('board', { enum: BOARDS }).notNull().default('RO'),
  cancellationPolicy: jsonb('cancellation_policy').$type<Record<string, unknown>>(),
  discount7Pct: integer('discount_7_pct').notNull().default(0),
  discount30Pct: integer('discount_30_pct').notNull().default(0),
  active: boolean('active').notNull().default(true),
});

// See migrations/0007_reservations.sql. guest, reservation, reservation_counter,
// stay and stay_night are read and written with raw SQL in src/reservations,
// so they have no Drizzle tables here.
