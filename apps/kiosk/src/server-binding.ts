// Which servers must accept the operator's credentials before the kiosk may
// (re)bind to `candidate`. The saved server is the trust anchor: moving the
// kiosk to another server requires the operator to authenticate against the
// server it is currently bound to, so a walk-up user cannot point the kiosk at
// a server they control. Only a never-configured kiosk trusts the first server
// it is set up with.
export function serversToVerify(saved: string | null, candidate: string): string[] {
  if (!saved || saved === candidate) return [candidate];
  return [saved, candidate];
}

/** A login response is accepted only if it carries a token and an operator role. */
export function isOperatorLogin(body: unknown): boolean {
  const b = body as { token?: unknown; user?: { role?: unknown } } | null;
  return !!b && typeof b.token === 'string' && b.token.length > 0
    && (b.user?.role === 'admin' || b.user?.role === 'staff');
}
