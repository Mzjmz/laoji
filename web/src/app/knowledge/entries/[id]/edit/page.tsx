'use client';
import { useParams } from 'next/navigation';
import { EntryEditor } from '../../_components/EntryEditor';

export default function EntryEditPage() {
  const { id } = useParams<{ id: string }>();
  return <EntryEditor entryId={id} />;
}
