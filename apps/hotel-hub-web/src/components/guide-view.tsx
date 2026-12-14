import { formatStayDay, pickText, type PortalLang, type PortalView, TEXT } from '@/lib/portal-text';

/**
 * The reservation, the hotel's guide and the house rules. The hotel's texts
 * are shown as plain text (line breaks kept by CSS), never as HTML.
 */
export function GuideView({ view, lang }: { view: PortalView; lang: PortalLang }) {
  const t = TEXT[lang];
  const guide = pickText(view.guide, lang);
  const rules = pickText(view.houseRules, lang);
  return (
    <>
      <p className="portal-stay">
        {t.reservation} {view.reservationNumber}
        <br />
        {t.stay(formatStayDay(view.arrival, lang), formatStayDay(view.departure, lang))}
      </p>
      <section aria-labelledby="portal-guide">
        <h2 id="portal-guide">{t.guide}</h2>
        <p className="portal-text">{guide ?? t.noGuide}</p>
      </section>
      {rules && (
        <section aria-labelledby="portal-rules">
          <h2 id="portal-rules">{t.houseRules}</h2>
          <p className="portal-text">{rules}</p>
        </section>
      )}
    </>
  );
}
