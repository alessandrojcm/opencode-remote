# Implement provider setup and remote MCP OAuth relay

Type: task
Status: open
Blocked by: 57
Slice: C
Spec: [§3, §5](../spec.md#5-customizations-secrets-and-recovery)

## Outcome

The User completes provider and MCP setup from the PWA without forwarding localhost ports from a laptop.

## Scope

- Offer provider API keys/device flow through OpenCode; hide localhost legacy browser login.
- Implement `brain.oauth`, pending-login Task holds and the public Control plane callback relay to OpenCode's loopback listener.
- Validate pending state and callback destination/port; warn about missing remote MCP redirect/callback-port configuration.
- Add Settings/onboarding progress, cancellation, expiry and failure UI; explain manual client registration when HTTPS DCR is refused.

## Acceptance

- [ ] Complete a provider login and real remote MCP consent from the PWA; credentials remain on the Brain.
- [ ] Invalid/replayed/expired state and arbitrary callback forwarding are rejected.
- [ ] Pending login holds/release, cancellation and Brain restart failure paths do not leave permanent holds or fake success.
- [ ] The public callback exposes no general Brain API and never persists credentials on Cloudflare.

## References

[Credential/login decisions](04-credentials-and-rebuild.md), [PWA scope](06-pwa-sign-in-and-api-contract.md). No paste-back or laptop tunnel is the normal login path.

## Comments

- 2026-12-07: Was blocked by 39 (Settings UI, superseded by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)); now blocked by [57](57-brain-operations-as-agent-tools.md). The stock app already offers provider auth; the remaining question is mainly MCP OAuth callbacks through the relay.
