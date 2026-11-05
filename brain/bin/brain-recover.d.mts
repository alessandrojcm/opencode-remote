export function recover(
  state: string,
  service: { readonly stop: () => void; readonly restart: () => void },
): readonly {
  readonly root: string;
  readonly branch: string;
  readonly stash: string | undefined;
}[];
