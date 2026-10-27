export function restoreRepositories(
  repositories: readonly {
    readonly directory: string;
    readonly revision: string;
  }[],
): readonly {
  readonly root: string;
  readonly branch: string;
  readonly stash: string | undefined;
}[];
export function preflightRepositories(
  repositories: readonly {
    readonly directory: string;
    readonly revision: string;
  }[],
): readonly unknown[];
