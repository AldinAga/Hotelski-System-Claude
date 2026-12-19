import { type BookingConfig, type BookingLang, formatPrice, nightsBetween, type SearchResult, type Stay, TEXT, typeName } from '@/lib/booking-text';

/**
 * What the search found: per unit type its price or the reason it cannot be
 * asked for. The number of free units is never shown (the hub caps it too), so
 * nobody follows the hotel's occupancy. The price is the sum of the nightly
 * prices the hotel sends; discounts for longer stays are applied by the hotel
 * when it confirms, so the page calls it an estimate.
 */
export function BookingResults({
  lang,
  config,
  stay,
  results,
  onChoose,
}: {
  lang: BookingLang;
  config: BookingConfig;
  stay: Stay;
  results: SearchResult[];
  onChoose: (unitTypeId: string) => void;
}) {
  const t = TEXT[lang];
  const nights = nightsBetween(stay.arrival, stay.departure);
  const types = new Map(config.unitTypes.map((u) => [u.id, u]));
  const shown = results.filter((r) => types.has(r.unitTypeId));

  return (
    <section className="bk-results" aria-labelledby="bk-results-title">
      <h2 id="bk-results-title">{t.results}</h2>
      {shown.length === 0 ? (
        <p className="bk-empty">{t.noResults}</p>
      ) : (
        <ul>
          {shown.map((r) => {
            const type = types.get(r.unitTypeId)!;
            const name = typeName(type.name, lang);
            return (
              <li key={r.unitTypeId} className="bk-card">
                <div>
                  <h3>{name}</h3>
                  <p className="bk-muted">{t.capacity(type.capacity)}</p>
                </div>
                {r.reason === null ? (
                  <div className="bk-offer">
                    {r.totalMinor === null ? (
                      <p className="bk-muted">{t.noPrice}</p>
                    ) : (
                      <>
                        <p className="bk-price">{t.price(nights, formatPrice(r.totalMinor, lang))}</p>
                        <p className="bk-muted bk-small">{t.priceNote}</p>
                      </>
                    )}
                    <button type="button" className="bk-primary" aria-label={t.chooseFor(name)} onClick={() => onChoose(r.unitTypeId)}>
                      {t.choose}
                    </button>
                  </div>
                ) : (
                  <p className="bk-reason">{r.reason === 'min_stay' ? t.reason.min_stay(r.minStay) : t.reason[r.reason]}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
