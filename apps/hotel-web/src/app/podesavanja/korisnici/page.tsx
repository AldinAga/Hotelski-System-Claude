import { Users } from '@/components/users';

export default function UsersPage() {
  return (
    <main className="settings-page">
      <h1 tabIndex={-1}>Korisnici</h1>
      <Users />
    </main>
  );
}
