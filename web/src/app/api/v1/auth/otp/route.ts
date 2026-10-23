import { postOtp } from '@/server/auth/handlers';
import { handle } from '@/server/http/respond';

export const POST = handle((req) => postOtp(req));
