import '@/server/kb/deps';
import { getDeps } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { getPublicConfig } from '@/server/kb/services/config';

export const runtime = 'nodejs';
export const GET = handle(async () => json(await getPublicConfig(getDeps().repo), 200));
