import { CHANNEL_LABELS, DELAY_NOTE, GUIDES, NO_ICAL_AT_CHANNEL, UNVERIFIED } from '@/lib/ical-messages';

/** What each channel offers for iCal. Every text is marked until the owner has checked it on a real account. */
export function IcalChannelGuide() {
  return (
    <section aria-labelledby="ical-guide-title" className="stack">
      <h2 id="ical-guide-title">Uputstvo po kanalu</h2>
      <p className="warn">{DELAY_NOTE}</p>
      <p className="help">{NO_ICAL_AT_CHANNEL}</p>
      <ul className="cleaner-list">
        {GUIDES.map((g) => (
          <li key={g.channel} className="card">
            <h3>
              {CHANNEL_LABELS[g.channel]}
              {!g.verified && <span className="badge">{UNVERIFIED}</span>}
            </h3>
            <p>{g.summary}</p>
            <ul>
              {g.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <p className="muted">{DELAY_NOTE}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
