-- e-Turista: the identity fields of a guest and the per-guest report status (recepcija gap, Task 8; spec 5.4, 7, 13.1).
-- Additive only. Every identity field is optional here; which ones a report needs is computed by the service, because
-- the final list depends on the ministry's documentation (docs/contracts/eturista.md). Existing guests get NULL.
-- The document number is kept SecretBox-sealed (HOTEL_SECRET_KEY), never in clear; document_last4 is set only for
-- numbers long enough that four characters do not give the number away (guests.service.ts).
-- Existing stay_guest rows were never reportable, so they are backfilled not_required; rows written after this
-- migration start pending until the front desk reports them or marks them not_required with a note.

ALTER TABLE guest
  ADD COLUMN sex text CONSTRAINT guest_sex_check CHECK (sex IN ('M', 'F', 'X')),
  ADD COLUMN birth_date date,
  ADD COLUMN citizenship text CONSTRAINT guest_citizenship_check CHECK (citizenship ~ '^[A-Z]{2}$'),
  ADD COLUMN document_type text CONSTRAINT guest_document_type_check CHECK (document_type IN ('jmbg', 'id_card', 'passport', 'other')),
  ADD COLUMN document_number_enc text,
  ADD COLUMN document_last4 text,
  ADD COLUMN address text,
  ADD CONSTRAINT guest_document_last4_check CHECK (document_last4 IS NULL OR (document_number_enc IS NOT NULL AND length(document_last4) = 4));

ALTER TABLE stay_guest
  ADD COLUMN eturista_status text NOT NULL DEFAULT 'not_required'
    CONSTRAINT stay_guest_eturista_status_check CHECK (eturista_status IN ('pending', 'sent', 'failed', 'not_required')),
  ADD COLUMN eturista_out_status text NOT NULL DEFAULT 'not_required'
    CONSTRAINT stay_guest_eturista_out_status_check CHECK (eturista_out_status IN ('pending', 'sent', 'failed', 'not_required')),
  ADD COLUMN eturista_checkin_ref text,
  ADD COLUMN eturista_checkout_ref text,
  ADD COLUMN eturista_note text;

ALTER TABLE stay_guest ALTER COLUMN eturista_status SET DEFAULT 'pending';
