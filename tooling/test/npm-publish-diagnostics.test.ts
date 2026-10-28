import { expect, test } from "vite-plus/test";
import { npmPublishDiagnostics } from "../npm-publish-diagnostics.ts";

test("npm OIDC diagnostics distinguish environment and registry rejection without leaking values", () => {
  const secret = "private-diagnostic-canary";

  const output = npmPublishDiagnostics(
    `12 http fetch POST 404 https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/%40scope%2Fagent 100ms
13 verbose oidc Failed token exchange request with body message: ${secret}
14 verbose credentials ${secret}
15 http fetch GET https://issuer.invalid/?token=${secret} 200 20ms`,
    {
      GITHUB_ACTIONS: "true",
      ACTIONS_ID_TOKEN_REQUEST_URL: `https://issuer.invalid/?token=${secret}`,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: secret,
      NPM_ID_TOKEN: secret,
    },
  );

  expect(output).toMatchObject({
    githubActions: true,
    githubRequestUrlPresent: true,
    githubRequestTokenPresent: true,
    npmIdTokenPresent: true,
    exchangeHttpStatuses: [404],
    exchangeFailed: true,
    tokenAccepted: false,
  });
  expect(JSON.stringify(output)).not.toContain(secret);
  expect(JSON.stringify(output)).not.toContain("https:");
});

test("npm OIDC diagnostics report missing permissions and accepted exchange independently", () => {
  expect(
    npmPublishDiagnostics(
      "1 silly oidc Skipped because incorrect permissions for id-token within GitHub workflow",
      {},
    ),
  ).toMatchObject({ githubRequestTokenPresent: false, missingPermissions: true });
  expect(
    npmPublishDiagnostics("1 verbose oidc Successfully retrieved and set token", {}),
  ).toMatchObject({ tokenAccepted: true, exchangeFailed: false });
});
