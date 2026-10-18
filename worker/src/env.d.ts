// Optional secrets used only by the scaffold probe; real Access arrives in ticket 33.
interface Env {
  LOCAL_JWT_JWKS?: string;
  LOCAL_JWT_ISSUER?: string;
  LOCAL_JWT_AUDIENCE?: string;
}
