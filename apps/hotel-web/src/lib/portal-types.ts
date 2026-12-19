// Guest portal and online check-in (hotel-api src/guest-portal, Task 15).

export type GuideText = Partial<Record<'sr' | 'en', string>>;

export interface PortalSettings {
  guide: GuideText;
  houseRules: GuideText;
}

export interface PortalLinkView {
  id: string;
  expiresAt: string;
  mailed: boolean;
}

export interface CheckinGuest {
  firstName: string;
  lastName: string;
  birthDate?: string;
  citizenship?: string;
}

export interface OnlineCheckinView {
  link: { id: string; createdAt: string; expiresAt: string } | null;
  checkin: {
    id: string;
    receivedAt: string;
    appliedAt: string | null;
    guests: CheckinGuest[];
    arrivalTime: string | null;
    rulesAccepted: boolean;
  } | null;
}
