import { BackToTop } from '@hotel/site-themes';

// Placeholder root until Task 11 routes hotel sites by host and slug (preflight N08).
export default function HomePage() {
  return (
    <main style={{ maxWidth: 640, margin: '0 auto', padding: '64px 24px', fontFamily: 'system-ui, sans-serif', lineHeight: 1.6 }}>
      <h1>Hotel</h1>
      <p>Ova adresa služi sajtove i online rezervacije hotela. Stranicu hotela otvorite preko njegovog linka.</p>
      <BackToTop lang="sr" />
    </main>
  );
}
