import { postRefresh } from '@/server/auth/handlers';
import { handle } from '@/server/http/respond';

export const POST = handle((req) => postRefresh(req));
