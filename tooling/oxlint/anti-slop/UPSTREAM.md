# Vendored anti-slop

Source: https://github.com/dmmulroy/anti-slop

Exact source commit: `13909c9e07590f5a85d93c62712259fe14a883f7`.

Installed from the locally bundled `install-anti-slop` skill using its
`scripts/install.mjs tooling/oxlint/anti-slop` command on 2026-10-18. All 38
bundled files were compared byte-for-byte with
`skills/install-anti-slop/assets/anti-slop/` in that exact upstream commit's
source archive. The path set and contents matched exactly.

Entrypoints:

- `tooling/oxlint/anti-slop/index.ts`: generic rules.
- `tooling/oxlint/anti-slop/effect/index.ts`: opt-in Effect rules, enabled because
  this repository directly depends on Effect.

Intentional deviation: `shared/dictionary-types.ts` uses `unsafeMembers[0] ?? null`
after its existing nonempty-array guard. This satisfies this repository's
`noUncheckedIndexedAccess` setting without an assertion; it does not change the
result for a nonempty array. This provenance file is an additional local file.
Preserve the nested `vendor/eslint-stylistic/LICENSE` and its
`UPSTREAM.md`; they describe the readability rule's separate upstream origin.

The Effect rules resolve relative project imports, not package-alias imports.
The reducer rules cover supported AST patterns, not every possible quadratic
reducer. Do not treat a clean lint run as proof of those broader properties.
