'use client';
import { useParams } from 'next/navigation';
import { EntryDetail } from '../_components/EntryDetail';

export default function EntryDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <EntryDetail entryId={id} />;
}
