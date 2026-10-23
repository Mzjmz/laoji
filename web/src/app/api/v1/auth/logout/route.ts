import { postLogout } from '@/server/auth/handlers';
import { handle } from '@/server/http/respond';

export const POST = handle((req) => postLogout(req));
