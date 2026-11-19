/**
 * Supabase Auth for the dashboard: session, role, sign-out, and the gate.
 *
 * WHAT THIS IS AND IS NOT
 * This is the ACCESS CONTROL FOR THE SCREEN, not the security boundary. Hiding a
 * button stops a mistake, not an attacker. The real boundary is row level security
 * on all 16 tables plus the role check inside `/api/store`, both of which hold
 * whatever this component renders. A `viewer` who edited the DOM to re-enable a
 * control would still be refused by the server.
 *
 * NO PUBLIC SIGN-UP
 * There is no sign-up form here, and none is wanted: `enable_signup` is false on the
 * project, and even with an auth account a person sees nothing until an
 * administrator adds their `app_user` row. The probe in
 * supabase/verify/remote/authz-probe.mjs asserts exactly that — an account with no
 * `app_user` row signs in successfully and reads zero rows.
 *
 * THE TWO FAILURE MODES THAT MUST READ DIFFERENTLY
 *   signed in, no app_user row  -> "not authorised, ask an administrator"
 *   signed in, is_active false  -> "your account has been deactivated"
 * Both are forbidden, but a person who was never added and a person who was removed
 * need different things to happen next, and "login failed" tells them neither.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import { isSupabaseConfigured, supabase, supabaseConfigNote } from "../supabase.js";

export type AppRole = "admin" | "operator" | "viewer";

const RANK: Record<AppRole, number> = { viewer: 0, operator: 1, admin: 2 };

export interface StaffProfile {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly role: AppRole;
}

export interface AuthState {
  /** Still working out whether there is a session. Render nothing decisive yet. */
  readonly loading: boolean;
  /** False when the build has no Supabase config: local-only mode. */
  readonly configured: boolean;
  readonly session: Session | null;
  /** Set only when the signed-in user is approved, active staff. */
  readonly profile: StaffProfile | null;
  /** Signed in with Supabase but not approved staff, or deactivated. */
  readonly notAuthorised: string | null;
  readonly error: string | null;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  /** True when the profile's role is `wanted` or more privileged. */
  can(wanted: AppRole): boolean;
}

const Ctx = createContext<AuthState | null>(null);

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth must be used inside <AuthProvider>");
  return v;
}

/**
 * The same state, or `null` when there is no `<AuthProvider>` above.
 *
 * For components that are useful with or without authentication — the save
 * indicator being the obvious one, since local-only mode has no session to show.
 * Throwing there would make the dashboard un-mountable standalone, and would force
 * every test that renders <App/> to wrap it in a provider it does not exercise.
 *
 * Use `useAuth` wherever a missing provider really is a programming error.
 */
export function useOptionalAuth(): AuthState | null {
  return useContext(Ctx);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const configured = isSupabaseConfigured();
  const [loading, setLoading] = useState(configured);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<StaffProfile | null>(null);
  const [notAuthorised, setNotAuthorised] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /**
   * Reads the caller's own `app_user` row.
   *
   * The role comes from the database on every session, never from a JWT claim: a
   * claim is minted at sign-in and frozen, so a demoted admin would keep admin
   * until their token expired.
   */
  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null);
      setNotAuthorised(null);
      return;
    }
    const { data, error: err } = await supabase()
      .from("app_user")
      .select("id, email, display_name, role, is_active")
      .eq("id", s.user.id)
      .maybeSingle();

    if (err) {
      setProfile(null);
      setNotAuthorised(null);
      setError(`Signed in, but your account could not be read: ${err.message}`);
      return;
    }
    if (!data) {
      // Authenticated, not a member of staff. This is the no-self-registration rule
      // as the person experiences it.
      setProfile(null);
      setNotAuthorised(
        "Your account is not authorised for this dashboard. Ask an administrator to add you."
      );
      return;
    }
    const row = data as {
      id: string; email: string; display_name: string; role: string; is_active: boolean;
    };
    if (!row.is_active) {
      setProfile(null);
      setNotAuthorised("Your account has been deactivated. Ask an administrator.");
      return;
    }
    setNotAuthorised(null);
    setProfile({
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      role: (RANK[row.role as AppRole] === undefined ? "viewer" : row.role) as AppRole,
    });
  }, []);

  useEffect(() => {
    if (!configured) return;
    let live = true;

    void (async () => {
      const { data } = await supabase().auth.getSession();
      if (!live) return;
      setSession(data.session);
      await loadProfile(data.session);
      if (live) setLoading(false);
    })();

    // Covers sign-in, sign-out, and a token refresh in another tab.
    const { data: sub } = supabase().auth.onAuthStateChange((_event, s) => {
      setSession(s);
      void loadProfile(s);
    });

    return () => {
      live = false;
      sub.subscription.unsubscribe();
    };
  }, [configured, loadProfile]);

  const signIn = useCallback(async (email: string, password: string) => {
    setError(null);
    const { error: err } = await supabase().auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (err) {
      // Deliberately not "no such user" vs "wrong password": that difference tells
      // an outsider which addresses are real.
      setError("Email or password is not correct.");
      throw new Error(err.message);
    }
  }, []);

  const signOut = useCallback(async () => {
    setError(null);
    await supabase().auth.signOut();
    setProfile(null);
    setNotAuthorised(null);
  }, []);

  const can = useCallback(
    (wanted: AppRole) => (profile ? RANK[profile.role] >= RANK[wanted] : false),
    [profile]
  );

  const value = useMemo<AuthState>(
    () => ({ loading, configured, session, profile, notAuthorised, error, signIn, signOut, can }),
    [loading, configured, session, profile, notAuthorised, error, signIn, signOut, can]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Renders `children` only for approved, active staff.
 *
 * With no Supabase configuration it renders them anyway, in local-only mode, so the
 * dashboard still works standalone — but it says so, because an operator must never
 * believe their decisions are shared when they are not.
 */
export function RequireStaff({ children }: { children: ReactNode }) {
  const auth = useAuth();

  if (!auth.configured) {
    return (
      <>
        <div className="banner banner-warn" style={{ margin: "10px 14px" }}>
          <strong>Local-only mode.</strong> {supabaseConfigNote()}
        </div>
        {children}
      </>
    );
  }

  if (auth.loading) {
    return (
      <div className="auth-wrap">
        <p className="muted">Checking your session…</p>
      </div>
    );
  }

  if (!auth.session) return <LoginScreen />;

  if (auth.notAuthorised) {
    return (
      <div className="auth-wrap">
        <div className="auth-card">
          <h1>LEDSone Vendor Dashboard</h1>
          <div className="banner banner-warn">{auth.notAuthorised}</div>
          <p className="muted">
            Signed in as {auth.session.user.email}. An administrator has to add your
            account before you can see any data.
          </p>
          <button className="btn-clear" onClick={() => void auth.signOut()}>
            Sign out
          </button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

function LoginScreen() {
  const auth = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await auth.signIn(email, password);
    } catch {
      /* the message is in auth.error */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit}>
        <h1>LEDSone Vendor Dashboard</h1>
        <p className="muted">Internal staff sign-in.</p>

        <label>
          Work email
          <input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={busy}
          />
        </label>

        <label>
          Password
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
          />
        </label>

        {auth.error && <div className="banner banner-warn">{auth.error}</div>}

        <button type="submit" disabled={busy || !email || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>

        {/* No sign-up link, deliberately: accounts are created by an administrator. */}
        <p className="muted auth-note">
          Accounts are created by an administrator. There is no self-registration.
        </p>
      </form>
    </div>
  );
}
