import '@/server/kb/deps';
import { handle, json } from '@/server/http/respond';
import { authed } from '@/server/ppt/projects';
import { listPptTemplates } from '@/server/ppt/templates';

export const runtime = 'nodejs';

export const GET = handle(async (req: Request) => {
  await authed(req);
  return json(listPptTemplates());
});
