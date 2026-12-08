import { CompanyForm } from '@/components/company-form';

export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CompanyForm id={id} />;
}
