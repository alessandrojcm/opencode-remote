# workerd test bed

Nothing deploys this Worker. It exists so the Sprites client's workerd transport,
`ExecSocket.layerFetch` (an authenticated `fetch` upgrade; workerd's WebSocket constructor cannot
send `Authorization`), and the emitted Sprites bundle run in workerd under Vitest
([Sprites](../sprites/README.md#exec)).

The Control plane relay that used to live here moved to a Fly Machine
([`relay/`](../relay/README.md), [ADR 0007](../docs/adr/0007-tailnet-relay-on-a-fly-machine.md)).

```sh
mise exec -- pnpm --filter @remote-opencode/worker test
```

The pool's bounded warm-module adapter stays; see
[the pool constraint](../docs/toolchain-26.md#worker-warm-module-replies).
