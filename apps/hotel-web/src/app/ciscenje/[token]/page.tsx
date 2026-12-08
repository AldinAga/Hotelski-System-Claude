import { CleanerTasksPage } from '@/components/cleaner-tasks';

export default async function CleanerPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <CleanerTasksPage token={token} />;
}
