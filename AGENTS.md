# Project

Owned PiG plugins live here. This package targets PiG only; do not add Pi adapters or Pi-only tests. Personal configuration and host deployment selection belong in the consuming dotfiles repository.

- `extensions/pig-status/` is the native Go footer. `extensions/pig-status-usage.ts` selects the pinned TypeScript collector and owns `/usage` and `/fast`; do not register them in the footer too.
- The Nix output carries the native footer and pinned runtime usage dependencies. PiG supplies the Node runtime for the collector and compactor. `extensions/pig-status/nativeusage/` remains staged until the host can verify OAuth account identity from Go. Read `docs/designs/native-usage.md` before changing either collector; retain provider/account features and commands, and keep the scoped functional and safety checks passing.
- `probes/` contains compatibility experiments, not installed extensions.
- Port usage directly from the pinned open-source backend, module by module. Reuse useful fixtures and compare representative outputs; exhaustive branch capture and the historical pending ledger are not implementation or cutover gates. Keep `npm run test:usage-baseline` optional.

## Checks

Run checks inside the flake devShell (`nix develop "path:$PWD"`, or direnv); it supplies the pinned golangci-lint and Python. Run `npm ci`, then `GOMAXPROCS=2 GOFLAGS=-p=2 npm test`.

`npm run test:native-usage-host` is a separate target that needs a reviewed PiG host; see `scripts/check-native-usage.md`.

Build the complete package with `nix build "path:$PWD#pig-status"`. The path form includes uncommitted files. Go modules use PiG's version-matched staged SDK; the check script supplies a temporary replacement rather than committing a machine path.

Qualify a built output with `PIG_STATUS_PACKAGE=$PWD/result bash scripts/check.sh package`: package layout, `pig install --validate-only`, discovery, registration, the 120/80-column footer, and startup/memory/shutdown measurement, all with no `node` on `PATH`.

## Safety

All fixtures must use disposable roots. Do not copy personal memories, credentials or session history into this repository. Live provider checks and activation require separate owner approval.

The footer renders only cached state. Do not add network, credential or history reads to its render callback. Claude native status is opaque text labelled `used`; do not parse it or claim its percentages mean `left`.
