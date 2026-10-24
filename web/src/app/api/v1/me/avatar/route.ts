import { postAvatar } from '@/server/profile/avatar';
import { handle } from '@/server/http/respond';

export const POST = handle((req) => postAvatar(req));
