-- e-Turista: who reports the guests of a unit to the portal (owner decision E3/Q1, 28.12.2026; spec 5.2).
-- 'operator': the hotel reports them through this system (the default, and every existing unit).
-- 'owner': the unit's owner reports them himself; at check-in their report is set not_required with the reason
-- 'Prijavu radi vlasnik' (eturista.service.ts). Additive only. Numbered 0041: 0040 is taken by another branch.

ALTER TABLE unit
  ADD COLUMN registration_party text NOT NULL DEFAULT 'operator'
    CONSTRAINT unit_registration_party_check CHECK (registration_party IN ('owner', 'operator'));
