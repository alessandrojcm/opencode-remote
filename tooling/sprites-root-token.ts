/**
 * The Sprites root token: CI's `SPRITES2_ROOT_TOKEN`, else the operator's fnox `SPRITES2_TOKEN`.
 * Unset or blank is `undefined`, so no caller presents `Bearer ` or `Bearer undefined`.
 */
export function rootToken(environment: NodeJS.ProcessEnv): string | undefined {
  return environment.SPRITES2_ROOT_TOKEN?.trim() || environment.SPRITES2_TOKEN?.trim() || undefined;
}
