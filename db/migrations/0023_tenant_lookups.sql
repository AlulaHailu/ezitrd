-- 0023_tenant_lookups.sql  (run as ezitrd_migrator)
-- D-152: one address for every business. The web address no longer names the tenant, so before withTenant() runs
-- the server finds the tenant from something the client cannot forge:
--   signed-in request        -> tid inside the signed access token, then resolve_tenant_by_id()
--   sign-in / forgot password -> login_tenants(email): candidates; the password (or the emailed link) decides
--   refresh / sign-out       -> session_tenant(sha256 of the refresh cookie)
--   reset / accept invite    -> auth_token_tenant(sha256 of the one-time token, purpose)
--
-- Same pattern as resolve_tenant() (0001): SECURITY DEFINER, owned by ezitrd_platform (which reaches every tenant
-- through the platform_access policy, D-150), EXECUTE for ezitrd_app and ezitrd_platform only. Each returns tenant
-- ids (resolve_tenant_by_id also the branding the screens show); never a user, a hash or any other row. Closed
-- tenants are never returned, so their users cannot sign in, refresh or use a link.
SET ROLE ezitrd_migrator;

CREATE FUNCTION resolve_tenant_by_id(p_id uuid)
RETURNS TABLE (id uuid, subdomain text, company_name text, logo_path text, brand_color text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, t.subdomain::text, t.company_name, t.logo_path, t.brand_color, t.status
  FROM tenant t
  WHERE t.id = p_id AND t.status <> 'closed'
$$;

-- Candidates for a sign-in: tenants (not closed) with an ACTIVE user of this email. app_user.email is citext, so
-- the match ignores case. p_tenant = the business the person chose (after "choose a business"): only that one, so
-- the limit can never cut it off. At most 20 (ESTIMATED: nobody works for more businesses than that; bounds the
-- Argon2 checks one sign-in can cause).
CREATE FUNCTION login_tenants(p_email text, p_tenant uuid DEFAULT NULL)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.tenant_id
  FROM app_user u
  JOIN tenant t ON t.id = u.tenant_id
  WHERE u.email = p_email::citext AND u.is_active AND t.status <> 'closed'
    AND (p_tenant IS NULL OR u.tenant_id = p_tenant)
  ORDER BY t.company_name, t.id
  LIMIT 20
$$;

CREATE FUNCTION session_tenant(p_refresh_hash text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.tenant_id
  FROM user_session s
  JOIN tenant t ON t.id = s.tenant_id
  WHERE s.refresh_hash = p_refresh_hash AND t.status <> 'closed'
  LIMIT 1
$$;

CREATE FUNCTION auth_token_tenant(p_token_hash text, p_purpose text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.tenant_id
  FROM auth_token a
  JOIN tenant t ON t.id = a.tenant_id
  WHERE a.token_hash = p_token_hash AND a.purpose = p_purpose AND t.status <> 'closed'
  LIMIT 1
$$;

ALTER FUNCTION resolve_tenant_by_id(uuid) OWNER TO ezitrd_platform;
ALTER FUNCTION login_tenants(text, uuid) OWNER TO ezitrd_platform;
ALTER FUNCTION session_tenant(text) OWNER TO ezitrd_platform;
ALTER FUNCTION auth_token_tenant(text, text) OWNER TO ezitrd_platform;
REVOKE ALL ON FUNCTION resolve_tenant_by_id(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION login_tenants(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION session_tenant(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_token_tenant(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_tenant_by_id(uuid) TO ezitrd_app, ezitrd_platform;
GRANT EXECUTE ON FUNCTION login_tenants(text, uuid) TO ezitrd_app, ezitrd_platform;
GRANT EXECUTE ON FUNCTION session_tenant(text) TO ezitrd_app, ezitrd_platform;
GRANT EXECUTE ON FUNCTION auth_token_tenant(text, text) TO ezitrd_app, ezitrd_platform;

-- The existing indexes start with tenant_id; these lookups have no tenant yet.
CREATE INDEX app_user_email_any_tenant ON app_user (email);
CREATE INDEX user_session_refresh_any_tenant ON user_session (refresh_hash);
CREATE INDEX auth_token_hash_any_tenant ON auth_token (token_hash);
