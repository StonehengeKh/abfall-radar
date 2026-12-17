/// <reference types="vite/client" />

/**
 * The build-time configuration this application reads.
 *
 * Declared so `import.meta.env.VITE_API_BASE_URL` is typed rather than `any`, and so the one variable
 * this build consumes is visible in the source rather than only in a deployment dashboard.
 */
interface ImportMetaEnv {
  /**
   * The origin of the API this build talks to, for example `https://abfall-radar-api.onrender.com`.
   *
   * Unset means the API answers on the site's own origin, which is how local development works behind
   * the Vite proxy. **Build-time and public**: Vite inlines it into the bundle, so nothing secret may
   * ever be passed this way.
   */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
