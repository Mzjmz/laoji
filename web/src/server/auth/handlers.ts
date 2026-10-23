import { HttpError, json, noContent, readJson } from '@/server/http/respond';
import { asObject, optStr } from '@/server/http/validate';
import { clientIp, MSG } from './policy';
import { getAuthDeps } from './deps';
import { sendOtp, verifyOtp } from './service';
import type { SessionBundle, Written } from './types';

function apply(res: Response, written: Written): Response {
  const headers = new Headers(res.headers);
  for (const [key, value] of Object.entries(written.headers)) headers.set(key, value);
  for (const cookie of written.cookies) headers.append('set-cookie', cookie);
  return new Response(res.body, { status: res.status, headers });
}

function publicSession(session: SessionBundle) {
  return { access_token: session.accessToken, expires_at: session.expiresAt };
}

export async function postOtp(req: Request): Promise<Response> {
  const body = asObject(await readJson(req));
  await sendOtp(getAuthDeps(), {
    email: body.email,
    terms: body.agreed_terms_version,
    ip: clientIp(req),
  });
  return noContent();
}

export async function postVerify(req: Request): Promise<Response> {
  const deps = getAuthDeps();
  const body = asObject(await readJson(req));
  const result = await verifyOtp(deps, {
    email: body.email,
    code: body.code,
    terms: body.agreed_terms_version,
    ip: clientIp(req),
  });
  const written = await deps.sessions.write(req, result.session);
  return apply(
    json({
      session: publicSession(result.session),
      is_new_user: result.isNewUser,
      onboarded: result.onboarded,
    }),
    written,
  );
}

export async function postRefresh(req: Request): Promise<Response> {
  const deps = getAuthDeps();
  const body = asObject(await readJson(req, true));
  const token =
    body.refresh_token === undefined || body.refresh_token === ''
      ? undefined
      : optStr(body.refresh_token, 'refresh_token', { min: 1, max: 4096 });
  const out = await deps.sessions.refresh(req, token);
  if (!out) throw new HttpError('UNAUTHORIZED', MSG.unauthorized);
  return apply(json(publicSession(out.session)), out.written);
}

export async function postLogout(req: Request): Promise<Response> {
  const written = await getAuthDeps().sessions.logout(req);
  return apply(noContent(), written);
}
